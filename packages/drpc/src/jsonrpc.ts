import { CredoError } from '@credo-ts/core'
import { z } from 'zod'
import type {
  DidCommDrpcRequest,
  DidCommDrpcRequestObject,
  DidCommDrpcResponse,
  DidCommDrpcResponseObject,
} from './messages'
import { DidCommDrpcErrorCode } from './models/DidCommDrpcErrorCodes'

const jsonRpcIdSchema = z.union([z.string(), z.number(), z.null()])

// Loose objects: JSON-RPC allows unknown members, and `error.data` is free-form
export const jsonRpcRequestSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  params: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
  id: jsonRpcIdSchema.optional(),
})

export const jsonRpcResponseSchema = z
  .looseObject({
    jsonrpc: z.literal('2.0'),
    id: jsonRpcIdSchema,
    result: z.unknown().optional(),
    error: z
      .looseObject({
        code: z.number().int(),
        message: z.string(),
        data: z.unknown().optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    // Presence, not value, distinguishes result from error: `result` may be any JSON value including null
    if ('result' in value === 'error' in value) {
      ctx.addIssue({ code: 'custom', message: 'A JSON-RPC response must contain either result or error, but not both' })
    }
  })

export function isJsonRpcRequest(value: unknown): value is DidCommDrpcRequestObject {
  return jsonRpcRequestSchema.safeParse(value).success
}

// A request without an `id` member is a notification. `id: null` is a regular call.
export function isJsonRpcNotification(value: unknown): boolean {
  return isJsonRpcRequest(value) && !('id' in (value as object))
}

export interface ClassifiedDrpcRequest {
  isBatch: boolean
  isEmptyBatch: boolean
  calls: DidCommDrpcRequestObject[]
  notifications: DidCommDrpcRequestObject[]
  invalidCount: number
}

/**
 * Classifies a received DRPC `request` value. Returns `undefined` when the value is not
 * recognizable as JSON-RPC at all (not an object or array), in which case RFC 0804 prescribes a
 * problem report instead of a `response`.
 */
export function classifyDrpcRequest(request: unknown): ClassifiedDrpcRequest | undefined {
  if (typeof request !== 'object' || request === null) return undefined

  const isBatch = Array.isArray(request)
  const entries = isBatch ? request : [request]

  const classified: ClassifiedDrpcRequest = {
    isBatch,
    isEmptyBatch: isBatch && entries.length === 0,
    calls: [],
    notifications: [],
    invalidCount: 0,
  }

  for (const entry of entries) {
    if (!isJsonRpcRequest(entry)) classified.invalidCount++
    else if (isJsonRpcNotification(entry)) classified.notifications.push(entry)
    else classified.calls.push(entry)
  }

  return classified
}

/**
 * Checks a locally created request before anything is stored or sent. Throws for requests that are
 * not valid JSON-RPC, empty batches, and reserved `rpc.` methods.
 */
export function assertValidOutgoingDrpcRequest(request: unknown): asserts request is DidCommDrpcRequest {
  if (typeof request !== 'object' || request === null) {
    throw new CredoError('DRPC request must be a JSON-RPC request object or an array of JSON-RPC request objects')
  }
  if (Array.isArray(request) && request.length === 0) {
    throw new CredoError('DRPC request must not be an empty batch')
  }

  const entries = Array.isArray(request) ? request : [request]
  for (const [index, entry] of entries.entries()) {
    if (!isJsonRpcRequest(entry)) {
      throw new CredoError(`DRPC request entry at index ${index} is not a valid JSON-RPC request`)
    }
    if (entry.method.startsWith('rpc.')) {
      throw new CredoError(
        `DRPC request entry at index ${index} uses a method name reserved by JSON-RPC: '${entry.method}'`
      )
    }
  }
}

export function invalidRequestResponse(): DidCommDrpcResponseObject {
  return { jsonrpc: '2.0', id: null, error: { code: DidCommDrpcErrorCode.INVALID_REQUEST, message: 'Invalid Request' } }
}

function isEmptyObject(value: unknown): value is Record<string, never> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0
}

function assertValidResponseEntries(entries: unknown[], callIds: (string | number | null)[]) {
  const remainingIds = [...callIds]
  for (const [index, entry] of entries.entries()) {
    const parsed = jsonRpcResponseSchema.safeParse(entry)
    if (!parsed.success) {
      throw new CredoError(
        `DRPC response entry at index ${index} is not a valid JSON-RPC response: ${parsed.error.issues[0]?.message}`
      )
    }
    const id = (entry as DidCommDrpcResponseObject).id
    const idIndex = remainingIds.indexOf(id)
    if (idIndex === -1) {
      throw new CredoError(`DRPC response entry at index ${index} has id '${id}' which does not match a request id`)
    }
    remainingIds.splice(idIndex, 1)
  }
  if (remainingIds.length > 0) {
    throw new CredoError(`DRPC response is missing entries for request ids: ${remainingIds.map(String).join(', ')}`)
  }
}

/**
 * Validates the controller-provided response against the stored request and assembles the outgoing
 * `response` value per RFC 0804 and JSON-RPC 2.0:
 *
 * - notifications never get a response entry, and an all-notifications request is answered with `{}`
 * - invalid request entries are answered with an `Invalid Request` error (`-32600`, `id: null`)
 * - an empty batch is answered with a single `Invalid Request` error object
 * - a batch is answered with an array that never contains `{}` entries
 */
export function buildOutgoingDrpcResponse(request: unknown, response: DidCommDrpcResponse): DidCommDrpcResponse {
  const classified = classifyDrpcRequest(request)
  if (!classified) {
    throw new CredoError('Cannot create a DRPC response for a request that is not recognizable as JSON-RPC')
  }

  if (classified.isEmptyBatch) return invalidRequestResponse()

  const callIds = classified.calls.map((call) => call.id ?? null)

  if (!classified.isBatch) {
    if (classified.invalidCount > 0) return invalidRequestResponse()
    if (classified.notifications.length > 0) {
      if (!isEmptyObject(response)) {
        throw new CredoError('DRPC response to a notification must be an empty object')
      }
      return {}
    }
    if (Array.isArray(response) || isEmptyObject(response)) {
      throw new CredoError('DRPC response to a single request must be a single JSON-RPC response object')
    }
    assertValidResponseEntries([response], callIds)
    return response
  }

  let callResponses: unknown[]
  if (Array.isArray(response)) callResponses = response
  else if (isEmptyObject(response)) callResponses = []
  else throw new CredoError('DRPC response to a batch request must be an array of JSON-RPC response objects')

  assertValidResponseEntries(callResponses, callIds)

  const entries = [
    ...(callResponses as DidCommDrpcResponseObject[]),
    ...Array.from({ length: classified.invalidCount }, invalidRequestResponse),
  ]

  return entries.length > 0 ? entries : {}
}

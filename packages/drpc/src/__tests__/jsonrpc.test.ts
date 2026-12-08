import { describe, expect, it } from 'vitest'
import {
  assertValidOutgoingDrpcRequest,
  buildOutgoingDrpcResponse,
  classifyDrpcRequest,
  isJsonRpcNotification,
  isJsonRpcRequest,
} from '../jsonrpc'
import type { DidCommDrpcResponseObject } from '../messages'

const call = (id: string | number | null, method = 'hello') => ({ jsonrpc: '2.0', method, id })
const notification = (method = 'notify') => ({ jsonrpc: '2.0', method })
const result = (id: string | number | null, value: unknown = 'ok'): DidCommDrpcResponseObject => ({
  jsonrpc: '2.0',
  id,
  result: value,
})

describe('isJsonRpcRequest', () => {
  it('accepts requests with a string, number, null, or absent id', () => {
    expect(isJsonRpcRequest(call('a'))).toBe(true)
    expect(isJsonRpcRequest(call(1))).toBe(true)
    expect(isJsonRpcRequest(call(null))).toBe(true)
    expect(isJsonRpcRequest(notification())).toBe(true)
  })

  it('accepts array and object params and unknown extra members', () => {
    expect(isJsonRpcRequest({ ...call(1), params: [1, 2] })).toBe(true)
    expect(isJsonRpcRequest({ ...call(1), params: { a: 1 } })).toBe(true)
    expect(isJsonRpcRequest({ ...call(1), extra: 'member' })).toBe(true)
  })

  it('rejects invalid requests', () => {
    expect(isJsonRpcRequest(undefined)).toBe(false)
    expect(isJsonRpcRequest('hello')).toBe(false)
    expect(isJsonRpcRequest({})).toBe(false)
    expect(isJsonRpcRequest({ jsonrpc: '1.0', method: 'hello' })).toBe(false)
    expect(isJsonRpcRequest({ jsonrpc: '2.0', method: 1 })).toBe(false)
    expect(isJsonRpcRequest({ jsonrpc: '2.0', method: 'hello', params: 'positional' })).toBe(false)
    expect(isJsonRpcRequest({ jsonrpc: '2.0', method: 'hello', id: true })).toBe(false)
    expect(isJsonRpcRequest({ jsonrpc: '2.0', method: 'hello', id: 1.5 })).toBe(true)
  })
})

describe('isJsonRpcNotification', () => {
  it('treats only an absent id as a notification', () => {
    expect(isJsonRpcNotification(notification())).toBe(true)
    expect(isJsonRpcNotification(call(null))).toBe(false)
    expect(isJsonRpcNotification(call(1))).toBe(false)
  })
})

describe('classifyDrpcRequest', () => {
  it('returns undefined for values not recognizable as JSON-RPC', () => {
    expect(classifyDrpcRequest('hello')).toBeUndefined()
    expect(classifyDrpcRequest(42)).toBeUndefined()
    expect(classifyDrpcRequest(null)).toBeUndefined()
    expect(classifyDrpcRequest(undefined)).toBeUndefined()
  })

  it('classifies calls, notifications and invalid entries', () => {
    expect(classifyDrpcRequest([call(1), notification(), {}, call(null)])).toEqual({
      isBatch: true,
      isEmptyBatch: false,
      calls: [call(1), call(null)],
      notifications: [notification()],
      invalidCount: 1,
    })
    expect(classifyDrpcRequest([])).toMatchObject({ isBatch: true, isEmptyBatch: true })
    expect(classifyDrpcRequest(call(1))).toMatchObject({ isBatch: false, calls: [call(1)] })
    expect(classifyDrpcRequest({ not: 'jsonrpc' })).toMatchObject({ isBatch: false, invalidCount: 1 })
  })
})

describe('assertValidOutgoingDrpcRequest', () => {
  it('accepts valid requests and batches', () => {
    expect(() => assertValidOutgoingDrpcRequest(call(1))).not.toThrow()
    expect(() => assertValidOutgoingDrpcRequest(call(null))).not.toThrow()
    expect(() => assertValidOutgoingDrpcRequest([call(1), notification()])).not.toThrow()
  })

  it('rejects non-objects, empty batches, invalid entries, and reserved methods', () => {
    expect(() => assertValidOutgoingDrpcRequest('test')).toThrow('JSON-RPC request object')
    expect(() => assertValidOutgoingDrpcRequest([])).toThrow('empty batch')
    expect(() => assertValidOutgoingDrpcRequest([call(1), {}])).toThrow('index 1')
    expect(() => assertValidOutgoingDrpcRequest(call(1, 'rpc.discover'))).toThrow('reserved')
  })
})

describe('buildOutgoingDrpcResponse', () => {
  it('returns the response for a single call and requires a matching id', () => {
    expect(buildOutgoingDrpcResponse(call(1), result(1))).toEqual(result(1))
    expect(buildOutgoingDrpcResponse(call(null), result(null))).toEqual(result(null))
    expect(() => buildOutgoingDrpcResponse(call(1), result(2))).toThrow("id '2'")
    expect(() => buildOutgoingDrpcResponse(call(1), [result(1)])).toThrow('single JSON-RPC response')
    expect(() => buildOutgoingDrpcResponse(call(1), {})).toThrow('single JSON-RPC response')
  })

  it('accepts error responses and application-defined integer codes, and falsy results', () => {
    const error = { jsonrpc: '2.0', id: 1, error: { code: 12345, message: 'custom' } }
    expect(buildOutgoingDrpcResponse(call(1), error)).toEqual(error)
    expect(buildOutgoingDrpcResponse(call(1), result(1, false))).toEqual(result(1, false))
    expect(buildOutgoingDrpcResponse(call(1), result(1, null))).toEqual(result(1, null))
  })

  it('rejects malformed responses', () => {
    expect(() => buildOutgoingDrpcResponse(call(1), { jsonrpc: '2.0', id: 1 } as never)).toThrow('result or error')
    expect(() =>
      buildOutgoingDrpcResponse(call(1), {
        jsonrpc: '2.0',
        id: 1,
        result: 'a',
        error: { code: -1, message: 'b' },
      } as never)
    ).toThrow('result or error')
    expect(() =>
      buildOutgoingDrpcResponse(call(1), { jsonrpc: '2.0', id: 1, error: { code: 1.5, message: 'b' } } as never)
    ).toThrow('not a valid JSON-RPC response')
  })

  it('answers a single notification with an empty object', () => {
    expect(buildOutgoingDrpcResponse(notification(), {})).toEqual({})
    expect(() => buildOutgoingDrpcResponse(notification(), result(1))).toThrow('empty object')
  })

  it('answers an all-notifications batch with an empty object', () => {
    expect(buildOutgoingDrpcResponse([notification(), notification('other')], {})).toEqual({})
    expect(buildOutgoingDrpcResponse([notification()], [])).toEqual({})
  })

  it('drops notifications from a mixed batch and never includes empty objects in arrays', () => {
    const response = buildOutgoingDrpcResponse([call(1), notification(), call('a')], [result(1), result('a')])
    expect(response).toEqual([result(1), result('a')])
  })

  it('requires exactly one response per call in a batch', () => {
    expect(() => buildOutgoingDrpcResponse([call(1), call(2)], [result(1)])).toThrow('missing entries')
    expect(() => buildOutgoingDrpcResponse([call(1)], [result(1), result(1)])).toThrow('does not match')
    expect(() => buildOutgoingDrpcResponse([call(1)], result(1))).toThrow('array')
  })

  it('answers an empty batch with a single Invalid Request error', () => {
    expect(buildOutgoingDrpcResponse([], {})).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    })
  })

  it('answers a single invalid request object with an Invalid Request error', () => {
    expect(buildOutgoingDrpcResponse({ not: 'jsonrpc' }, {})).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    })
  })

  it('adds Invalid Request entries for invalid batch entries', () => {
    const invalid = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
    expect(buildOutgoingDrpcResponse([1, 2, 3], {})).toEqual([invalid, invalid, invalid])
    expect(buildOutgoingDrpcResponse([call(1), {}], [result(1)])).toEqual([result(1), invalid])
  })

  it('throws for a request that is not recognizable as JSON-RPC', () => {
    expect(() => buildOutgoingDrpcResponse('nonsense', {})).toThrow('not recognizable')
  })
})

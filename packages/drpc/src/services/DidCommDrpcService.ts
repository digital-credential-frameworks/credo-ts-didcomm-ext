import type { AgentContext, Query, QueryOptions } from '@credo-ts/core'
import { EventEmitter, injectable } from '@credo-ts/core'
import type { DidCommInboundMessageContext } from '@credo-ts/didcomm'
import { DidCommProblemReportMessage } from '@credo-ts/didcomm'
import type { DidCommDrpcRequestStateChangedEvent } from '../DidCommDrpcRequestEvents'
import { DidCommDrpcRequestEventTypes } from '../DidCommDrpcRequestEvents'
import type { DidCommDrpcResponseStateChangedEvent } from '../DidCommDrpcResponseEvents'
import { DidCommDrpcResponseEventTypes } from '../DidCommDrpcResponseEvents'
import { assertValidOutgoingDrpcRequest, buildOutgoingDrpcResponse, classifyDrpcRequest } from '../jsonrpc'
import type { DidCommDrpcProblemReportMessage, DidCommDrpcRequest, DidCommDrpcResponse } from '../messages'
import { DidCommDrpcRequestMessage, DidCommDrpcResponseMessage } from '../messages'
import { DidCommDrpcRole, DidCommDrpcState } from '../models'
import { DidCommDrpcRecord, DidCommDrpcRepository } from '../repository'

export interface DidCommDrpcListenerParams {
  drpcMessageRecord: DidCommDrpcRecord
  removeListener: () => void
}

@injectable()
export class DidCommDrpcService {
  private drpcMessageRepository: DidCommDrpcRepository
  private eventEmitter: EventEmitter

  public constructor(drpcMessageRepository: DidCommDrpcRepository, eventEmitter: EventEmitter) {
    this.drpcMessageRepository = drpcMessageRepository
    this.eventEmitter = eventEmitter
  }

  public async createRequestMessage(agentContext: AgentContext, request: DidCommDrpcRequest, connectionId: string) {
    // Refuse to send anything that is not valid JSON-RPC, before any state is stored
    assertValidOutgoingDrpcRequest(request)

    const drpcMessage = new DidCommDrpcRequestMessage({ request })

    const drpcMessageRecord = new DidCommDrpcRecord({
      request,
      connectionId,
      state: DidCommDrpcState.RequestSent,
      threadId: drpcMessage.threadId,
      role: DidCommDrpcRole.Client,
    })

    await this.drpcMessageRepository.save(agentContext, drpcMessageRecord)
    this.emitStateChangedEvent(agentContext, drpcMessageRecord)

    return { requestMessage: drpcMessage, record: drpcMessageRecord }
  }

  public async createResponseMessage(
    agentContext: AgentContext,
    response: DidCommDrpcResponse,
    drpcRecord: DidCommDrpcRecord
  ) {
    drpcRecord.assertRole(DidCommDrpcRole.Server)
    drpcRecord.assertState(DidCommDrpcState.RequestReceived)

    // Validate against the stored request and add protocol-level entries (notification and
    // invalid-entry handling) before anything is saved or sent
    const outgoingResponse = buildOutgoingDrpcResponse(drpcRecord.request, response)

    const drpcMessage = new DidCommDrpcResponseMessage({ response: outgoingResponse, threadId: drpcRecord.threadId })

    drpcRecord.response = outgoingResponse
    drpcRecord.request = undefined

    await this.updateState(agentContext, drpcRecord, DidCommDrpcState.Completed)

    return { responseMessage: drpcMessage, record: drpcRecord }
  }

  public createRequestListener(
    agentContext: AgentContext,
    callback: (params: DidCommDrpcListenerParams) => void | Promise<void>
  ) {
    const listener = async (event: DidCommDrpcRequestStateChangedEvent) => {
      // Ignore events from other tenants on the same event emitter
      if (event.metadata.contextCorrelationId !== agentContext.contextCorrelationId) return

      const { drpcMessageRecord } = event.payload
      await callback({
        drpcMessageRecord,
        removeListener: () =>
          this.eventEmitter.off(DidCommDrpcRequestEventTypes.DidCommDrpcRequestStateChanged, listener),
      })
    }
    this.eventEmitter.on(DidCommDrpcRequestEventTypes.DidCommDrpcRequestStateChanged, listener)

    return () => {
      this.eventEmitter.off(DidCommDrpcRequestEventTypes.DidCommDrpcRequestStateChanged, listener)
    }
  }

  public createResponseListener(
    agentContext: AgentContext,
    callback: (params: DidCommDrpcListenerParams) => void | Promise<void>
  ) {
    const listener = async (event: DidCommDrpcResponseStateChangedEvent) => {
      // Ignore events from other tenants on the same event emitter
      if (event.metadata.contextCorrelationId !== agentContext.contextCorrelationId) return

      const { drpcMessageRecord } = event.payload
      await callback({
        drpcMessageRecord,
        removeListener: () =>
          this.eventEmitter.off(DidCommDrpcResponseEventTypes.DidCommDrpcResponseStateChanged, listener),
      })
    }
    this.eventEmitter.on(DidCommDrpcResponseEventTypes.DidCommDrpcResponseStateChanged, listener)
    return () => {
      this.eventEmitter.off(DidCommDrpcResponseEventTypes.DidCommDrpcResponseStateChanged, listener)
    }
  }

  /**
   * Processes a received response. Per RFC 0804 the client must never reply to a `response`
   * message, even a malformed one, so the response is stored as received and only local errors
   * (unknown thread, wrong state) throw.
   */
  public async receiveResponse(messageContext: DidCommInboundMessageContext<DidCommDrpcResponseMessage>) {
    const connection = messageContext.assertReadyConnection()
    const drpcMessageRecord = await this.findByThreadAndConnectionId(
      messageContext.agentContext,
      connection.id,
      messageContext.message.threadId
    )

    if (!drpcMessageRecord) {
      throw new Error('DRPC message record not found')
    }

    drpcMessageRecord.assertRole(DidCommDrpcRole.Client)
    drpcMessageRecord.assertState(DidCommDrpcState.RequestSent)
    drpcMessageRecord.response = messageContext.message.response
    drpcMessageRecord.request = undefined

    await this.updateState(messageContext.agentContext, drpcMessageRecord, DidCommDrpcState.Completed)
    return drpcMessageRecord
  }

  /**
   * Processes a received request. Depending on the request this:
   *
   * - emits a request event for the controller to answer (valid calls or notifications),
   * - returns an automatic `Invalid Request` response (empty batch or only invalid entries), or
   * - returns a problem report (the request is not recognizable as JSON-RPC, per RFC 0804).
   */
  public async receiveRequest(messageContext: DidCommInboundMessageContext<DidCommDrpcRequestMessage>) {
    const connection = messageContext.assertReadyConnection()
    const threadId = messageContext.message.threadId
    const record = await this.findByThreadAndConnectionId(messageContext.agentContext, connection.id, threadId)

    if (record) {
      throw new Error('DRPC message record already exists')
    }

    const request = messageContext.message.request
    const classified = classifyDrpcRequest(request)

    // Unrecognizable as JSON-RPC: a response cannot be created, so the server sends a generic
    // RFC 0035 problem report on the request thread and completes the exchange
    if (!classified) {
      const drpcMessageRecord = new DidCommDrpcRecord({
        request,
        connectionId: connection.id,
        role: DidCommDrpcRole.Server,
        state: DidCommDrpcState.Completed,
        threadId,
      })
      await this.drpcMessageRepository.save(messageContext.agentContext, drpcMessageRecord)

      const problemReportMessage = new DidCommProblemReportMessage({
        description: { en: 'Request is not recognizable as a JSON-RPC request', code: 'invalid-request' },
      })
      problemReportMessage.setThread({ threadId })

      return { record: drpcMessageRecord, problemReportMessage }
    }

    // Nothing for the controller to answer: an empty batch or only invalid entries gets an
    // automatic JSON-RPC `Invalid Request` response
    if (classified.calls.length === 0 && classified.notifications.length === 0) {
      const response = buildOutgoingDrpcResponse(request, {})
      const drpcMessageRecord = new DidCommDrpcRecord({
        request,
        response,
        connectionId: connection.id,
        role: DidCommDrpcRole.Server,
        state: DidCommDrpcState.Completed,
        threadId,
      })
      await this.drpcMessageRepository.save(messageContext.agentContext, drpcMessageRecord)

      const responseMessage = new DidCommDrpcResponseMessage({ response, threadId })
      return { record: drpcMessageRecord, responseMessage }
    }

    const drpcMessageRecord = new DidCommDrpcRecord({
      request,
      connectionId: connection.id,
      role: DidCommDrpcRole.Server,
      state: DidCommDrpcState.RequestReceived,
      threadId,
    })

    await this.drpcMessageRepository.save(messageContext.agentContext, drpcMessageRecord)
    this.emitStateChangedEvent(messageContext.agentContext, drpcMessageRecord)
    return { record: drpcMessageRecord }
  }

  /**
   * Processes a received problem report (the generic RFC 0035 type or `drpc/1.0/problem-report`),
   * moving the matching client exchange to `abandoned`. Nothing is ever sent in reply.
   */
  public async receiveProblemReport(messageContext: DidCommInboundMessageContext<DidCommDrpcProblemReportMessage>) {
    const connection = messageContext.assertReadyConnection()
    const message = messageContext.message

    const threadIds = [message.thread?.threadId, message.thread?.parentThreadId].filter(
      (threadId): threadId is string => typeof threadId === 'string'
    )

    for (const threadId of threadIds) {
      const record = await this.findByThreadAndConnectionId(messageContext.agentContext, connection.id, threadId)
      if (record) return this.processProblemReport(messageContext.agentContext, record, message)
    }

    throw new Error('DRPC message record not found for problem report')
  }

  public async processProblemReport(
    agentContext: AgentContext,
    drpcRecord: DidCommDrpcRecord,
    problemReport: DidCommProblemReportMessage
  ) {
    drpcRecord.assertRole(DidCommDrpcRole.Client)
    drpcRecord.assertState(DidCommDrpcState.RequestSent)

    drpcRecord.metadata.set('problemReport', {
      type: problemReport.type,
      description: problemReport.description,
    })

    await this.updateState(agentContext, drpcRecord, DidCommDrpcState.Abandoned)
    return drpcRecord
  }

  private emitStateChangedEvent(agentContext: AgentContext, drpcMessageRecord: DidCommDrpcRecord) {
    // Classify by role and state, not payload shape, so empty (`{}`) responses emit correctly and
    // a server completing its own exchange is never mistaken for a client receiving a response
    if (
      drpcMessageRecord.state === DidCommDrpcState.RequestSent ||
      drpcMessageRecord.state === DidCommDrpcState.RequestReceived
    ) {
      this.eventEmitter.emit<DidCommDrpcRequestStateChangedEvent>(agentContext, {
        type: DidCommDrpcRequestEventTypes.DidCommDrpcRequestStateChanged,
        payload: { drpcMessageRecord: drpcMessageRecord.clone() },
      })
    } else if (
      drpcMessageRecord.role === DidCommDrpcRole.Client &&
      (drpcMessageRecord.state === DidCommDrpcState.Completed || drpcMessageRecord.state === DidCommDrpcState.Abandoned)
    ) {
      this.eventEmitter.emit<DidCommDrpcResponseStateChangedEvent>(agentContext, {
        type: DidCommDrpcResponseEventTypes.DidCommDrpcResponseStateChanged,
        payload: { drpcMessageRecord: drpcMessageRecord.clone() },
      })
    }
  }

  private async updateState(agentContext: AgentContext, drpcRecord: DidCommDrpcRecord, newState: DidCommDrpcState) {
    drpcRecord.state = newState
    await this.drpcMessageRepository.update(agentContext, drpcRecord)

    this.emitStateChangedEvent(agentContext, drpcRecord)
  }

  public findByThreadAndConnectionId(
    agentContext: AgentContext,
    connectionId: string,
    threadId: string
  ): Promise<DidCommDrpcRecord | null> {
    return this.drpcMessageRepository.findSingleByQuery(agentContext, {
      connectionId,
      threadId,
    })
  }

  public async findAllByQuery(
    agentContext: AgentContext,
    query: Query<DidCommDrpcRecord>,
    queryOptions?: QueryOptions
  ) {
    return this.drpcMessageRepository.findByQuery(agentContext, query, queryOptions)
  }

  public async getById(agentContext: AgentContext, drpcMessageRecordId: string) {
    return this.drpcMessageRepository.getById(agentContext, drpcMessageRecordId)
  }

  public async deleteById(agentContext: AgentContext, drpcMessageRecordId: string) {
    const drpcMessageRecord = await this.getById(agentContext, drpcMessageRecordId)
    return this.drpcMessageRepository.delete(agentContext, drpcMessageRecord)
  }
}

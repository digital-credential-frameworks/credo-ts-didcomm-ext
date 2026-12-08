import { AgentContext, CredoError, injectable } from '@credo-ts/core'
import type { DidCommConnectionRecord } from '@credo-ts/didcomm'
import { DidCommConnectionService, DidCommMessageSender, DidCommOutboundMessageContext } from '@credo-ts/didcomm'
import type {
  DidCommDrpcRequest,
  DidCommDrpcRequestMessage,
  DidCommDrpcResponse,
  DidCommDrpcResponseMessage,
} from './messages'
import { DidCommDrpcRole, DidCommDrpcState } from './models'
import type { DidCommDrpcRecord } from './repository/DidCommDrpcRecord'
import { DidCommDrpcService } from './services'

@injectable()
export class DidCommDrpcApi {
  private drpcMessageService: DidCommDrpcService
  private messageSender: DidCommMessageSender
  private connectionService: DidCommConnectionService
  private agentContext: AgentContext

  public constructor(
    drpcMessageService: DidCommDrpcService,
    messageSender: DidCommMessageSender,
    connectionService: DidCommConnectionService,
    agentContext: AgentContext
  ) {
    this.drpcMessageService = drpcMessageService
    this.messageSender = messageSender
    this.connectionService = connectionService
    this.agentContext = agentContext
  }

  /**
   * Sends the request object to the connection and returns a function that will resolve to the response.
   *
   * Throws before anything is sent when the request is not valid JSON-RPC, is an empty batch, or
   * uses a reserved `rpc.` method. The returned function resolves to `undefined` on timeout, and
   * rejects when the server abandons the exchange with a problem report.
   *
   * @param connectionId the connection to send the request to
   * @param request the request object
   * @returns curried function that waits for the response with an optional timeout in milliseconds
   */
  public async sendRequest(
    connectionId: string,
    request: DidCommDrpcRequest
  ): Promise<(timeout?: number) => Promise<DidCommDrpcResponse | undefined>> {
    const connection = await this.connectionService.getById(this.agentContext, connectionId)
    const { requestMessage: drpcMessage, record: drpcMessageRecord } =
      await this.drpcMessageService.createRequestMessage(this.agentContext, request, connection.id)

    // Subscribe before sending, so a response arriving before the returned function is called
    // cannot be missed
    let settleResponse!: (response: DidCommDrpcResponse | undefined) => void
    let rejectResponse!: (error: Error) => void
    const responsePromise = new Promise<DidCommDrpcResponse | undefined>((resolve, reject) => {
      settleResponse = resolve
      rejectResponse = reject
    })
    // The rejection is also delivered through the promise returned to the caller; this handler
    // only prevents an unhandled rejection when the caller never awaits the response
    responsePromise.catch(() => {})

    const removeResponseListener = this.drpcMessageService.createResponseListener(
      this.agentContext,
      ({ drpcMessageRecord: responseRecord, removeListener }) => {
        if (responseRecord.threadId !== drpcMessageRecord.threadId || responseRecord.connectionId !== connection.id) {
          return
        }

        removeListener()
        if (responseRecord.state === DidCommDrpcState.Abandoned) {
          rejectResponse(
            new CredoError('DRPC exchange was abandoned: the server responded with a problem report', {
              cause: new Error(JSON.stringify(responseRecord.metadata.get('problemReport'))),
            })
          )
        } else {
          settleResponse(responseRecord.response)
        }
      }
    )

    try {
      await this.sendMessage(connection, drpcMessage, drpcMessageRecord)
    } catch (error) {
      removeResponseListener()
      throw error
    }

    return (timeoutMs?: number) => {
      if (timeoutMs === undefined) return responsePromise

      return new Promise<DidCommDrpcResponse | undefined>((resolve, reject) => {
        const timeoutHandle = setTimeout(() => {
          removeResponseListener()
          resolve(undefined)
        }, timeoutMs)

        responsePromise.then(
          (response) => {
            clearTimeout(timeoutHandle)
            resolve(response)
          },
          (error) => {
            clearTimeout(timeoutHandle)
            reject(error)
          }
        )
      })
    }
  }

  /**
   * Listen for a request and returns the request object and a function to send the response
   * @param timeoutMs the time in milliseconds to wait for a request
   * @returns the request object and a function to send the response
   */
  public async recvRequest(timeoutMs?: number): Promise<
    | {
        request: DidCommDrpcRequest
        sendResponse: (response: DidCommDrpcResponse) => Promise<void>
      }
    | undefined
  > {
    return new Promise((resolve) => {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const cancelListener = this.drpcMessageService.createRequestListener(
        this.agentContext,
        ({ drpcMessageRecord, removeListener }) => {
          const request = drpcMessageRecord.request
          if (
            request &&
            drpcMessageRecord.role === DidCommDrpcRole.Server &&
            drpcMessageRecord.state === DidCommDrpcState.RequestReceived
          ) {
            clearTimeout(timeoutHandle)
            removeListener()
            resolve({
              sendResponse: async (response: DidCommDrpcResponse) => {
                await this.sendResponse({
                  connectionId: drpcMessageRecord.connectionId,
                  threadId: drpcMessageRecord.threadId,
                  response,
                })
              },
              request,
            })
          }
        }
      )

      if (timeoutMs) {
        timeoutHandle = setTimeout(() => {
          cancelListener()
          resolve(undefined)
        }, timeoutMs)
      }
    })
  }

  /**
   * Sends a drpc response to a connection
   * @param connectionId the connection id to use
   * @param threadId the thread id to respond to
   * @param response the drpc response object to send
   */
  private async sendResponse(options: {
    connectionId: string
    threadId: string
    response: DidCommDrpcResponse
  }): Promise<void> {
    const connection = await this.connectionService.getById(this.agentContext, options.connectionId)
    const drpcMessageRecord = await this.drpcMessageService.findByThreadAndConnectionId(
      this.agentContext,
      options.connectionId,
      options.threadId
    )
    if (!drpcMessageRecord) {
      throw new Error(`No request found for threadId ${options.threadId}`)
    }
    const { responseMessage, record } = await this.drpcMessageService.createResponseMessage(
      this.agentContext,
      options.response,
      drpcMessageRecord
    )
    await this.sendMessage(connection, responseMessage, record)
  }

  private async sendMessage(
    connection: DidCommConnectionRecord,
    message: DidCommDrpcRequestMessage | DidCommDrpcResponseMessage,
    messageRecord: DidCommDrpcRecord
  ): Promise<void> {
    const outboundMessageContext = new DidCommOutboundMessageContext(message, {
      agentContext: this.agentContext,
      connection,
      associatedRecord: messageRecord,
    })
    await this.messageSender.sendMessage(outboundMessageContext)
  }
}

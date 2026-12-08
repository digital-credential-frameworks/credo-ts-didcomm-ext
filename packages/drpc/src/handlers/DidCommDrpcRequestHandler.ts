import type { DidCommMessageHandler, DidCommMessageHandlerInboundMessage } from '@credo-ts/didcomm'
import { DidCommOutboundMessageContext } from '@credo-ts/didcomm'
import { DidCommDrpcRequestMessage } from '../messages'
import type { DidCommDrpcService } from '../services/DidCommDrpcService'

export class DidCommDrpcRequestHandler implements DidCommMessageHandler {
  private drpcMessageService: DidCommDrpcService
  public supportedMessages = [DidCommDrpcRequestMessage]

  public constructor(drpcMessageService: DidCommDrpcService) {
    this.drpcMessageService = drpcMessageService
  }

  public async handle(messageContext: DidCommMessageHandlerInboundMessage<DidCommDrpcRequestHandler>) {
    const { record, responseMessage, problemReportMessage } =
      await this.drpcMessageService.receiveRequest(messageContext)

    // Automatic replies the controller is never involved in: a JSON-RPC `Invalid Request`
    // response, or a problem report for a request that is not recognizable as JSON-RPC
    const outboundMessage = responseMessage ?? problemReportMessage
    if (outboundMessage) {
      return new DidCommOutboundMessageContext(outboundMessage, {
        agentContext: messageContext.agentContext,
        connection: messageContext.connection,
        associatedRecord: record,
      })
    }

    return undefined
  }
}

import type { DidCommMessageHandler, DidCommMessageHandlerInboundMessage } from '@credo-ts/didcomm'
import { DidCommDrpcProblemReportMessage } from '../messages'
import type { DidCommDrpcService } from '../services/DidCommDrpcService'

export class DidCommDrpcProblemReportHandler implements DidCommMessageHandler {
  private drpcMessageService: DidCommDrpcService
  public supportedMessages = [DidCommDrpcProblemReportMessage]

  public constructor(drpcMessageService: DidCommDrpcService) {
    this.drpcMessageService = drpcMessageService
  }

  public async handle(messageContext: DidCommMessageHandlerInboundMessage<DidCommDrpcProblemReportHandler>) {
    await this.drpcMessageService.receiveProblemReport(messageContext)

    return undefined
  }
}

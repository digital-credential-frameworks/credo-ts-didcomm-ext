import type { DidCommProblemReportMessageOptions } from '@credo-ts/didcomm'
import { DidCommProblemReportMessage, IsValidMessageType, parseMessageType } from '@credo-ts/didcomm'

export type DidCommDrpcProblemReportMessageOptions = DidCommProblemReportMessageOptions

/**
 * Receive-only problem report with a DRPC protocol URI. RFC 0804 adopts the generic RFC 0035
 * problem report, and ACA-Py only handles `drpc/1.0/request` and `drpc/1.0/response`, so this
 * module never sends this type but accepts it from peers that thread problem reports this way.
 */
export class DidCommDrpcProblemReportMessage extends DidCommProblemReportMessage {
  public static readonly type = parseMessageType('https://didcomm.org/drpc/1.0/problem-report')
  @IsValidMessageType(DidCommDrpcProblemReportMessage.type)
  public readonly type = DidCommDrpcProblemReportMessage.type.messageTypeUri
}

import { DidCommMessage, IsValidMessageType, parseMessageType } from '@credo-ts/didcomm'
import { Expose } from 'class-transformer'

export interface DidCommDrpcRequestObject {
  jsonrpc: string
  method: string
  // biome-ignore lint/suspicious/noExplicitAny: params are defined by the client and server
  params?: any[] | object
  // A request without an `id` member is a JSON-RPC notification
  id?: string | number | null
}

export type DidCommDrpcRequest = DidCommDrpcRequestObject | DidCommDrpcRequestObject[]

export class DidCommDrpcRequestMessage extends DidCommMessage {
  public constructor(options: { request: DidCommDrpcRequest }) {
    super()
    if (options) {
      this.id = this.generateId()
      this.request = options.request
    }
  }

  public static readonly type = parseMessageType('https://didcomm.org/drpc/1.0/request')
  @IsValidMessageType(DidCommDrpcRequestMessage.type)
  public readonly type = DidCommDrpcRequestMessage.type.messageTypeUri

  // No JSON-RPC validation here: a malformed request must reach the service, which answers it
  // with a JSON-RPC error or a problem report instead of failing inbound message parsing
  @Expose({ name: 'request' })
  public request!: DidCommDrpcRequest
}

import type { AgentContext, DependencyManager, Module } from '@credo-ts/core'

import type { DidCommMessageHandlerMiddleware } from '@credo-ts/didcomm'
import {
  DidCommFeatureRegistry,
  DidCommMessageHandlerRegistry,
  DidCommProblemReportMessage,
  DidCommProtocol,
} from '@credo-ts/didcomm'

import { DidCommDrpcApi } from './DidCommDrpcApi'
import { DidCommDrpcProblemReportHandler, DidCommDrpcRequestHandler, DidCommDrpcResponseHandler } from './handlers'
import { DidCommDrpcRole } from './models/DidCommDrpcRole'
import { DidCommDrpcState } from './models/DidCommDrpcState'
import { DidCommDrpcRepository } from './repository'
import { DidCommDrpcService } from './services'

export class DidCommDrpcModule implements Module {
  public readonly api = DidCommDrpcApi

  /**
   * Registers the dependencies of the drpc message module on the dependency manager.
   */
  public register(dependencyManager: DependencyManager) {
    // Services
    dependencyManager.registerSingleton(DidCommDrpcService)

    // Repositories
    dependencyManager.registerSingleton(DidCommDrpcRepository)
  }

  public async initialize(agentContext: AgentContext): Promise<void> {
    const featureRegistry = agentContext.dependencyManager.resolve(DidCommFeatureRegistry)
    const messageHandlerRegistry = agentContext.resolve(DidCommMessageHandlerRegistry)
    const drpcMessageService = agentContext.resolve(DidCommDrpcService)

    messageHandlerRegistry.registerMessageHandler(new DidCommDrpcRequestHandler(drpcMessageService))
    messageHandlerRegistry.registerMessageHandler(new DidCommDrpcResponseHandler(drpcMessageService))
    messageHandlerRegistry.registerMessageHandler(new DidCommDrpcProblemReportHandler(drpcMessageService))

    // A server abandons a DRPC exchange with a generic RFC 0035 problem report. Registering a
    // handler for that type would claim it agent-wide, so a middleware inspects inbound messages
    // after decryption and connection resolution, and only consumes reports whose thread (`thid`
    // or `pthid`) matches a DRPC client exchange awaiting a response on the same connection.
    const genericProblemReportMiddleware: DidCommMessageHandlerMiddleware = async (inboundMessageContext, next) => {
      const { message, connection, agentContext: messageAgentContext } = inboundMessageContext
      if (message.type !== DidCommProblemReportMessage.type.messageTypeUri || !connection) return next()

      const threadIds = [message.thread?.threadId, message.thread?.parentThreadId].filter(
        (threadId): threadId is string => typeof threadId === 'string'
      )

      for (const threadId of threadIds) {
        const record = await drpcMessageService.findByThreadAndConnectionId(
          messageAgentContext,
          connection.id,
          threadId
        )
        if (record?.role === DidCommDrpcRole.Client && record.state === DidCommDrpcState.RequestSent) {
          // Consume the report without calling next(), so nothing is sent in reply
          await drpcMessageService.processProblemReport(
            messageAgentContext,
            record,
            message as DidCommProblemReportMessage
          )
          return
        }
      }

      return next()
    }
    messageHandlerRegistry.registerMessageHandlerMiddleware(genericProblemReportMiddleware)

    featureRegistry.register(
      new DidCommProtocol({
        id: 'https://didcomm.org/drpc/1.0',
        roles: [DidCommDrpcRole.Client, DidCommDrpcRole.Server],
      })
    )
  }
}

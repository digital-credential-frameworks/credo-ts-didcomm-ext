import { NativeAskar } from '@askar-ts/nodejs'
import { AskarModule } from '@credo-ts/askar'
import type { AgentDependencies, InitConfig, InjectionToken, Module } from '@credo-ts/core'
import {
  AgentConfig,
  AgentContext,
  ConsoleLogger,
  DependencyManager,
  defaultDocumentLoader,
  Kms,
  LogLevel,
  utils,
} from '@credo-ts/core'
import type { DidCommModuleConfigOptions } from '@credo-ts/didcomm'
import { DidCommModule } from '@credo-ts/didcomm'
import { agentDependencies, NodeInMemoryKeyManagementStorage, NodeKeyManagementService } from '@credo-ts/node'
import { presentationExchangeContexts } from '../../src'
import { EXAMPLES_V1 } from './examplesV1Context'
import { InMemoryWalletModule } from './InMemoryWalletModule'

export { InMemoryStorageService } from './InMemoryStorageService'
export { agentDependencies, InMemoryWalletModule }

export const testLogger = new ConsoleLogger(LogLevel.Off)

// The tests disable remote documents, so they resolve every context they use locally
export const testDocumentLoader = (agentContext: AgentContext) =>
  defaultDocumentLoader(agentContext, {
    ...presentationExchangeContexts,
    'https://www.w3.org/2018/credentials/examples/v1': EXAMPLES_V1,
  })

// DIDComm agents use Askar, as the in-memory KMS can't pack DIDComm v1 messages
export function getAgentOptions<Modules extends Record<string, Module>>(
  name: string,
  didcommConfig: Partial<DidCommModuleConfigOptions> = {},
  extraConfig: Partial<InitConfig> = {},
  modules?: Modules,
  { requireDidcomm }: { requireDidcomm?: boolean } = {}
): { config: InitConfig; modules: Modules; dependencies: AgentDependencies } {
  return {
    config: { logger: testLogger, ...extraConfig },
    modules: {
      ...(requireDidcomm
        ? { didcomm: new DidCommModule({ connections: { autoAcceptConnections: true }, ...didcommConfig }) }
        : {}),
      ...modules,
      ...(requireDidcomm
        ? {
            askar: new AskarModule({
              askar: NativeAskar,
              store: {
                id: `${name} - ${utils.uuid().slice(0, 4)}`,
                key: 'DZ9hPqFWTPxemcGea72C1X1nusqk5wFNLq6QPjwXGqAa',
                keyDerivationMethod: 'raw',
                database: { type: 'sqlite', config: { inMemory: true } },
              },
            }),
          }
        : { inMemory: new InMemoryWalletModule() }),
    } as unknown as Modules,
    dependencies: agentDependencies,
  }
}

export function getAgentConfig(name: string, extraConfig: Partial<InitConfig> = {}) {
  const { config, dependencies } = getAgentOptions(name, {}, extraConfig)
  return new AgentConfig(config, dependencies)
}

export function getAgentContext({
  dependencyManager = new DependencyManager(),
  agentConfig,
  contextCorrelationId = 'mock',
  registerInstances = [],
}: {
  dependencyManager?: DependencyManager
  agentConfig?: AgentConfig
  contextCorrelationId?: string
  // An array of pairs, because objects cannot have injection tokens as keys
  registerInstances?: Array<[InjectionToken, unknown]>
} = {}) {
  dependencyManager.registerInstance(AgentConfig, agentConfig ?? new AgentConfig({}, agentDependencies))
  for (const [token, instance] of registerInstances) {
    dependencyManager.registerInstance(token, instance)
  }

  const agentContext = new AgentContext({ dependencyManager, contextCorrelationId, isRootAgentContext: true })
  agentContext.isInitialized = true
  dependencyManager.registerInstance(
    Kms.KeyManagementModuleConfig,
    new Kms.KeyManagementModuleConfig({
      backends: [new NodeKeyManagementService(new NodeInMemoryKeyManagementStorage())],
    })
  )
  dependencyManager.registerContextScoped(Kms.KeyManagementApi)
  dependencyManager.registerInstance(AgentContext, agentContext)
  return agentContext
}

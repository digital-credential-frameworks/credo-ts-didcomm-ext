import type { AnonCredsRegistry, AnonCredsRevocationRegistryDefinition } from '@credo-ts/anoncreds'
import { AnonCredsModule, BasicTailsFileService } from '@credo-ts/anoncreds'
import { AnonCredsLinkSecretBindingProvider } from '@credo-ts/anoncreds/didcomm'
import type { AgentContext } from '@credo-ts/core'
import { Agent, CacheModule, CredoError, DidDocumentBuilder, InMemoryLruCache, JsonLdModule } from '@credo-ts/core'
import {
  DidCommCredentialEventTypes,
  DidCommCredentialV2Protocol,
  DidCommDataIntegrityCredentialFormatService,
  DidCommModule,
  DidCommProofEventTypes,
  DidCommProofV2Protocol,
} from '@credo-ts/didcomm'
import { NativeAnoncreds } from '@hyperledger/anoncreds-nodejs'
import { DidCommDifPresentationExchangeProofFormatService } from '../../src'
import { AnonCredsW3cCredentialService } from '../../src/anoncreds'
import { getAgentOptions, testDocumentLoader } from '../helpers'
import { makeConnection, setupEventReplaySubjects, setupSubjectTransports } from '../helpers/didcomm'

// Issuer and holder share a file system, so the holder finds the tails file where the issuer wrote it
class InMemoryTailsFileService extends BasicTailsFileService {
  public async uploadTailsFile(
    _agentContext: AgentContext,
    { revocationRegistryDefinition }: { revocationRegistryDefinition: AnonCredsRevocationRegistryDefinition }
  ) {
    return { tailsFileUrl: revocationRegistryDefinition.value.tailsHash }
  }

  public async getTailsFile(
    agentContext: AgentContext,
    { revocationRegistryDefinition }: { revocationRegistryDefinition: AnonCredsRevocationRegistryDefinition }
  ) {
    return { tailsFilePath: await this.getTailsFilePath(agentContext, revocationRegistryDefinition.value.tailsHash) }
  }
}

const getAnonCredsModules = (endpoint: string, registries: [AnonCredsRegistry, ...AnonCredsRegistry[]]) =>
  ({
    didcomm: new DidCommModule({
      endpoints: [endpoint],
      connections: { autoAcceptConnections: true },
      credentials: {
        credentialProtocols: [
          new DidCommCredentialV2Protocol({
            credentialFormats: [
              new DidCommDataIntegrityCredentialFormatService({
                linkSecretBinding: new AnonCredsLinkSecretBindingProvider(),
              }),
            ],
          }),
        ],
      },
      proofs: {
        proofProtocols: [
          new DidCommProofV2Protocol({
            proofFormats: [
              new DidCommDifPresentationExchangeProofFormatService({ anonCreds: new AnonCredsW3cCredentialService() }),
            ],
          }),
        ],
      },
    }),
    anoncreds: new AnonCredsModule({
      registries,
      tailsFileService: new InMemoryTailsFileService(),
      anoncreds: NativeAnoncreds,
    }),
    jsonLd: new JsonLdModule({ documentLoader: testDocumentLoader, disableRemoteDocuments: true }),
    cache: new CacheModule({ cache: new InMemoryLruCache({ limit: 100 }) }),
  }) as const

export type AnonCredsTestsAgent = Agent<ReturnType<typeof getAnonCredsModules>>

export async function setupAnonCredsTests({
  issuerId,
  issuerName,
  holderName,
  attributeNames,
  supportRevocation,
  registries,
}: {
  issuerId: string
  issuerName: string
  holderName: string
  attributeNames: string[]
  supportRevocation?: boolean
  registries: [AnonCredsRegistry, ...AnonCredsRegistry[]]
}) {
  const issuerAgent = new Agent(
    getAgentOptions(issuerName, {}, {}, getAnonCredsModules('rxjs:issuer', registries), { requireDidcomm: true })
  )
  const holderAgent = new Agent(
    getAgentOptions(holderName, {}, {}, getAnonCredsModules('rxjs:holder', registries), { requireDidcomm: true })
  )

  setupSubjectTransports([issuerAgent, holderAgent])
  const [issuerReplay, holderReplay] = setupEventReplaySubjects(
    [issuerAgent, holderAgent],
    [DidCommCredentialEventTypes.DidCommCredentialStateChanged, DidCommProofEventTypes.ProofStateChanged]
  )

  await issuerAgent.initialize()
  await holderAgent.initialize()

  await issuerAgent.dids.import({ did: issuerId, didDocument: new DidDocumentBuilder(issuerId).build() })

  const { schemaState } = await issuerAgent.modules.anoncreds.registerSchema({
    schema: { attrNames: attributeNames, name: `Schema ${crypto.randomUUID()}`, version: '1.0', issuerId },
    options: {},
  })
  if (schemaState.state !== 'finished') throw new CredoError('Schema not created')

  const { credentialDefinitionState } = await issuerAgent.modules.anoncreds.registerCredentialDefinition({
    credentialDefinition: { schemaId: schemaState.schemaId, issuerId, tag: 'default' },
    options: { supportRevocation: supportRevocation ?? false },
  })
  if (credentialDefinitionState.state !== 'finished') throw new CredoError('Credential definition not created')

  let revocationRegistryDefinitionId: string | null = null
  if (supportRevocation) {
    const { revocationRegistryDefinitionState } =
      await issuerAgent.modules.anoncreds.registerRevocationRegistryDefinition({
        revocationRegistryDefinition: {
          issuerId,
          tag: 'default',
          credentialDefinitionId: credentialDefinitionState.credentialDefinitionId,
          maximumCredentialNumber: 10,
        },
        options: {},
      })
    if (revocationRegistryDefinitionState.state !== 'finished') {
      throw new CredoError('Revocation registry definition not created')
    }
    revocationRegistryDefinitionId = revocationRegistryDefinitionState.revocationRegistryDefinitionId

    const { revocationStatusListState } = await issuerAgent.modules.anoncreds.registerRevocationStatusList({
      revocationStatusList: { revocationRegistryDefinitionId, issuerId },
      options: {},
    })
    if (revocationStatusListState.state !== 'finished') throw new CredoError('Revocation status list not created')
  }

  const [issuerHolderConnection, holderIssuerConnection] = await makeConnection(issuerAgent, holderAgent)

  return {
    issuerAgent,
    issuerReplay,
    holderAgent,
    holderReplay,
    credentialDefinitionId: credentialDefinitionState.credentialDefinitionId,
    revocationRegistryDefinitionId,
    issuerHolderConnectionId: issuerHolderConnection.id,
    holderIssuerConnectionId: holderIssuerConnection.id,
  }
}

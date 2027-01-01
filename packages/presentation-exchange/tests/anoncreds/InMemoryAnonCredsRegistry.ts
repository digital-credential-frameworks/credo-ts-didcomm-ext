import type {
  AnonCredsCredentialDefinition,
  AnonCredsRegistry,
  AnonCredsRevocationRegistryDefinition,
  AnonCredsRevocationStatusList,
  AnonCredsSchema,
  GetCredentialDefinitionReturn,
  GetRevocationRegistryDefinitionReturn,
  GetRevocationStatusListReturn,
  GetSchemaReturn,
  RegisterCredentialDefinitionOptions,
  RegisterCredentialDefinitionReturn,
  RegisterRevocationRegistryDefinitionOptions,
  RegisterRevocationRegistryDefinitionReturn,
  RegisterRevocationStatusListOptions,
  RegisterRevocationStatusListReturn,
  RegisterSchemaOptions,
  RegisterSchemaReturn,
} from '@credo-ts/anoncreds'
import { dateToTimestamp } from '@credo-ts/anoncreds'
import type { AgentContext } from '@credo-ts/core'
import { Hasher, TypedArrayEncoder } from '@credo-ts/core'

/**
 * In memory registry for did:indy issuers, trimmed from the credo-ts test registry.
 */
export class InMemoryAnonCredsRegistry implements AnonCredsRegistry {
  public readonly methodName = 'inMemory'
  public readonly supportedIdentifier = /.+/
  public readonly allowsCaching = true
  public readonly allowsLocalRecord = true

  private schemas: Record<string, AnonCredsSchema> = {}
  private credentialDefinitions: Record<string, AnonCredsCredentialDefinition> = {}
  private revocationRegistryDefinitions: Record<string, AnonCredsRevocationRegistryDefinition> = {}
  private revocationStatusLists: Record<string, Record<string, AnonCredsRevocationStatusList>> = {}

  public async getSchema(_agentContext: AgentContext, schemaId: string): Promise<GetSchemaReturn> {
    const schema = this.schemas[schemaId]
    if (!schema) {
      return { resolutionMetadata: { error: 'notFound' }, schemaId, schemaMetadata: {} }
    }
    return { resolutionMetadata: {}, schema, schemaId, schemaMetadata: {} }
  }

  public async registerSchema(
    _agentContext: AgentContext,
    options: RegisterSchemaOptions
  ): Promise<RegisterSchemaReturn> {
    const schemaId = `${options.schema.issuerId}/anoncreds/v0/SCHEMA/${options.schema.name}/${options.schema.version}`
    this.schemas[schemaId] = options.schema

    return {
      registrationMetadata: {},
      schemaMetadata: {},
      schemaState: { state: 'finished', schema: options.schema, schemaId },
    }
  }

  public async getCredentialDefinition(
    _agentContext: AgentContext,
    credentialDefinitionId: string
  ): Promise<GetCredentialDefinitionReturn> {
    const credentialDefinition = this.credentialDefinitions[credentialDefinitionId]
    if (!credentialDefinition) {
      return { resolutionMetadata: { error: 'notFound' }, credentialDefinitionId, credentialDefinitionMetadata: {} }
    }
    return { resolutionMetadata: {}, credentialDefinition, credentialDefinitionId, credentialDefinitionMetadata: {} }
  }

  public async registerCredentialDefinition(
    _agentContext: AgentContext,
    options: RegisterCredentialDefinitionOptions
  ): Promise<RegisterCredentialDefinitionReturn> {
    const { issuerId, schemaId, tag } = options.credentialDefinition
    // A stable stand-in for the ledger sequence number of the schema
    const schemaSeqNo = BigInt(`0x${TypedArrayEncoder.toHex(Hasher.hash(schemaId, 'sha-256'))}`)
      .toString()
      .slice(0, 5)
    const credentialDefinitionId = `${issuerId}/anoncreds/v0/CLAIM_DEF/${schemaSeqNo}/${tag}`
    this.credentialDefinitions[credentialDefinitionId] = options.credentialDefinition

    return {
      registrationMetadata: {},
      credentialDefinitionMetadata: {},
      credentialDefinitionState: {
        state: 'finished',
        credentialDefinition: options.credentialDefinition,
        credentialDefinitionId,
      },
    }
  }

  public async getRevocationRegistryDefinition(
    _agentContext: AgentContext,
    revocationRegistryDefinitionId: string
  ): Promise<GetRevocationRegistryDefinitionReturn> {
    const revocationRegistryDefinition = this.revocationRegistryDefinitions[revocationRegistryDefinitionId]
    if (!revocationRegistryDefinition) {
      return {
        resolutionMetadata: { error: 'notFound' },
        revocationRegistryDefinitionId,
        revocationRegistryDefinitionMetadata: {},
      }
    }
    return {
      resolutionMetadata: {},
      revocationRegistryDefinition,
      revocationRegistryDefinitionId,
      revocationRegistryDefinitionMetadata: {},
    }
  }

  public async registerRevocationRegistryDefinition(
    _agentContext: AgentContext,
    options: RegisterRevocationRegistryDefinitionOptions
  ): Promise<RegisterRevocationRegistryDefinitionReturn> {
    const { credDefId, issuerId, tag } = options.revocationRegistryDefinition
    const [schemaSeqNo, credentialDefinitionTag] = credDefId.split('/anoncreds/v0/CLAIM_DEF/')[1].split('/')
    const revocationRegistryDefinitionId = `${issuerId}/anoncreds/v0/REV_REG_DEF/${schemaSeqNo}/${credentialDefinitionTag}/${tag}`
    this.revocationRegistryDefinitions[revocationRegistryDefinitionId] = options.revocationRegistryDefinition

    return {
      registrationMetadata: {},
      revocationRegistryDefinitionMetadata: {},
      revocationRegistryDefinitionState: {
        state: 'finished',
        revocationRegistryDefinition: options.revocationRegistryDefinition,
        revocationRegistryDefinitionId,
      },
    }
  }

  public async getRevocationStatusList(
    _agentContext: AgentContext,
    revocationRegistryId: string,
    timestamp: number
  ): Promise<GetRevocationStatusListReturn> {
    const revocationStatusLists = this.revocationStatusLists[revocationRegistryId] ?? {}
    const latestTimestamp = Object.keys(revocationStatusLists)
      .filter((listTimestamp) => Number(listTimestamp) <= timestamp)
      .sort()
      .at(-1)

    if (!latestTimestamp) {
      return { resolutionMetadata: { error: 'notFound' }, revocationStatusListMetadata: {} }
    }
    return {
      resolutionMetadata: {},
      revocationStatusList: revocationStatusLists[latestTimestamp],
      revocationStatusListMetadata: {},
    }
  }

  public async registerRevocationStatusList(
    _agentContext: AgentContext,
    options: RegisterRevocationStatusListOptions
  ): Promise<RegisterRevocationStatusListReturn> {
    const timestamp = (options.options.timestamp as number) ?? dateToTimestamp(new Date())
    const revocationStatusList = { ...options.revocationStatusList, timestamp }
    this.revocationStatusLists[revocationStatusList.revRegDefId] ??= {}
    this.revocationStatusLists[revocationStatusList.revRegDefId][timestamp.toString()] = revocationStatusList

    return {
      registrationMetadata: {},
      revocationStatusListMetadata: {},
      revocationStatusListState: { state: 'finished', revocationStatusList },
    }
  }
}

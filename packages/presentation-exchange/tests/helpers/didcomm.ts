import type { AgentContext, BaseEvent } from '@credo-ts/core'
import { Agent, CacheModule, defaultDocumentLoader, InMemoryLruCache, JsonLdModule } from '@credo-ts/core'
import type {
  DidCommAutoAcceptCredential,
  DidCommAutoAcceptProof,
  DidCommConnectionRecord,
  DidCommCredentialExchangeRecord,
  DidCommCredentialState,
  DidCommCredentialStateChangedEvent,
  DidCommProofState,
  DidCommProofStateChangedEvent,
} from '@credo-ts/didcomm'
import {
  DidCommCredentialEventTypes,
  DidCommCredentialV2Protocol,
  DidCommHandshakeProtocol,
  DidCommJsonLdCredentialFormatService,
  DidCommModule,
  DidCommProofEventTypes,
  DidCommProofV2Protocol,
} from '@credo-ts/didcomm'
import type { Observable } from 'rxjs'
import { catchError, filter, firstValueFrom, lastValueFrom, map, ReplaySubject, Subject, take, timeout } from 'rxjs'
import { DidCommDifPresentationExchangeProofFormatService } from '../../src'
import { EXAMPLES_V1 } from './examplesV1Context'
import { getAgentOptions } from './index'
import type { SubjectMessage } from './transport/SubjectInboundTransport'
import { SubjectInboundTransport } from './transport/SubjectInboundTransport'
import { SubjectOutboundTransport } from './transport/SubjectOutboundTransport'

export type EventReplaySubject = ReplaySubject<BaseEvent>

// The default document loader, plus the examples context that the test credentials use
const testDocumentLoader = (agentContext: AgentContext) => {
  const documentLoader = defaultDocumentLoader(agentContext)
  return async (url: string) =>
    url === 'https://www.w3.org/2018/credentials/examples/v1'
      ? { contextUrl: null, documentUrl: url, document: EXAMPLES_V1 }
      : documentLoader(url)
}

export function setupSubjectTransports(agents: Agent<{ didcomm: DidCommModule }>[]) {
  const subjectMap: Record<string, Subject<SubjectMessage>> = {}

  for (const agent of agents) {
    const messages = new Subject<SubjectMessage>()
    subjectMap[agent.didcomm.config.endpoints[0]] = messages
    agent.didcomm.registerInboundTransport(new SubjectInboundTransport(messages))
    agent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
  }
}

export function setupEventReplaySubjects(agents: Agent[], eventTypes: string[]): EventReplaySubject[] {
  return agents.map((agent) => {
    const replaySubject = new ReplaySubject<BaseEvent>()
    for (const eventType of eventTypes) {
      agent.events.observable(eventType).subscribe(replaySubject)
    }
    return replaySubject
  })
}

export async function makeConnection(
  agentA: Agent<{ didcomm: DidCommModule }>,
  agentB: Agent<{ didcomm: DidCommModule }>
): Promise<[DidCommConnectionRecord, DidCommConnectionRecord]> {
  const agentAOutOfBand = await agentA.didcomm.oob.createInvitation({
    handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
  })

  const { connectionRecord: agentBConnection } = await agentB.didcomm.oob.receiveInvitation(
    agentAOutOfBand.outOfBandInvitation,
    { label: '' }
  )
  if (!agentBConnection) throw new Error('No connection record created for agent B')
  const agentBConnected = await agentB.didcomm.connections.returnWhenIsConnected(agentBConnection.id)

  // Agent A creates its connection when it receives the request, which can take a moment
  for (let attempt = 0; attempt < 25; attempt++) {
    const [agentAConnection] = await agentA.didcomm.connections.findAllByOutOfBandId(agentAOutOfBand.id)
    if (agentAConnection) {
      return [await agentA.didcomm.connections.returnWhenIsConnected(agentAConnection.id), agentBConnected]
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('No connection record created for agent A')
}

export function waitForProofExchangeRecordSubject(
  subject: ReplaySubject<BaseEvent> | Observable<BaseEvent>,
  {
    threadId,
    state,
    previousState,
    timeoutMs = 10000,
  }: { threadId?: string; state?: DidCommProofState; previousState?: DidCommProofState | null; timeoutMs?: number }
) {
  return lastValueFrom(
    subject.pipe(
      filter((e): e is DidCommProofStateChangedEvent => e.type === DidCommProofEventTypes.ProofStateChanged),
      filter((e) => previousState === undefined || e.payload.previousState === previousState),
      filter((e) => threadId === undefined || e.payload.proofRecord.threadId === threadId),
      filter((e) => state === undefined || e.payload.proofRecord.state === state),
      timeout(timeoutMs),
      catchError(() => {
        throw new Error(`Proof state ${state} not reached within ${timeoutMs}ms for thread ${threadId}`)
      }),
      take(1),
      map((e) => e.payload.proofRecord)
    )
  )
}

export function waitForCredentialRecordSubject(
  subject: ReplaySubject<BaseEvent> | Observable<BaseEvent>,
  {
    threadId,
    state,
    previousState,
    timeoutMs = 15000,
  }: {
    threadId?: string
    state?: DidCommCredentialState
    previousState?: DidCommCredentialState | null
    timeoutMs?: number
  }
): Promise<DidCommCredentialExchangeRecord> {
  return firstValueFrom(
    subject.pipe(
      filter(
        (e): e is DidCommCredentialStateChangedEvent =>
          e.type === DidCommCredentialEventTypes.DidCommCredentialStateChanged
      ),
      filter((e) => previousState === undefined || e.payload.previousState === previousState),
      filter((e) => threadId === undefined || e.payload.credentialExchangeRecord.threadId === threadId),
      filter((e) => state === undefined || e.payload.credentialExchangeRecord.state === state),
      timeout(timeoutMs),
      catchError(() => {
        throw new Error(`Credential state ${state} not reached within ${timeoutMs}ms for thread ${threadId}`)
      }),
      map((e) => e.payload.credentialExchangeRecord)
    )
  )
}

export const getJsonLdModules = ({
  endpoint,
  autoAcceptCredentials,
  autoAcceptProofs,
}: {
  endpoint: string
  autoAcceptCredentials?: DidCommAutoAcceptCredential
  autoAcceptProofs?: DidCommAutoAcceptProof
}) =>
  ({
    didcomm: new DidCommModule({
      endpoints: [endpoint],
      connections: { autoAcceptConnections: true },
      credentials: {
        credentialProtocols: [
          new DidCommCredentialV2Protocol({ credentialFormats: [new DidCommJsonLdCredentialFormatService()] }),
        ],
        autoAcceptCredentials,
      },
      proofs: {
        autoAcceptProofs,
        proofProtocols: [
          new DidCommProofV2Protocol({ proofFormats: [new DidCommDifPresentationExchangeProofFormatService()] }),
        ],
      },
    }),
    jsonLd: new JsonLdModule({ documentLoader: testDocumentLoader }),
    cache: new CacheModule({ cache: new InMemoryLruCache({ limit: 100 }) }),
  }) as const

export type JsonLdTestsAgent = Agent<ReturnType<typeof getJsonLdModules>>

export async function setupJsonLdTests({
  issuerName,
  holderName,
  verifierName,
  autoAcceptCredentials,
  autoAcceptProofs,
}: {
  issuerName: string
  holderName: string
  verifierName: string
  autoAcceptCredentials?: DidCommAutoAcceptCredential
  autoAcceptProofs?: DidCommAutoAcceptProof
}) {
  const createAgent = (name: string, endpoint: string) =>
    new Agent(
      getAgentOptions(name, {}, {}, getJsonLdModules({ endpoint, autoAcceptCredentials, autoAcceptProofs }), {
        requireDidcomm: true,
      })
    )

  const issuerAgent = createAgent(issuerName, 'rxjs:issuer')
  const holderAgent = createAgent(holderName, 'rxjs:holder')
  const verifierAgent = createAgent(verifierName, 'rxjs:verifier')
  const agents = [issuerAgent, holderAgent, verifierAgent]

  setupSubjectTransports(agents)
  const [issuerReplay, holderReplay, verifierReplay] = setupEventReplaySubjects(agents, [
    DidCommCredentialEventTypes.DidCommCredentialStateChanged,
    DidCommProofEventTypes.ProofStateChanged,
  ])

  for (const agent of agents) await agent.initialize()

  const [issuerHolderConnection, holderIssuerConnection] = await makeConnection(issuerAgent, holderAgent)
  const [holderVerifierConnection, verifierHolderConnection] = await makeConnection(holderAgent, verifierAgent)

  return {
    issuerAgent,
    issuerReplay,
    holderAgent,
    holderReplay,
    verifierAgent,
    verifierReplay,
    issuerHolderConnectionId: issuerHolderConnection.id,
    holderIssuerConnectionId: holderIssuerConnection.id,
    holderVerifierConnectionId: holderVerifierConnection.id,
    verifierHolderConnectionId: verifierHolderConnection.id,
  }
}

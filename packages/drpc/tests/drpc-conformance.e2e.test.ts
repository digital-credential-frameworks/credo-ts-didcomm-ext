import { Agent, utils } from '@credo-ts/core'
import type { DidCommConnectionRecord } from '@credo-ts/didcomm'
import { DidCommMessageReceiver, DidCommMessageSender } from '@credo-ts/didcomm'
import { setupSubjectTransports } from '../../../tests'
import { getAgentOptions, makeConnection } from '../../../tests/helpers'
import type { DidCommDrpcRequest } from '../src'
import { DidCommDrpcModule, DidCommDrpcRepository, DidCommDrpcState } from '../src'

const modules = {
  drpc: new DidCommDrpcModule(),
}

const faberConfig = getAgentOptions('Faber Drpc Conformance', { endpoints: ['rxjs:faber'] }, {}, modules, {
  requireDidcomm: true,
})
const aliceConfig = getAgentOptions('Alice Drpc Conformance', { endpoints: ['rxjs:alice'] }, {}, modules, {
  requireDidcomm: true,
})

const DRPC_REQUEST_TYPE = 'https://didcomm.org/drpc/1.0/request'
const DRPC_RESPONSE_TYPE = 'https://didcomm.org/drpc/1.0/response'
const DRPC_PROBLEM_REPORT_TYPE = 'https://didcomm.org/drpc/1.0/problem-report'
const GENERIC_PROBLEM_REPORT_TYPE = 'https://didcomm.org/notification/1.0/problem-report'
const INVALID_REQUEST_ERROR = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }

describe('Drpc Conformance and Interop E2E', () => {
  let faberAgent: Agent
  let aliceAgent: Agent
  let aliceConnection: DidCommConnectionRecord
  let faberConnection: DidCommConnectionRecord
  let aliceSendMessage: ReturnType<typeof vi.spyOn>
  let faberSendMessage: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    faberAgent = new Agent(faberConfig)
    aliceAgent = new Agent(aliceConfig)

    setupSubjectTransports([faberAgent, aliceAgent])

    await faberAgent.initialize()
    await aliceAgent.initialize()
    ;[aliceConnection, faberConnection] = await makeConnection(aliceAgent, faberAgent)

    aliceSendMessage = vi.spyOn(aliceAgent.dependencyManager.resolve(DidCommMessageSender), 'sendMessage')
    faberSendMessage = vi.spyOn(faberAgent.dependencyManager.resolve(DidCommMessageSender), 'sendMessage')
  })

  afterEach(async () => {
    await faberAgent.shutdown()
    await aliceAgent.shutdown()
  })

  // Pushes a hand-built plaintext message through the agent's inbound path, as a peer would
  const injectMessage = async (agent: Agent, connection: DidCommConnectionRecord, message: Record<string, unknown>) => {
    const receiver = agent.dependencyManager.resolve(DidCommMessageReceiver)
    await receiver.receiveMessage({ '@id': utils.uuid(), ...message }, { connection })
  }

  // biome-ignore lint/suspicious/noExplicitAny: inspecting outbound message contexts in tests
  const sentMessages = (spy: ReturnType<typeof vi.spyOn>): any[] =>
    // biome-ignore lint/suspicious/noExplicitAny: inspecting outbound message contexts in tests
    spy.mock.calls.map((call: any[]) => call[0].message)

  const sendRequestAndGetRecord = async (request: DidCommDrpcRequest) => {
    const waitForResponse = await aliceAgent.modules.drpc.sendRequest(aliceConnection.id, request)
    const record = await aliceAgent.dependencyManager
      .resolve(DidCommDrpcRepository)
      .getSingleByQuery(aliceAgent.context, { connectionId: aliceConnection.id })
    return { waitForResponse, record }
  }

  describe('server', () => {
    test('accepts an ACA-Py style notification request without an id member', async () => {
      const received = faberAgent.modules.drpc.recvRequest()
      await injectMessage(faberAgent, faberConnection, {
        '@type': DRPC_REQUEST_TYPE,
        request: { jsonrpc: '2.0', method: 'notify' },
      })

      const incoming = await received
      expect(incoming?.request).toEqual({ jsonrpc: '2.0', method: 'notify' })

      await incoming?.sendResponse({})
      const responses = sentMessages(faberSendMessage).filter((message) => message.type === DRPC_RESPONSE_TYPE)
      expect(responses).toHaveLength(1)
      expect(responses[0].response).toEqual({})
    })

    test('automatically answers a single invalid request object with Invalid Request', async () => {
      await injectMessage(faberAgent, faberConnection, {
        '@type': DRPC_REQUEST_TYPE,
        request: { method: 'no-jsonrpc-member' },
      })

      const responses = sentMessages(faberSendMessage).filter((message) => message.type === DRPC_RESPONSE_TYPE)
      expect(responses).toHaveLength(1)
      expect(responses[0].response).toEqual(INVALID_REQUEST_ERROR)
    })

    test('automatically answers an empty batch with a single Invalid Request error object', async () => {
      await injectMessage(faberAgent, faberConnection, { '@type': DRPC_REQUEST_TYPE, request: [] })

      const responses = sentMessages(faberSendMessage).filter((message) => message.type === DRPC_RESPONSE_TYPE)
      expect(responses).toHaveLength(1)
      expect(responses[0].response).toEqual(INVALID_REQUEST_ERROR)
    })

    test('automatically answers an all-invalid batch with one error per entry', async () => {
      await injectMessage(faberAgent, faberConnection, { '@type': DRPC_REQUEST_TYPE, request: [1, 2, 3] })

      const responses = sentMessages(faberSendMessage).filter((message) => message.type === DRPC_RESPONSE_TYPE)
      expect(responses).toHaveLength(1)
      expect(responses[0].response).toEqual([INVALID_REQUEST_ERROR, INVALID_REQUEST_ERROR, INVALID_REQUEST_ERROR])
    })

    test('answers an unrecognizable request with a generic problem report on the request thread', async () => {
      const requestMessageId = utils.uuid()
      await injectMessage(faberAgent, faberConnection, {
        '@id': requestMessageId,
        '@type': DRPC_REQUEST_TYPE,
        request: 'this is not json-rpc',
      })

      const sent = sentMessages(faberSendMessage)
      expect(sent).toHaveLength(1)
      expect(sent[0].type).toBe(GENERIC_PROBLEM_REPORT_TYPE)
      expect(sent[0].thread?.threadId).toBe(requestMessageId)

      const record = await faberAgent.dependencyManager
        .resolve(DidCommDrpcRepository)
        .getSingleByQuery(faberAgent.context, { threadId: requestMessageId })
      expect(record.state).toBe(DidCommDrpcState.Completed)
    })
  })

  describe('client', () => {
    test('accepts an old-Credo response with empty objects inside the array without replying', async () => {
      const { waitForResponse, record } = await sendRequestAndGetRecord([
        { jsonrpc: '2.0', method: 'hello', id: 1 },
        { jsonrpc: '2.0', method: 'notify' },
      ])

      await injectMessage(aliceAgent, aliceConnection, {
        '@type': DRPC_RESPONSE_TYPE,
        '~thread': { thid: record.threadId },
        response: [{ jsonrpc: '2.0', result: 'Hello', id: 1 }, {}],
      })

      // The response is stored as received
      await expect(waitForResponse(1000)).resolves.toEqual([{ jsonrpc: '2.0', result: 'Hello', id: 1 }, {}])
      // Nothing is sent in reply to a response: the only outbound message is the request itself
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })

    test('accepts an ACA-Py style empty array response without replying', async () => {
      const { waitForResponse, record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'notify' })

      await injectMessage(aliceAgent, aliceConnection, {
        '@type': DRPC_RESPONSE_TYPE,
        '~thread': { thid: record.threadId },
        response: [],
      })

      await expect(waitForResponse(1000)).resolves.toEqual([])
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })

    test('accepts an ACA-Py style id-null result answering a notification without replying', async () => {
      const { waitForResponse, record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'notify' })

      await injectMessage(aliceAgent, aliceConnection, {
        '@type': DRPC_RESPONSE_TYPE,
        '~thread': { thid: record.threadId },
        response: { jsonrpc: '2.0', id: null, result: 'ok' },
      })

      await expect(waitForResponse(1000)).resolves.toEqual({ jsonrpc: '2.0', id: null, result: 'ok' })
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })

    test('accepts a malformed response with both result and error without replying', async () => {
      const { waitForResponse, record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'hello', id: 1 })

      await injectMessage(aliceAgent, aliceConnection, {
        '@type': DRPC_RESPONSE_TYPE,
        '~thread': { thid: record.threadId },
        response: { jsonrpc: '2.0', id: 1, result: 'ok', error: { code: -32603, message: 'both' } },
      })

      await expect(waitForResponse(1000)).resolves.toMatchObject({ result: 'ok' })

      const updatedRecord = await aliceAgent.dependencyManager
        .resolve(DidCommDrpcRepository)
        .getById(aliceAgent.context, record.id)
      expect(updatedRecord.state).toBe(DidCommDrpcState.Completed)
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })

    test.each([['thid'], ['pthid']])(
      'abandons the exchange on a generic problem report correlated by %s without replying',
      async (threadKey) => {
        const { waitForResponse, record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'hello', id: 1 })

        await injectMessage(aliceAgent, aliceConnection, {
          '@type': GENERIC_PROBLEM_REPORT_TYPE,
          '~thread': { [threadKey]: record.threadId },
          description: { en: 'Request is not recognizable as a JSON-RPC request', code: 'invalid-request' },
        })

        await expect(waitForResponse(1000)).rejects.toThrow('abandoned')

        const updatedRecord = await aliceAgent.dependencyManager
          .resolve(DidCommDrpcRepository)
          .getById(aliceAgent.context, record.id)
        expect(updatedRecord.state).toBe(DidCommDrpcState.Abandoned)
        expect(sentMessages(aliceSendMessage)).toHaveLength(1)
      }
    )

    test('abandons the exchange on a drpc problem report without replying', async () => {
      const { waitForResponse, record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'hello', id: 1 })

      await injectMessage(aliceAgent, aliceConnection, {
        '@type': DRPC_PROBLEM_REPORT_TYPE,
        '~thread': { thid: record.threadId },
        description: { en: 'Request is not recognizable as a JSON-RPC request', code: 'invalid-request' },
      })

      await expect(waitForResponse(1000)).rejects.toThrow('abandoned')

      const updatedRecord = await aliceAgent.dependencyManager
        .resolve(DidCommDrpcRepository)
        .getById(aliceAgent.context, record.id)
      expect(updatedRecord.state).toBe(DidCommDrpcState.Abandoned)
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })

    test('leaves the exchange untouched by an unrelated generic problem report', async () => {
      const { record } = await sendRequestAndGetRecord({ jsonrpc: '2.0', method: 'hello', id: 1 })

      // Not matched to a DRPC exchange: the middleware passes it on, and the agent has no generic
      // problem report handler, which surfaces as a local error and never an outbound message
      await expect(
        injectMessage(aliceAgent, aliceConnection, {
          '@type': GENERIC_PROBLEM_REPORT_TYPE,
          '~thread': { thid: 'some-other-thread' },
          description: { en: 'unrelated', code: 'other' },
        })
      ).rejects.toThrow()

      const updatedRecord = await aliceAgent.dependencyManager
        .resolve(DidCommDrpcRepository)
        .getById(aliceAgent.context, record.id)
      expect(updatedRecord.state).toBe(DidCommDrpcState.RequestSent)
      expect(sentMessages(aliceSendMessage)).toHaveLength(1)
    })
  })
})

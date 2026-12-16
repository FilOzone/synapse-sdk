import assert from 'assert'
import { setup } from 'iso-web/msw'
import { createWalletClient, custom, http, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { calibration } from '../src/chains.ts'
import { ADDRESSES, JSONRPC, PRIVATE_KEYS, presets } from '../src/mocks/jsonrpc/index.ts'
import { login, loginCall, loginSync } from '../src/session-key/login.ts'

describe('login', () => {
  const server = setup()
  const account = privateKeyToAccount(PRIVATE_KEYS.key1)
  const zeroAddressError = { name: 'ValidationError', message: /zero address/ }

  before(async () => {
    await server.start()
  })

  after(() => {
    server.stop()
  })

  beforeEach(() => {
    server.resetHandlers()
  })

  function createRecordingClient() {
    const requests: string[] = []
    const client = createWalletClient({
      account,
      chain: calibration,
      transport: custom({
        request: async ({ method }) => {
          requests.push(method)
          throw new Error(`unexpected request: ${method}`)
        },
      }),
    })
    return { client, requests }
  }

  describe('loginCall', () => {
    it('should create call for a session key address', () => {
      const call = loginCall({
        chain: calibration,
        address: ADDRESSES.client1,
        expiresAt: 123n,
      })

      assert.equal(call.functionName, 'login')
      assert.equal(call.address, calibration.contracts.sessionKeyRegistry.address)
      assert.equal(call.args[0], ADDRESSES.client1)
      assert.equal(call.args[1], 123n)
      assert.equal(call.args[3], 'synapse')
    })

    it('should throw for the zero address', () => {
      assert.throws(() => loginCall({ chain: calibration, address: zeroAddress }), zeroAddressError)
    })

    it('should not validate a malformed address', () => {
      const call = loginCall({ chain: calibration, address: '0x123' })

      assert.equal(call.args[0], '0x123')
    })
  })

  describe('login (with mocked RPC)', () => {
    it('should authorize a session key and return transaction hash', async () => {
      let loginArgs: readonly unknown[] | undefined
      server.use(
        JSONRPC({
          ...presets.basic,
          sessionKeyRegistry: {
            ...presets.basic.sessionKeyRegistry,
            login: (args) => {
              loginArgs = args
              return []
            },
          },
        })
      )

      const client = createWalletClient({ account, chain: calibration, transport: http() })
      const hash = await login(client, { address: ADDRESSES.client1, expiresAt: 123n })

      assert.equal(hash.length, 66)
      assert.equal(loginArgs?.[0], ADDRESSES.client1)
    })

    it('should throw for the zero address without sending a request', async () => {
      const { client, requests } = createRecordingClient()

      await assert.rejects(login(client, { address: zeroAddress }), zeroAddressError)
      assert.deepEqual(requests, [])
    })
  })

  describe('loginSync', () => {
    it('should throw for the zero address without sending a request', async () => {
      const { client, requests } = createRecordingClient()

      await assert.rejects(loginSync(client, { address: zeroAddress }), zeroAddressError)
      assert.deepEqual(requests, [])
    })
  })
})

import assert from 'assert'
import { setup } from 'iso-web/msw'
import { createWalletClient, decodeFunctionData, encodeEventTopics, http, numberToHex, parseTransaction } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as Abis from '../src/abis/index.ts'
import { calibration, mainnet } from '../src/chains.ts'
import { JSONRPC, PRIVATE_KEYS, presets } from '../src/mocks/jsonrpc/index.ts'
import { removeProvider, removeProviderCall, removeProviderSync } from '../src/sp-registry/remove-provider.ts'

describe('removeProvider', () => {
  const server = setup()

  before(async () => {
    await server.start()
  })

  after(() => {
    server.stop()
  })

  beforeEach(() => {
    server.resetHandlers()
  })

  describe('removeProviderCall', () => {
    it('should create call with calibration chain defaults', () => {
      const call = removeProviderCall({
        chain: calibration,
      })

      assert.equal(call.functionName, 'removeProvider')
      assert.equal(call.address, calibration.contracts.serviceProviderRegistry.address)
      assert.equal(call.abi, calibration.contracts.serviceProviderRegistry.abi)
      assert.deepEqual(call.args, [])
    })

    it('should create call with mainnet chain defaults', () => {
      const call = removeProviderCall({
        chain: mainnet,
      })

      assert.equal(call.functionName, 'removeProvider')
      assert.equal(call.address, mainnet.contracts.serviceProviderRegistry.address)
      assert.equal(call.abi, mainnet.contracts.serviceProviderRegistry.abi)
      assert.deepEqual(call.args, [])
    })

    it('should use custom address when provided', () => {
      const customAddress = '0x1234567890123456789012345678901234567890'
      const call = removeProviderCall({
        chain: calibration,
        contractAddress: customAddress,
      })

      assert.equal(call.address, customAddress)
    })

    it('should send an empty signature by default when removing by ID', () => {
      const call = removeProviderCall({ chain: calibration, providerId: 1n })

      assert.deepEqual(call.args, [1n, '0x'])
    })

    it('should pass a payee signature through when removing by ID', () => {
      const signature = `0x${'ab'.repeat(65)}` as const
      const call = removeProviderCall({ chain: calibration, providerId: 1n, signature })

      assert.deepEqual(call.args, [1n, signature])
    })

    it('should reject a signature without providerId', () => {
      assert.throws(
        () => removeProviderCall({ chain: calibration, signature: `0x${'ab'.repeat(65)}` }),
        /A removal signature requires providerId/
      )
    })
  })

  describe('removeProvider (with mocked RPC)', () => {
    it('should remove provider and return transaction hash', async () => {
      server.use(
        JSONRPC({
          ...presets.basic,
          serviceRegistry: {
            ...presets.basic.serviceRegistry,
            removeProvider: (args) => {
              assert.equal(args, undefined)
              return []
            },
          },
        })
      )

      const account = privateKeyToAccount(PRIVATE_KEYS.key1)
      const client = createWalletClient({
        account,
        chain: calibration,
        transport: http(),
      })

      const hash = await removeProvider(client, {})

      assert.ok(hash.startsWith('0x'))
      assert.equal(hash.length, 66) // 0x + 64 hex chars
    })
  })

  describe('removeProviderSync', () => {
    it('should remove a provider by ID with its separate payee wallet and wait for confirmation', async () => {
      let onHashCalled = false
      let onHashValue: string | undefined
      const providerId = 1n
      const payee = privateKeyToAccount(PRIVATE_KEYS.key2)
      const txHash = `0x${'12'.repeat(32)}` as const

      // Create the event log data for the receipt
      const topics = encodeEventTopics({
        abi: Abis.serviceProviderRegistry,
        eventName: 'ProviderRemoved',
        args: {
          providerId,
        },
      })

      server.use(
        JSONRPC({
          ...presets.basic,
          serviceRegistry: {
            ...presets.basic.serviceRegistry,
            removeProvider: (args, _value, from) => {
              assert.deepEqual(args, [providerId, '0x'])
              assert.equal(from.toLowerCase(), payee.address.toLowerCase())
              return []
            },
          },
          eth_sendRawTransaction: ([serialized]) => {
            const { data } = parseTransaction(serialized)
            assert.ok(data)
            const call = decodeFunctionData({ abi: Abis.serviceProviderRegistry, data })
            assert.equal(call.functionName, 'removeProvider')
            assert.deepEqual(call.args, [providerId, '0x'])
            return txHash
          },
          eth_getTransactionReceipt: (params) => {
            const [hash] = params
            return {
              hash,
              from: payee.address,
              to: calibration.contracts.serviceProviderRegistry.address,
              contractAddress: null,
              index: 0,
              root: '0x0000000000000000000000000000000000000000000000000000000000000000',
              gasUsed: numberToHex(50000n),
              gasPrice: numberToHex(1000000000n),
              cumulativeGasUsed: numberToHex(50000n),
              effectiveGasPrice: numberToHex(1000000000n),
              logsBloom: `0x${'0'.repeat(512)}`,
              blockHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
              blockNumber: numberToHex(1000000n),
              logs: [
                {
                  address: calibration.contracts.serviceProviderRegistry.address,
                  topics,
                  data: '0x',
                  blockHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
                  blockNumber: numberToHex(1000000n),
                  transactionHash: hash,
                  transactionIndex: numberToHex(0),
                  logIndex: numberToHex(0),
                  removed: false,
                },
              ],
              status: '0x1',
            }
          },
        })
      )

      const client = createWalletClient({
        account: payee,
        chain: calibration,
        transport: http(),
      })

      const { receipt, event } = await removeProviderSync(client, {
        providerId,
        onHash: (hash) => {
          onHashCalled = true
          onHashValue = hash
        },
      })

      assert.ok(onHashCalled, 'onHash callback should be called')
      assert.equal(onHashValue, txHash, 'onHash should receive the submitted hash')
      assert.ok(receipt, 'Receipt should exist')
      assert.equal(receipt.status, 'success')
      assert.ok(event, 'Event should exist')
      assert.equal(event.eventName, 'ProviderRemoved')
      assert.equal(event.args.providerId, providerId)
    })
  })
})

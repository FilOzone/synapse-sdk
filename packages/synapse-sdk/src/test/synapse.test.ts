/* globals describe it beforeEach */

/**
 * Basic tests for Synapse class
 */

import { calibration } from '@filoz/synapse-core/chains'
import { DownloadPieceError } from '@filoz/synapse-core/errors'
import * as Mocks from '@filoz/synapse-core/mocks'
import * as Piece from '@filoz/synapse-core/piece'
import { AbortError } from '@filoz/synapse-core/sp'
import { readAllBytes } from '@filoz/synapse-core/utils'
import { rejects } from 'assert'
import { assert } from 'chai'
import { setup } from 'iso-web/msw'
import { HttpResponse, http } from 'msw'
import pDefer from 'p-defer'
import { type Address, createWalletClient, isAddressEqual, parseUnits, http as viemHttp } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { PaymentsService } from '../payments/index.ts'
import type { StorageContext } from '../storage/context.ts'
import { Synapse } from '../synapse.ts'
import { SIZE_CONSTANTS } from '../utils/constants.ts'

// mock server for testing
const server = setup()

const providers = [Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]
const providerIds = providers.map((provider) => provider.providerId)
const account = privateKeyToAccount(Mocks.PRIVATE_KEYS.key1)
const client = createWalletClient({
  chain: calibration,
  transport: viemHttp(),
  account,
})

describe('Synapse', () => {
  before(async () => {
    await server.start()
  })

  after(() => {
    server.stop()
  })
  beforeEach(() => {
    server.resetHandlers()
  })

  describe('StorageManager access', () => {
    it('should provide access to StorageManager via synapse.storage', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = Synapse.create({
        chain: calibration,
        account,
        source: null,
      })

      // Should be able to access storage manager
      assert.exists(synapse.storage)
      assert.isObject(synapse.storage)

      // Should have all storage manager methods available
      assert.isFunction(synapse.storage.upload)
      assert.isFunction(synapse.storage.download)
      assert.isFunction(synapse.storage.downloadStream)
      assert.isFunction(synapse.storage.createContext)
      assert.isFunction(synapse.storage.getDefaultContext)
      assert.isFunction(synapse.storage.findDataSets)
    })

    it('should create storage manager with CDN settings', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({
        client,
        source: null,
        withCDN: true,
      })

      assert.exists(synapse.storage)
      // The storage manager should inherit the withCDN setting
      // We can't directly test this without accessing private properties
      // but it will be used in upload/download operations
    })

    it('should return same storage manager instance', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })

      const storage1 = synapse.storage
      const storage2 = synapse.storage

      // Should be the same instance
      assert.equal(storage1, storage2)
    })
  })

  describe('Payment access', () => {
    it('should provide read-only access to payments', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })

      // Should be able to access payments
      assert.exists(synapse.payments)
      assert.isTrue(synapse.payments instanceof PaymentsService)

      // Should have all payment methods available
      assert.isFunction(synapse.payments.walletBalance)
      assert.isFunction(synapse.payments.balance)
      assert.isFunction(synapse.payments.deposit)
      assert.isFunction(synapse.payments.withdraw)
      assert.isFunction(synapse.payments.decimals)

      // payments property should be read-only (getter only)
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(synapse), 'payments')
      assert.exists(descriptor?.get)
      assert.notExists(descriptor?.set)
    })
  })

  describe('getProviderInfo', () => {
    it('should get provider info for valid approved provider', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))

      const synapse = new Synapse({ client, source: null })
      const providerInfo = await synapse.getProviderInfo(Mocks.ADDRESSES.serviceProvider1)

      assert.ok(isAddressEqual(providerInfo.serviceProvider as Address, Mocks.ADDRESSES.serviceProvider1))
      assert.equal(providerInfo.pdp.serviceURL, 'https://pdp.example.com')
    })

    it('should throw for invalid provider address', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })

      try {
        // @ts-expect-error - invalid address
        await synapse.getProviderInfo('invalid-address')
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'Address "invalid-address" is invalid')
      }
    })

    it('should throw for non-found provider', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: {
            ...Mocks.presets.basic.serviceRegistry,
          },
        })
      )

      try {
        const synapse = new Synapse({ client, source: null })
        await synapse.getProviderInfo(Mocks.ADDRESSES.zero)
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'not found in registry')
      }
    })

    it('should throw when provider not found', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: {
            ...Mocks.presets.basic.serviceRegistry,
          },
        })
      )

      try {
        const synapse = new Synapse({ client, source: null })
        await synapse.getProviderInfo(Mocks.ADDRESSES.zero)
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'not found')
      }
    })
  })

  describe('download', () => {
    it('should validate PieceCID input', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })

      try {
        await synapse.storage.download({ pieceCid: 'invalid-piece-link' })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'Invalid PieceCID')
        assert.include(error.message, 'invalid-piece-link')
      }
    })

    it('should accept valid PieceCID string', async () => {
      // Create test data that matches the expected PieceCID
      const testData = new TextEncoder().encode('test data')
      server.use(
        Mocks.JSONRPC(Mocks.presets.basic),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )

      const synapse = new Synapse({ client, source: null })

      // Use the actual PieceCID for 'test data'
      const testPieceCid = 'bafkzcibcoybm2jlqsbekq6uluyl7xm5ffemw7iuzni5ez3a27iwy4qu3ssebqdq'
      const data = await synapse.storage.download({ pieceCid: testPieceCid })

      // Should return Uint8Array
      assert.isTrue(data instanceof Uint8Array)
      assert.equal(new TextDecoder().decode(data), 'test data')
    })

    it('should pass withCDN option to retriever', async () => {
      const deferred = pDefer<{ cid: string; wallet: string }>()
      const testData = new TextEncoder().encode('test data')
      server.use(
        Mocks.JSONRPC({ ...Mocks.presets.basic }),
        http.head<{ cid: string; wallet: string }>(`https://:wallet.calibration.filbeam.io/:cid`, async () => {
          return HttpResponse.text('ok', { status: 200 })
        }),
        http.get<{ cid: string; wallet: string }>(`https://:wallet.calibration.filbeam.io/:cid`, async ({ params }) => {
          deferred.resolve(params)
          return HttpResponse.arrayBuffer(testData.buffer)
        }),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )

      const synapse = new Synapse({
        client,
        source: null,
        withCDN: false, // Instance default
      })

      const testPieceCid = 'bafkzcibcoybm2jlqsbekq6uluyl7xm5ffemw7iuzni5ez3a27iwy4qu3ssebqdq'

      // Test with explicit withCDN
      await synapse.storage.download({ pieceCid: testPieceCid, withCDN: true })
      const result = await deferred.promise

      const { cid, wallet } = result
      assert.equal(cid, testPieceCid)
      assert.ok(isAddressEqual(wallet as Address, Mocks.ADDRESSES.client1))

      // Test without explicit withCDN (should use instance default)
      const data = await synapse.storage.download({ pieceCid: testPieceCid })
      assert.isTrue(data instanceof Uint8Array)
      assert.equal(new TextDecoder().decode(data), 'test data')
    })

    it('should pass providerAddress option to retriever', async () => {
      let providerAddressReceived: string | undefined
      const testData = new TextEncoder().encode('test data')

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          debug: false,
          serviceRegistry: {
            ...Mocks.presets.basic.serviceRegistry,
            getProviderIdByAddress: (data) => {
              providerAddressReceived = data[0]
              return [1n]
            },
          },
        }),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )
      const synapse = new Synapse({
        client,
        source: null,
      })

      const testPieceCid = 'bafkzcibcoybm2jlqsbekq6uluyl7xm5ffemw7iuzni5ez3a27iwy4qu3ssebqdq'
      const testProvider = '0x1234567890123456789012345678901234567890'

      await synapse.storage.download({ pieceCid: testPieceCid, providerAddress: testProvider })
      assert.equal(providerAddressReceived, testProvider)
    })

    it('should handle download errors', async () => {
      server.use(
        Mocks.JSONRPC(Mocks.presets.basic),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.error()
        })
      )

      const synapse = new Synapse({
        client,
        source: null,
      })

      const testPieceCid = 'bafkzcibcoybm2jlqsbekq6uluyl7xm5ffemw7iuzni5ez3a27iwy4qu3ssebqdq'

      try {
        await synapse.storage.download({ pieceCid: testPieceCid })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(
          error.message,
          'All provider retrieval attempts failed and no additional retriever method was configured'
        )
      }
    })
  })

  describe('downloadStream', () => {
    const testData = new TextEncoder().encode('test data')
    const testPieceCid = 'bafkzcibcoybm2jlqsbekq6uluyl7xm5ffemw7iuzni5ez3a27iwy4qu3ssebqdq'

    function servePiece(body: Uint8Array) {
      server.use(
        Mocks.JSONRPC(Mocks.presets.basic),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(body.buffer)
        })
      )
    }

    it('should stream and validate a piece', async () => {
      servePiece(testData)
      const synapse = new Synapse({ client, source: null })

      const stream = await synapse.storage.downloadStream({ pieceCid: testPieceCid })
      assert.instanceOf(stream, ReadableStream)
      assert.equal(new TextDecoder().decode(await readAllBytes(stream)), 'test data')
    })

    it('should error the stream when the PieceCID does not match', async () => {
      servePiece(new TextEncoder().encode('test date')) // same length, different bytes
      const synapse = new Synapse({ client, source: null })

      const stream = await synapse.storage.downloadStream({ pieceCid: testPieceCid })
      await rejects(
        readAllBytes(stream),
        (error) =>
          error instanceof DownloadPieceError && error.details?.includes('PieceCID verification failed') === true
      )
    })

    it('should skip validation when validate is false', async () => {
      servePiece(new TextEncoder().encode('wrong data'))
      const synapse = new Synapse({ client, source: null })

      const stream = await synapse.storage.downloadStream({ pieceCid: testPieceCid, validate: false })
      assert.equal(new TextDecoder().decode(await readAllBytes(stream)), 'wrong data')
    })

    it('should reject without starting discovery when the signal is already aborted', async () => {
      let headRequests = 0
      server.use(
        Mocks.JSONRPC(Mocks.presets.basic),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          headRequests++
          return new HttpResponse(null, { status: 200 })
        })
      )
      const synapse = new Synapse({ client, source: null })

      await rejects(synapse.storage.downloadStream({ pieceCid: testPieceCid, signal: AbortSignal.abort() }), AbortError)
      assert.equal(headRequests, 0)
    })

    it('should reject with AbortError when the signal aborts during discovery', async () => {
      const controller = new AbortController()
      server.use(
        Mocks.JSONRPC(Mocks.presets.basic),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          controller.abort()
          return new HttpResponse(null, { status: 404 })
        })
      )
      const synapse = new Synapse({ client, source: null })

      await rejects(synapse.storage.downloadStream({ pieceCid: testPieceCid, signal: controller.signal }), AbortError)
    })

    it('should reject context combined with withCDN or providerAddress', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })
      const context = {} as StorageContext

      await rejects(
        synapse.storage.downloadStream({ pieceCid: testPieceCid, context, withCDN: true }),
        /StorageManager downloadStream failed: Cannot specify both 'context' and other options: withCDN/
      )
      await rejects(
        synapse.storage.downloadStream({
          pieceCid: testPieceCid,
          context,
          providerAddress: '0x1234567890123456789012345678901234567890',
        }),
        /StorageManager downloadStream failed: Cannot specify both 'context' and other options: providerAddress/
      )
    })

    it('should validate PieceCID input', async () => {
      server.use(Mocks.JSONRPC(Mocks.presets.basic))
      const synapse = new Synapse({ client, source: null })

      await rejects(
        synapse.storage.downloadStream({ pieceCid: 'invalid-piece-link' }),
        /StorageManager downloadStream failed: Invalid PieceCID/
      )
      await rejects(
        synapse.storage.download({ pieceCid: 'invalid-piece-link' }),
        /StorageManager download failed: Invalid PieceCID/
      )
    })
  })

  describe('getStorageInfo', () => {
    it('should return comprehensive storage information', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))

      const synapse = new Synapse({ client, source: null })
      const storageInfo = await synapse.storage.getStorageInfo()

      // Check pricing
      assert.exists(storageInfo.pricing)
      assert.exists(storageInfo.pricing.noCDN)
      assert.exists(storageInfo.pricing.withCDN)

      // Verify pricing calculations (2.5 USDFC per TiB per month)
      const expectedNoCDNMonthly = parseUnits('2.5', 18) // 2.5 USDFC
      assert.equal(storageInfo.pricing.noCDN.perTiBPerMonth, expectedNoCDNMonthly)

      // Check providers
      assert.equal(storageInfo.providers.length, 2)
      assert.equal(storageInfo.providers[0].serviceProvider, Mocks.ADDRESSES.serviceProvider1)
      assert.equal(storageInfo.providers[1].serviceProvider, Mocks.ADDRESSES.serviceProvider2)

      // Check service parameters
      assert.equal(storageInfo.serviceParameters.epochsPerMonth, 86400n)
      assert.equal(storageInfo.serviceParameters.epochsPerDay, 2880n)
      assert.equal(storageInfo.serviceParameters.epochDuration, 30)
      assert.equal(storageInfo.serviceParameters.minUploadSize, 1)
      assert.equal(storageInfo.serviceParameters.maxUploadSize, SIZE_CONSTANTS.MAX_UPLOAD_SIZE)

      // Check allowances (including operator approval flag)
      assert.exists(storageInfo.allowances)
      assert.equal(storageInfo.allowances?.isApproved, true)
      assert.equal(storageInfo.allowances?.service, Mocks.ADDRESSES.calibration.warmStorage)
      assert.equal(storageInfo.allowances?.rateAllowance, 1000000n)
      assert.equal(storageInfo.allowances?.lockupAllowance, 10000000n)
    })

    it('should handle missing allowances gracefully', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          payments: {
            operatorApprovals: () => [false, 0n, 0n, 0n, 0n, 0n],
          },
        })
      )

      const synapse = new Synapse({ client, source: null })
      const storageInfo = await synapse.storage.getStorageInfo()

      // Should still return data with null allowances
      assert.exists(storageInfo.pricing)
      assert.exists(storageInfo.providers)
      assert.exists(storageInfo.serviceParameters)
      assert.deepEqual(storageInfo.allowances, {
        isApproved: false,
        service: Mocks.ADDRESSES.calibration.warmStorage,
        rateAllowance: 0n,
        lockupAllowance: 0n,
        rateUsed: 0n,
        lockupUsed: 0n,
        maxLockupPeriod: 0n,
      })
    })

    it('should handle contract call failures', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getPriceList: () => {
              throw new Error('RPC error')
            },
          },
        })
      )
      try {
        const synapse = new Synapse({ client, source: null })
        await synapse.storage.getStorageInfo()
        assert.fail('Should have thrown')
      } catch (error: any) {
        // The error should bubble up from the contract call
        assert.include(error.message, 'RPC error')
      }
    })
  })

  describe('createContexts', () => {
    let synapse: Synapse
    const endorsedProviderIds: bigint[] = []

    beforeEach(async () => {
      endorsedProviderIds.length = 0
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
          endorsements: {
            getProviderIds: () => [endorsedProviderIds],
          },
        })
      )
      synapse = new Synapse({ client, source: null })
      for (const { products } of [Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]) {
        server.use(
          Mocks.PING({
            baseUrl: products[0].offering.serviceURL,
          })
        )
      }
    })

    it('selects specified providerIds', async () => {
      const contexts = await synapse.storage.createContexts({
        providerIds: [Mocks.PROVIDERS.provider1.providerId, Mocks.PROVIDERS.provider2.providerId],
      })
      assert.equal(contexts.length, 2)
      assert.equal(BigInt(contexts[0].provider.id), Mocks.PROVIDERS.provider1.providerId)
      assert.equal(BigInt(contexts[1].provider.id), Mocks.PROVIDERS.provider2.providerId)
      // should create new data sets
      assert.equal((contexts[0] as any)._dataSetId, undefined)
      assert.equal((contexts[1] as any)._dataSetId, undefined)
    })

    it('uses existing data set specified by providerId when metadata matches', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        providerIds: [Mocks.PROVIDERS.provider1.providerId],
        metadata,
        copies: 1,
      })
      assert.equal(contexts.length, 1)
      assert.equal(BigInt(contexts[0].provider.id), Mocks.PROVIDERS.provider1.providerId)
      // should use existing data set
      assert.equal((contexts[0] as any)._dataSetId, 1n)
    })

    it('creates new data set when metadata does not fully match existing data set', async () => {
      const metadata = {
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        providerIds: [Mocks.PROVIDERS.provider1.providerId],
        metadata,
        copies: 1,
      })
      assert.equal(contexts.length, 1)
      assert.equal(BigInt(contexts[0].provider.id), Mocks.PROVIDERS.provider1.providerId)
      // Existing data set has { environment: 'test', withCDN: '' } which differs from { withCDN: '' }
      assert.equal((contexts[0] as any)._dataSetId, undefined)
    })

    it('fails when provided an invalid providerId', async () => {
      try {
        await synapse.storage.createContexts({
          providerIds: [3n, 4n],
        })
        assert.fail('Expected createContexts to fail for invalid specified providerIds')
      } catch (error: any) {
        assert.include(error.message, 'Provider ID 3 not found in registry')
      }
    })

    it('selects providers specified by data set id', async () => {
      const contexts1 = await synapse.storage.createContexts({
        copies: 1,
        dataSetIds: [1n],
      })
      assert.equal(contexts1.length, 1)
      assert.equal(contexts1[0].provider.id, 1n)
      assert.equal((contexts1[0] as any)._dataSetId, 1n)
    })

    it('fails when provided an invalid data set id', async () => {
      // Test dataSetId 0: should fail with "does not exist" (pdpRailId is 0)
      try {
        await synapse.storage.createContexts({
          copies: 1,
          dataSetIds: [0n],
        })
        assert.fail('Expected createContexts to fail for data set id 0')
      } catch (error: any) {
        assert.include(error?.message, 'Data set 0 does not exist')
      }

      // Test dataSetId 2: should fail (not in mock data, so pdpRailId will be 0)
      try {
        await synapse.storage.createContexts({
          copies: 1,
          dataSetIds: [2n],
        })
        assert.fail('Expected createContexts to fail for data set id 2')
      } catch (error: any) {
        assert.include(error?.message, 'Data set 2 does not exist')
      }
    })

    it('deduplicates dataSetIds and defaults count to deduped length', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        dataSetIds: [1n, 1n],
        metadata,
      })
      assert.equal(contexts.length, 1)
      assert.equal((contexts[0] as any)._dataSetId, 1n)
    })

    it('throws when count mismatches deduped dataSetIds', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      try {
        await synapse.storage.createContexts({
          copies: 2,
          dataSetIds: [1n, 1n],
          metadata,
        })
        assert.fail('Expected createContexts to throw for count mismatch')
      } catch (error: any) {
        assert.include(error.message, 'Requested 2 context(s)')
        assert.include(error.message, 'resolved to 1 after deduplication')
      }
    })

    it('deduplicates providerIds and defaults count to deduped length', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        providerIds: [Mocks.PROVIDERS.provider1.providerId, Mocks.PROVIDERS.provider1.providerId],
        metadata,
      })
      assert.equal(contexts.length, 1)
      assert.equal((contexts[0] as any)._dataSetId, 1n)
    })

    it('throws when count mismatches deduped providerIds', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      try {
        await synapse.storage.createContexts({
          copies: 2,
          providerIds: [Mocks.PROVIDERS.provider1.providerId, Mocks.PROVIDERS.provider1.providerId],
          metadata,
        })
        assert.fail('Expected createContexts to throw for count mismatch')
      } catch (error: any) {
        assert.include(error.message, 'Requested 2 context(s)')
        assert.include(error.message, 'resolved to 1 after deduplication')
      }
    })

    it('throws when dataSetIds resolve to duplicate providers', async () => {
      // Override getDataSet so both dataSetId 1 and 2 resolve to providerId 1
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getDataSet: (args: readonly [bigint]) => {
              const [dataSetId] = args
              return [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: dataSetId,
                  providerId: 1n, // Same provider for both
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                  cdnEndEpoch: 0n,
                },
              ]
            },
          },
        })
      )
      try {
        await synapse.storage.createContexts({
          dataSetIds: [1n, 2n],
        })
        assert.fail('Expected error for duplicate providers')
      } catch (error: any) {
        assert.include(error.message, 'dataSetIds resolve to duplicate providers')
      }
    })

    it('throws when both dataSetIds and providerIds are specified', async () => {
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      try {
        await synapse.storage.createContexts({
          copies: 2,
          dataSetIds: [1n],
          providerIds: [Mocks.PROVIDERS.provider1.providerId],
          metadata,
        })
        assert.fail('Expected createContexts to throw')
      } catch (error: any) {
        assert.include(error.message, "Cannot specify both 'dataSetIds' and 'providerIds'")
      }
    })

    it('selects existing data set by default when metadata matches', async () => {
      endorsedProviderIds.push(...providerIds)
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        copies: 1,
        metadata,
      })
      assert.equal(contexts.length, 1)
      assert.equal(contexts[0].provider.id, 1n)
      assert.equal((contexts[0] as any)._dataSetId, 1n)
    })

    it('avoids existing data set when provider is excluded even when metadata matches', async () => {
      endorsedProviderIds.push(...providerIds)
      const metadata = {
        environment: 'test',
        withCDN: '',
      }
      const contexts = await synapse.storage.createContexts({
        copies: 1,
        metadata,
        excludeProviderIds: [1n],
      })
      assert.equal(contexts.length, 1)
      assert.notEqual(contexts[0].provider.id, 1n)
    })

    it('can select new data sets from different providers using default params', async () => {
      endorsedProviderIds.push(...providerIds)
      const contexts = await synapse.storage.createContexts()
      assert.equal(contexts.length, 2)
      assert.equal((contexts[0] as any)._dataSetId, undefined)
      assert.equal((contexts[1] as any)._dataSetId, undefined)
      assert.notEqual(contexts[0].provider.id, contexts[1].provider.id)

      // should return the same contexts when invoked again
      const defaultContexts = await synapse.storage.createContexts()
      assert.isTrue(defaultContexts === contexts)
      assert.strictEqual(await synapse.storage.createContexts({ providerIds: [], dataSetIds: [] }), contexts)
    })

    it('selects explicit dataSetIds after caching default contexts', async () => {
      endorsedProviderIds.push(...providerIds)
      const defaultContexts = await synapse.storage.createContexts()
      assert.lengthOf(defaultContexts, 2)

      const contexts = await synapse.storage.createContexts({ dataSetIds: [1n] })
      assert.deepEqual(
        contexts.map((context) => context.dataSetId),
        [1n]
      )
      assert.strictEqual(await synapse.storage.createContexts(), defaultContexts)
    })

    it('selects explicit providerIds after caching default contexts', async () => {
      endorsedProviderIds.push(...providerIds)
      const defaultContexts = await synapse.storage.createContexts()
      assert.lengthOf(defaultContexts, 2)

      const providerId = Mocks.PROVIDERS.provider2.providerId
      const contexts = await synapse.storage.createContexts({ providerIds: [providerId] })
      assert.deepEqual(
        contexts.map((context) => context.provider.id),
        [providerId]
      )
    })

    it('rejects conflicting IDs after caching default contexts', async () => {
      endorsedProviderIds.push(...providerIds)
      const defaultContexts = await synapse.storage.createContexts()
      assert.lengthOf(defaultContexts, 2)

      await rejects(
        synapse.storage.createContexts({ dataSetIds: [1n], providerIds: [Mocks.PROVIDERS.provider1.providerId] }),
        /Cannot specify both 'dataSetIds' and 'providerIds'/
      )
    })

    it('throws when no endorsed providers are available', async () => {
      try {
        await synapse.storage.createContexts({ copies: 1 })
        assert.fail('Expected createContexts to throw when no endorsed provider is available')
      } catch (error: any) {
        assert.include(error.message, 'No endorsed provider available')
      }
    })

    it('pings endorsed providers concurrently while preserving rank', async () => {
      endorsedProviderIds.push(...providerIds)
      const secondPingStarted = pDefer<void>()
      server.use(
        http.get(`${providers[0].products[0].offering.serviceURL}/pdp/ping`, async () => {
          await secondPingStarted.promise
          return new HttpResponse(null, { status: 200 })
        }),
        http.get(`${providers[1].products[0].offering.serviceURL}/pdp/ping`, () => {
          secondPingStarted.resolve()
          return new HttpResponse(null, { status: 200 })
        })
      )

      const contexts = await synapse.storage.createContexts({
        copies: 1,
        metadata: { environment: 'test' },
      })

      assert.equal(contexts[0].provider.id, providerIds[0])
    })

    it('does not log a recovered provider ping failure', async () => {
      endorsedProviderIds.push(...providerIds)
      server.use(
        http.get(
          `${providers[0].products[0].offering.serviceURL}/pdp/ping`,
          () => new HttpResponse(null, { status: 400, statusText: 'Bad Request' })
        )
      )
      const originalWarn = console.warn
      const warnings: unknown[][] = []
      console.warn = (...args: unknown[]) => {
        warnings.push(args)
      }

      try {
        const contexts = await synapse.storage.createContexts({
          copies: 1,
          metadata: { environment: 'test' },
        })
        assert.equal(contexts[0].provider.id, providerIds[1])
      } finally {
        console.warn = originalWarn
      }

      assert.lengthOf(warnings, 0)
    })

    providerIds.forEach((endorsedProviderId, index) => {
      describe(`when endorsing providers[${index}]`, async () => {
        beforeEach(() => {
          endorsedProviderIds.push(BigInt(endorsedProviderId))
        })

        it('throws when endorsed provider is excluded', async () => {
          try {
            await synapse.storage.createContexts({
              copies: 1,
              excludeProviderIds: [BigInt(endorsedProviderId)],
            })
            assert.fail('Expected createContexts to throw')
          } catch (error: any) {
            assert.include(error.message, 'No endorsed provider available')
          }
        })

        it('throws when endorsed provider fails ping (no fallback to non-endorsed)', async () => {
          // mock ping to fail for endorsed provider
          const endorsedProvider = providers[index]
          server.use(
            http.get(`${endorsedProvider.products[0].offering.serviceURL}/pdp/ping`, () => HttpResponse.error())
          )

          try {
            await synapse.storage.createContexts({
              copies: 1,
            })
            assert.fail('Expected createContexts to throw when no endorsed provider available')
          } catch (error: any) {
            assert.include(error.message, 'No endorsed provider available')
            assert.include(error.message, 'failed health check')
            assert.include(error.message, 'Network request failed')
          }
        })

        for (const numCopies of [1, 2]) {
          it(`prefers to select the endorsed context when selecting ${numCopies} providers`, async () => {
            const counts: Record<string, number> = {}
            for (const providerId of providerIds) {
              counts[providerId.toString()] = 0
            }
            for (let i = 0; i < 5; i++) {
              const contexts = await synapse.storage.createContexts({
                copies: numCopies,
              })
              assert.equal(contexts.length, numCopies)
              assert.equal((contexts[0] as any)._dataSetId, undefined)
              counts[contexts[0].provider.id.toString()]++
              if (numCopies > 1) {
                assert.notEqual(contexts[0].provider.id, contexts[1].provider.id)
                assert.equal((contexts[1] as any)._dataSetId, undefined)
              }
            }
            for (const providerId of providerIds) {
              assert.equal(counts[providerId.toString()], providerId === endorsedProviderId ? 5 : 0)
            }
          })
        }
      })
    })

    it('can attempt to create numerous contexts, returning fewer', async () => {
      endorsedProviderIds.push(...providerIds)
      const contexts = await synapse.storage.createContexts({
        copies: 100,
      })
      assert.equal(contexts.length, 2)
      assert.notEqual(contexts[0].provider.id, contexts[1].provider.id)
    })

    describe('upload', () => {
      let contexts: StorageContext[]
      const FAKE_TX_HASH = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
      const DATA_SET_ID = 7
      beforeEach(async () => {
        server.use(
          Mocks.JSONRPC({
            ...Mocks.presets.basic,
            ...Mocks.landedTransactions({
              [FAKE_TX_HASH]: { created: true, dataSetId: BigInt(DATA_SET_ID), pieceIds: [0n] },
            }),
            serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
            endorsements: {
              getProviderIds: () => [endorsedProviderIds],
            },
            warmStorageView: {
              ...Mocks.presets.basic.warmStorageView,
              getDataSet: ([dataSetId]) => [
                dataSetId === BigInt(DATA_SET_ID)
                  ? {
                      cacheMissRailId: 0n,
                      cdnRailId: 0n,
                      clientDataSetId: 0n,
                      commissionBps: 100n,
                      dataSetId,
                      payee: Mocks.ADDRESSES.serviceProvider1,
                      payer: Mocks.ADDRESSES.client1,
                      pdpEndEpoch: 0n,
                      pdpRailId: 1n,
                      providerId: 1n,
                      pendingOneTimePayments: 0n,
                      lifecycleReserveBalance: 0n,
                      serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                    }
                  : {
                      cacheMissRailId: 0n,
                      cdnRailId: 0n,
                      clientDataSetId: 0n,
                      commissionBps: 0n,
                      dataSetId,
                      payee: Mocks.ADDRESSES.zero,
                      payer: Mocks.ADDRESSES.zero,
                      pdpEndEpoch: 0n,
                      pdpRailId: 0n,
                      providerId: 0n,
                      pendingOneTimePayments: 0n,
                      lifecycleReserveBalance: 0n,
                      serviceProvider: Mocks.ADDRESSES.zero,
                    },
              ],
            },
          })
        )
        contexts = await synapse.storage.createContexts({
          providerIds: [1n, 2n],
        })
      })

      it('succeeds for ArrayBuffer data when upload found', async () => {
        const data = new Uint8Array(1024)
        const pieceCid = await Piece.calculate(data)
        const mockUUID = '12345678-90ab-cdef-1234-567890abcdef'
        const found = true
        for (const provider of [Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]) {
          const pdpOptions = {
            baseUrl: provider.products[0].offering.serviceURL,
          }
          server.use(Mocks.pdp.postPieceUploadsHandler(mockUUID, pdpOptions))
          server.use(Mocks.pdp.uploadPieceStreamingHandler(mockUUID, pdpOptions))
          server.use(Mocks.pdp.finalizePieceUploadHandler(mockUUID, pieceCid.toString(), pdpOptions))
          server.use(Mocks.pdp.findPieceHandler(pieceCid.toString(), found, pdpOptions))
          server.use(Mocks.pdp.createAndAddPiecesHandler(FAKE_TX_HASH, pdpOptions))
        }
        const result = await synapse.storage.upload(data, { contexts })
        assert.equal(result.pieceCid.toString(), pieceCid.toString())
        assert.equal(result.size, 1024)
      })

      it('fails when primary store fails', async () => {
        const data = new Uint8Array(1024)
        const pdpOptions = {
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }
        // Primary SP rejects upload
        server.use(
          http.post(`${pdpOptions.baseUrl}/pdp/piece/uploads`, async () => {
            return HttpResponse.error()
          })
        )
        try {
          await synapse.storage.upload(data, { contexts })
          assert.fail('Expected upload to fail when primary store fails')
        } catch (error: any) {
          assert.include(error.message, 'Failed to store piece on service provider')
        }
      })
    })
  })
})

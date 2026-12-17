import type { AccountClient } from '@filoz/synapse-core'
import { calibration } from '@filoz/synapse-core/chains'
import { AddPiecesBatchTooLargeError, DownloadPieceError, FinalizeUploadError } from '@filoz/synapse-core/errors'
import * as Mocks from '@filoz/synapse-core/mocks'
import type { PieceCID } from '@filoz/synapse-core/piece'
import * as Piece from '@filoz/synapse-core/piece'
import { calculate, calculate as calculatePieceCID } from '@filoz/synapse-core/piece'
import { AbortError, NetworkError } from '@filoz/synapse-core/sp'
import { addPiecesFits, readAllBytes } from '@filoz/synapse-core/utils'
import { rejects } from 'assert'
import { assert } from 'chai'
import { setup } from 'iso-web/msw'
import { HttpResponse, http } from 'msw'
import { CID } from 'multiformats/cid'
import { bytesToHex, createWalletClient, type Hex, numberToHex, http as viemHttp } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { StorageContext } from '../storage/context.ts'
import { Synapse } from '../synapse.ts'
import { SIZE_CONSTANTS } from '../utils/constants.ts'
import { WarmStorageService } from '../warm-storage/index.ts'

// MSW server for JSONRPC mocking
const server = setup()

const pdpOptions = {
  baseUrl: 'https://pdp.example.com',
}

describe('StorageService', () => {
  let client: AccountClient
  // MSW lifecycle hooks
  before(async () => {
    await server.start()
  })

  after(() => {
    server.stop()
  })

  beforeEach(async () => {
    server.resetHandlers()
    client = createWalletClient({
      chain: calibration,
      transport: viemHttp(),
      account: privateKeyToAccount(Mocks.PRIVATE_KEYS.key1),
    })
  })

  describe('create() factory method', () => {
    it('should select a random provider when no providerId specified', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      // Should have selected one of the providers
      assert.isTrue(
        service.serviceProvider === Mocks.PROVIDERS.provider1.providerInfo.serviceProvider ||
          service.serviceProvider === Mocks.PROVIDERS.provider2.providerInfo.serviceProvider
      )
    })

    it('should use specific provider when providerId specified', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      // Create storage service with specific providerId
      const service = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
      })

      assert.equal(service.serviceProvider, Mocks.PROVIDERS.provider1.providerInfo.serviceProvider)
    })

    it('should select provider and find existing data set with providerId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
      })

      assert.equal(
        context.serviceProvider,
        Mocks.PROVIDERS.provider1.providerInfo.serviceProvider,
        'Should select the requested provider'
      )
    })

    it('should select provider by providerId and reuse existing data set', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
      })

      assert.equal(
        context.serviceProvider,
        Mocks.PROVIDERS.provider1.providerInfo.serviceProvider,
        'Should select the requested provider'
      )
    })

    it('should reuse existing data set with providerId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
      })
      // Should have reused existing data set (not created new one)
      assert.equal(context.serviceProvider, Mocks.PROVIDERS.provider1.providerInfo.serviceProvider)
      assert.equal(context.dataSetId, 1n, 'Should reuse the existing data set')
    })

    it('should throw when no approved providers available', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getApprovedProviders() {
              return [[]]
            },
          },
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      try {
        await StorageContext.create({ synapse, warmStorageService })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'No approved service providers available')
      }
    })

    it('should throw when specified provider not found', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      try {
        await StorageContext.create({ synapse, warmStorageService, providerId: 999n })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'Provider ID 999 not found in registry')
      }
    })

    it('should select existing data set when available', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
      })

      // Should use existing data set
      assert.equal(service.dataSetId, 1n)
    })

    it('should prefer data sets with existing pieces', async () => {
      const expectedDataSetBase = {
        cacheMissRailId: 0n,
        cdnRailId: 0n,
        clientDataSetId: 0n,
        commissionBps: 100n,
        dataSetId: 1n,
        payee: Mocks.ADDRESSES.serviceProvider1,
        payer: Mocks.ADDRESSES.client1,
        pdpEndEpoch: 0n,
        pdpRailId: 1n,
        providerId: 1n,
        pendingOneTimePayments: 0n,
        lifecycleReserveBalance: 0n,
        serviceProvider: Mocks.ADDRESSES.serviceProvider1,
      }
      const expectedDataSets = [
        {
          ...expectedDataSetBase,
          dataSetId: 1n,
          pdpRailId: 1n,
        },
        {
          ...expectedDataSetBase,
          dataSetId: 2n,
          pdpRailId: 2n,
        },
      ]
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getDataSetLeafCount: (args) => {
              const [dataSetId] = args
              return [dataSetId === 2n ? 1n : 0n]
            },
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getClientDataSets: () => [expectedDataSets],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              return [expectedDataSets.find((ds) => ds.dataSetId === dataSetId) ?? ({} as (typeof expectedDataSets)[0])]
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService, providerId: 1n })

      // Should select the data set with pieces
      assert.equal(service.dataSetId, 2n)
    })

    it('should prefer a compact data set over a legacy one with existing pieces', async () => {
      const expectedDataSetBase = {
        cacheMissRailId: 0n,
        cdnRailId: 0n,
        clientDataSetId: 0n,
        commissionBps: 100n,
        payee: Mocks.ADDRESSES.serviceProvider1,
        payer: Mocks.ADDRESSES.client1,
        pdpEndEpoch: 0n,
        providerId: 1n,
        pendingOneTimePayments: 0n,
        lifecycleReserveBalance: 0n,
        serviceProvider: Mocks.ADDRESSES.serviceProvider1,
      }
      // Legacy data set (last ID below calibration's compact cutover) has
      // pieces; compact data set (first ID at the cutover) is empty. Compact
      // must still win.
      const legacyId = calibration.legacyPieceStorageIdLimit - 1n
      const compactId = calibration.legacyPieceStorageIdLimit
      const expectedDataSets = [
        { ...expectedDataSetBase, dataSetId: legacyId, pdpRailId: 1n },
        { ...expectedDataSetBase, dataSetId: compactId, pdpRailId: 2n },
      ]
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getDataSetLeafCount: (args) => {
              const [dataSetId] = args
              return [dataSetId === legacyId ? 1n : 0n]
            },
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getClientDataSets: () => [expectedDataSets],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              return [expectedDataSets.find((ds) => ds.dataSetId === dataSetId) ?? ({} as (typeof expectedDataSets)[0])]
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService, providerId: 1n })

      // Should select the compact data set despite the legacy one having pieces
      assert.equal(service.dataSetId, compactId)
    })

    it('should select the oldest non-empty match across paginated data sets', async () => {
      // One provider with more active, metadata-matching data sets than fit in
      // one contract page (100), the oldest of which already has pieces.
      const DATA_SET_COUNT = 196
      const expectedDataSetBase = {
        cacheMissRailId: 0n,
        cdnRailId: 0n,
        clientDataSetId: 0n,
        commissionBps: 100n,
        payee: Mocks.ADDRESSES.serviceProvider1,
        payer: Mocks.ADDRESSES.client1,
        pdpEndEpoch: 0n,
        pendingOneTimePayments: 0n,
        lifecycleReserveBalance: 0n,
        providerId: 1n,
        serviceProvider: Mocks.ADDRESSES.serviceProvider1,
      }
      const expectedDataSets = Array.from({ length: DATA_SET_COUNT }, (_, i) => ({
        ...expectedDataSetBase,
        dataSetId: BigInt(i + 1),
        pdpRailId: BigInt(i + 1),
      }))

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getDataSetLeafCount: (args) => {
              const [dataSetId] = args
              return [dataSetId === 1n ? 1n : 0n]
            },
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            // Paginate (contract page size is 100) to avoid an infinite loop.
            getClientDataSets: (args) => {
              const offset = Number(args[1])
              const limit = Number(args[2])
              return [expectedDataSets.slice(offset, offset + limit)]
            },
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              return [expectedDataSets.find((ds) => ds.dataSetId === dataSetId) ?? ({} as (typeof expectedDataSets)[0])]
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService, providerId: 1n })

      assert.equal(service.dataSetId, 1n)
    })

    it('should prefer a newer non-empty match over the oldest empty match', async () => {
      // The oldest metadata match is empty and the only non-empty match is
      // newer, so selection must return the non-empty match rather than the
      // empty fallback.
      const DATA_SET_COUNT = 30
      const NON_EMPTY_ID = 25n
      const expectedDataSetBase = {
        cacheMissRailId: 0n,
        cdnRailId: 0n,
        clientDataSetId: 0n,
        commissionBps: 100n,
        payee: Mocks.ADDRESSES.serviceProvider1,
        payer: Mocks.ADDRESSES.client1,
        pdpEndEpoch: 0n,
        pendingOneTimePayments: 0n,
        lifecycleReserveBalance: 0n,
        providerId: 1n,
        serviceProvider: Mocks.ADDRESSES.serviceProvider1,
      }
      const expectedDataSets = Array.from({ length: DATA_SET_COUNT }, (_, i) => ({
        ...expectedDataSetBase,
        dataSetId: BigInt(i + 1),
        pdpRailId: BigInt(i + 1),
      }))

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getDataSetLeafCount: (args) => {
              const [dataSetId] = args
              return [dataSetId === NON_EMPTY_ID ? 1n : 0n]
            },
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getClientDataSets: (args) => {
              const offset = Number(args[1])
              const limit = Number(args[2])
              return [expectedDataSets.slice(offset, offset + limit)]
            },
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              return [expectedDataSets.find((ds) => ds.dataSetId === dataSetId) ?? ({} as (typeof expectedDataSets)[0])]
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService, providerId: 1n })

      // Oldest non-empty match wins over the oldest (empty) metadata match.
      assert.equal(service.dataSetId, NON_EMPTY_ID)
    })

    it('should prefer the oldest of several non-empty matches', async () => {
      // Two non-empty metadata matches: the oldest (id 1) and a newer one deep in
      // the list (id 25). The oldest must win.
      const DATA_SET_COUNT = 30
      const OLDEST_NON_EMPTY_ID = 1n
      const NEWER_NON_EMPTY_ID = 25n
      const expectedDataSetBase = {
        cacheMissRailId: 0n,
        cdnRailId: 0n,
        clientDataSetId: 0n,
        commissionBps: 100n,
        payee: Mocks.ADDRESSES.serviceProvider1,
        payer: Mocks.ADDRESSES.client1,
        pdpEndEpoch: 0n,
        pendingOneTimePayments: 0n,
        lifecycleReserveBalance: 0n,
        providerId: 1n,
        serviceProvider: Mocks.ADDRESSES.serviceProvider1,
      }
      const expectedDataSets = Array.from({ length: DATA_SET_COUNT }, (_, i) => ({
        ...expectedDataSetBase,
        dataSetId: BigInt(i + 1),
        pdpRailId: BigInt(i + 1),
      }))

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getDataSetLeafCount: (args) => {
              const [dataSetId] = args
              return [dataSetId === OLDEST_NON_EMPTY_ID || dataSetId === NEWER_NON_EMPTY_ID ? 1n : 0n]
            },
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getClientDataSets: (args) => {
              const offset = Number(args[1])
              const limit = Number(args[2])
              return [expectedDataSets.slice(offset, offset + limit)]
            },
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              return [expectedDataSets.find((ds) => ds.dataSetId === dataSetId) ?? ({} as (typeof expectedDataSets)[0])]
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService, providerId: 1n })

      // Oldest non-empty match wins.
      assert.equal(service.dataSetId, OLDEST_NON_EMPTY_ID)
    })

    it('should handle provider selection callbacks', async () => {
      let providerCallbackFired = false
      let dataSetCallbackFired = false
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider1.providerId,
        callbacks: {
          onProviderSelected: (provider) => {
            assert.equal(provider.serviceProvider, Mocks.PROVIDERS.provider1.providerInfo.serviceProvider)
            providerCallbackFired = true
          },
          onDataSetResolved: (info) => {
            assert.equal(info.dataSetId, 1n)
            dataSetCallbackFired = true
          },
        },
      })

      assert.isTrue(providerCallbackFired, 'onProviderSelected should have been called')
      assert.isTrue(dataSetCallbackFired, 'onDataSetResolved should have been called')
    })

    it('should select by explicit dataSetId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            clientDataSets: () => [[1n, 2n]],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: (args) => {
              const [dataSetId] = args
              if (dataSetId === 1n) {
                return [
                  {
                    cacheMissRailId: 0n,
                    cdnRailId: 0n,
                    clientDataSetId: 0n,
                    commissionBps: 100n,
                    dataSetId: 1n,
                    payee: Mocks.ADDRESSES.serviceProvider1,
                    payer: Mocks.ADDRESSES.client1,
                    pdpEndEpoch: 0n,
                    pdpRailId: 1n,
                    providerId: 1n,
                    pendingOneTimePayments: 0n,
                    lifecycleReserveBalance: 0n,
                    serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                  },
                ]
              } else {
                return [
                  {
                    cacheMissRailId: 0n,
                    cdnRailId: 0n,
                    clientDataSetId: 0n,
                    commissionBps: 100n,
                    dataSetId: 2n,
                    payee: Mocks.ADDRESSES.serviceProvider1,
                    payer: Mocks.ADDRESSES.client1,
                    pdpEndEpoch: 0n,
                    pdpRailId: 2n,
                    providerId: 1n,
                    pendingOneTimePayments: 0n,
                    lifecycleReserveBalance: 0n,
                    serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                  },
                ]
              }
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 2n })
      assert.equal(service.dataSetId, 2n)
      assert.equal(service.serviceProvider, Mocks.PROVIDERS.provider1.providerInfo.serviceProvider)
    })

    it('should select by providerId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({
        synapse,
        warmStorageService,
        providerId: Mocks.PROVIDERS.provider2.providerId,
      })

      assert.equal(service.serviceProvider, Mocks.PROVIDERS.provider2.providerInfo.serviceProvider)
    })

    it('should throw when dataSetId not found', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      try {
        await StorageContext.create({ synapse, warmStorageService, dataSetId: 999n })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'Data set 999 does not exist')
      }
    })

    it('should throw when dataSetId conflicts with providerId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getAllDataSetMetadata() {
              return [[], []]
            },
          },
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      try {
        await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n, providerId: 2n })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'belongs to provider ID 1')
        assert.include(error.message, 'but provider ID 2 was requested')
      }
    })

    it('should throw when providerId not approved', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      try {
        await StorageContext.create({
          synapse,
          warmStorageService,
          providerId: 999n,
        })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'not found in registry')
      }
    })

    it('should filter by CDN setting in smart selection', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            getClientDataSets: () => [
              [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 1n,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 1n,
                  providerId: 1n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 1n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 2n,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 2n,
                  providerId: 1n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
              ],
            ],
            getAllDataSetMetadata: (args: any) => {
              const [dataSetId] = args
              if (dataSetId === 2n) {
                return [
                  ['withCDN'], // keys
                  [''], // values
                ]
              }
              return [[], []] // empty metadata for other data sets
            },
          },
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      // Test with CDN = false
      const serviceNoCDN = await StorageContext.create({ synapse, warmStorageService, withCDN: false })
      assert.equal(serviceNoCDN.dataSetId, 1n, 'Should select non-CDN data set')

      // Test with CDN = true
      const serviceWithCDN = await StorageContext.create({ synapse, warmStorageService, withCDN: true })
      assert.equal(serviceWithCDN.dataSetId, 2n, 'Should select CDN data set')
    })

    it.skip('should handle data sets not managed by current WarmStorage', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      // Should create new data set since existing one is not managed
      const service = await StorageContext.create({ synapse, warmStorageService })

      // Should have selected a provider but no existing data set
      assert.exists(service.serviceProvider)
      assert.notEqual(service.serviceProvider, Mocks.PROVIDERS.provider1.providerInfo.serviceProvider)
    })

    it('should throw when data set belongs to non-approved provider', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            clientDataSets: () => [[1n]],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: () => {
              return [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 1n,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 1n,
                  providerId: 3n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
              ]
            },
          },
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      try {
        await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        // Provider 999 is not in the registry, so we'll get a "not found in registry" error
        assert.include(error.message, 'not found in registry')
      }
    })

    it('should handle data set not live', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            dataSetLive: () => [false],
            getDataSetListener: () => [Mocks.ADDRESSES.calibration.warmStorage],
          },
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            clientDataSets: () => [[1n]],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: () => {
              return [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 1n,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 1n,
                  providerId: 1n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
              ]
            },
          },
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      try {
        await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'Data set 1 does not exist or is not live')
      }
    })

    it('should handle conflict between dataSetId and providerId', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            clientDataSets: () => [[1n]],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: () => {
              return [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 1n,
                  payee: Mocks.ADDRESSES.serviceProvider1,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 1n,
                  providerId: 1n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
              ]
            },
          },
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      try {
        await StorageContext.create({
          synapse,
          warmStorageService,
          dataSetId: 1n,
          providerId: 999n,
        })
        assert.fail('Should have thrown error')
      } catch (error: any) {
        assert.include(error.message, 'belongs to provider')
        assert.include(error.message, 'but provider')
        assert.include(error.message, 'was requested')
      }
    })

    it.skip('should retry transaction fetch for up to 180 seconds', async () => {
      // This test validates that the transaction retry logic is implemented
      // The implementation retries getTransaction() for up to 180 seconds (TIMING_CONSTANTS.TRANSACTION_PROPAGATION_TIMEOUT_MS)
      // with a 2-second interval (TIMING_CONSTANTS.TRANSACTION_PROPAGATION_POLL_INTERVAL_MS)
      // before throwing an error if the transaction is not found
    })

    it.skip('should fail after 180 seconds if transaction never appears', async () => {
      // This test validates that the transaction retry logic times out after 180 seconds
      // If a transaction is not found after TIMING_CONSTANTS.TRANSACTION_PROPAGATION_TIMEOUT_MS (180 seconds),
      // the implementation throws an error indicating the transaction was not found
    })

    it('should match providers by ID even when payee differs from serviceProvider', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          warmStorageView: {
            ...Mocks.presets.basic.warmStorageView,
            clientDataSets: () => [[1n]],
            getAllDataSetMetadata: () => [[], []],
            getDataSet: () => {
              return [
                {
                  cacheMissRailId: 0n,
                  cdnRailId: 0n,
                  clientDataSetId: 0n,
                  commissionBps: 100n,
                  dataSetId: 1n,
                  payee: Mocks.ADDRESSES.serviceProvider2,
                  payer: Mocks.ADDRESSES.client1,
                  pdpEndEpoch: 0n,
                  pdpRailId: 1n,
                  providerId: 1n,
                  pendingOneTimePayments: 0n,
                  lifecycleReserveBalance: 0n,
                  serviceProvider: Mocks.ADDRESSES.serviceProvider1,
                },
              ]
            },
          },
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })

      const service = await StorageContext.create({ synapse, warmStorageService })

      // Should successfully match by provider ID despite different payee
      assert.equal(service.dataSetId, 1n)
      assert.equal(service.provider.id, 1n)
      assert.equal(service.provider.serviceProvider, Mocks.ADDRESSES.serviceProvider1)
    })
  })

  describe('download', () => {
    it('should download and verify a piece', async () => {
      const testData = new Uint8Array(127).fill(42) // 127 bytes to meet minimum
      const testPieceCID = (await calculate(testData)).toString()
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.head(`https://${client.account.address}.calibration.filbeam.io/:cid`, async () => {
          return HttpResponse.text('Not Found', {
            status: 404,
          })
        }),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, withCDN: true })

      const downloaded = await service.download({ pieceCid: testPieceCID })
      assert.deepEqual(downloaded, testData)
    })

    it('should handle download errors', async () => {
      const testData = new Uint8Array(127).fill(42) // 127 bytes to meet minimum
      const testPieceCID = (await calculate(testData)).toString()

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.error()
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      try {
        await service.download({ pieceCid: testPieceCID })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.instanceOf(error, NetworkError)
      }
    })

    it('should accept empty download options', async () => {
      const testData = new Uint8Array(127).fill(42) // 127 bytes to meet minimum
      const testPieceCID = (await calculate(testData)).toString()

      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      // Test with and without empty options object
      const downloaded1 = await service.download({ pieceCid: testPieceCID })
      assert.deepEqual(downloaded1, testData)

      const downloaded2 = await service.download({ pieceCid: testPieceCID })
      assert.deepEqual(downloaded2, testData)
    })
  })

  describe('downloadStream', () => {
    const testData = new Uint8Array(127).fill(42) // 127 bytes to meet minimum

    async function createContext(body: Uint8Array, onHead?: () => void) {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.head('https://pdp.example.com/public/:pieceCid', async () => {
          onHead?.()
          return new HttpResponse(null, { status: 200 })
        }),
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          return HttpResponse.arrayBuffer(body.buffer)
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      return await StorageContext.create({ synapse, warmStorageService })
    }

    it('should stream and verify a piece from this provider', async () => {
      const pieceCid = (await calculate(testData)).toString()
      const service = await createContext(testData)

      const stream = await service.downloadStream({ pieceCid })
      assert.deepEqual(await readAllBytes(stream), testData)
    })

    it('should pass validate: false through to the download', async () => {
      const pieceCid = (await calculate(testData)).toString()
      const wrongData = new Uint8Array(127).fill(7)
      const service = await createContext(wrongData)

      await rejects(readAllBytes(await service.downloadStream({ pieceCid })), DownloadPieceError)
      const stream = await service.downloadStream({ pieceCid, validate: false })
      assert.deepEqual(await readAllBytes(stream), wrongData)
    })

    it('should reject without starting discovery when the signal is already aborted', async () => {
      const pieceCid = (await calculate(testData)).toString()
      let headRequests = 0
      const service = await createContext(testData, () => {
        headRequests++
      })

      await rejects(service.downloadStream({ pieceCid, signal: AbortSignal.abort() }), AbortError)
      assert.equal(headRequests, 0)
    })

    it('should pass the signal through to the download request', async () => {
      const pieceCid = (await calculate(testData)).toString()
      const controller = new AbortController()
      const service = await createContext(testData)
      server.use(
        http.get('https://pdp.example.com/public/:pieceCid', async () => {
          controller.abort()
          await new Promise((resolve) => setTimeout(resolve, 100))
          return HttpResponse.arrayBuffer(testData.buffer)
        })
      )

      await rejects(service.downloadStream({ pieceCid, signal: controller.signal }), AbortError)
    })

    it('should forward validate and signal when routed through StorageManager with a context', async () => {
      const pieceCid = (await calculate(testData)).toString()
      const wrongData = new Uint8Array(127).fill(7)
      const service = await createContext(wrongData)
      const synapse = new Synapse({ client, source: null })

      const stream = await synapse.storage.downloadStream({ pieceCid, context: service, validate: false })
      assert.deepEqual(await readAllBytes(stream), wrongData)
      await rejects(
        synapse.storage.downloadStream({ pieceCid, context: service, signal: AbortSignal.abort() }),
        AbortError
      )
    })
  })

  describe('addPieces message size', () => {
    const maxMetadata = {
      aaa: 'x'.repeat(96),
      bbb: 'y'.repeat(96),
      ccc: 'z'.repeat(96),
    }

    function oversizedPieces(pieceCid: Piece.PieceCID) {
      const next = { pieceCid, pieceMetadata: maxMetadata }
      const pieces = [next]
      while (
        addPiecesFits({
          kind: 'addPieces',
          pieces: [...pieces, { pieceCid, metadata: maxMetadata }],
        })
      ) {
        pieces.push(next)
      }
      pieces.push(next)
      return pieces
    }

    async function makeContext() {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }), Mocks.PING())
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      return StorageContext.create({ synapse, warmStorageService })
    }

    it('presignForCommit rejects batches that exceed the message budget', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      try {
        await service.presignForCommit(oversizedPieces(pieceCid))
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, AddPiecesBatchTooLargeError)
      }
    })

    it('commit rejects batches that exceed the message budget', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      try {
        await service.commit({ pieces: oversizedPieces(pieceCid) })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, AddPiecesBatchTooLargeError)
      }
    })

    it('pull rejects batches that exceed the message budget', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const next = { pieceCid }
      const limiterPieces = [next]
      while (addPiecesFits({ kind: 'addPieces', pieces: [...limiterPieces, next] })) {
        limiterPieces.push(next)
      }
      limiterPieces.push(next)
      try {
        await service.pull({ pieces: limiterPieces.map((p) => p.pieceCid), from: 'https://pdp.example.com' })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, AddPiecesBatchTooLargeError)
      }
    })
  })

  describe('pull results', () => {
    const pdpUrl = 'https://pdp.example.com'

    async function makeContext() {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }), Mocks.PING())
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      return StorageContext.create({ synapse, warmStorageService })
    }

    it('pull maps out-of-order SP results back to input indices', async () => {
      const service = await makeContext()
      const pieceA = await calculate(new Uint8Array(127).fill(1))
      const pieceB = await calculate(new Uint8Array(127).fill(2))
      server.use(
        Mocks.pdp.pullPiecesHandler(
          {
            status: 'failed',
            pieces: [
              { pieceCid: pieceB.toString(), status: 'failed' },
              { pieceCid: pieceA.toString(), status: 'complete' },
            ],
          },
          { baseUrl: pdpUrl }
        )
      )

      const progress: Array<[string, string]> = []
      const result = await service.pull({
        pieces: [pieceA, pieceB],
        from: pdpUrl,
        onProgress: (pieceCid, status) => progress.push([pieceCid.toString(), status]),
      })

      assert.equal(result.status, 'failed')
      assert.deepEqual(result.pieces, [
        { pieceCid: pieceA, status: 'complete', index: 0 },
        { pieceCid: pieceB, status: 'failed', index: 1 },
      ])
      assert.notProperty(result, 'dropped')
      assert.deepEqual(progress, [
        [pieceA.toString(), 'complete'],
        [pieceB.toString(), 'failed'],
      ])
    })

    it('pull with dedupe sends each PieceCID once and returns a result per input', async () => {
      const service = await makeContext()
      const pieceA = await calculate(new Uint8Array(127).fill(1))
      const pieceB = await calculate(new Uint8Array(127).fill(2))
      let captured: Mocks.pdp.PullRequestCapture | undefined
      server.use(
        Mocks.pdp.pullPiecesWithCaptureHandler(
          Mocks.pdp.createPullResponse('complete', [{ pieceCid: pieceA.toString() }, { pieceCid: pieceB.toString() }]),
          (req) => {
            captured = req
          },
          { baseUrl: pdpUrl }
        )
      )

      const result = await service.pull({ pieces: [pieceA, pieceB, pieceA], from: pdpUrl, dedupe: true })

      assert.deepEqual(
        captured?.pieces.map((piece) => piece.pieceCid),
        [pieceA.toString(), pieceB.toString()]
      )
      assert.equal(result.status, 'complete')
      assert.deepEqual(result.pieces, [
        { pieceCid: pieceA, status: 'complete', index: 0 },
        { pieceCid: pieceB, status: 'complete', index: 1 },
        { pieceCid: pieceA, status: 'complete', index: 2 },
      ])
      assert.deepEqual(result.dropped, [{ index: 2, duplicateOf: 0, pieceCid: pieceA }])
    })

    it('pull with pullAuthorization sends its header with the pull request only', async () => {
      const service = await makeContext()
      const pieceA = await calculate(new Uint8Array(127).fill(1))
      const headers: (string | null)[] = []
      server.use(
        // Records the header, then falls through to the capture handler
        http.post(`${pdpUrl}/pdp/piece/pull`, ({ request }) => {
          headers.push(request.headers.get('authorization'))
        }),
        Mocks.pdp.pullPiecesWithCaptureHandler(
          Mocks.pdp.createPullResponse('complete', [{ pieceCid: pieceA.toString() }]),
          () => undefined,
          { baseUrl: pdpUrl }
        )
      )
      let calls = 0
      const pullAuthorization = async () => `FOC-Grant g${++calls}`

      await service.pull({ pieces: [pieceA], from: 'https://source.example.com', pullAuthorization })
      await service.pull({ pieces: [pieceA], from: 'https://source.example.com' })

      assert.deepEqual(headers, ['FOC-Grant g1', null])
    })
  })

  describe('prepareCommit', () => {
    const pdpUrl = 'https://pdp.example.com'
    const mockTxHash = '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'

    async function makeContext(dataSetId?: bigint) {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }), Mocks.PING())
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const warmStorageService = new WarmStorageService({ client })
      return StorageContext.create({ synapse, warmStorageService, dataSetId })
    }

    it('returns a JSON-safe createDataSetAndAddPieces commit for a context without a data set', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))

      const commit = await service.prepareCommit([{ pieceCid, pieceMetadata: { name: 'a' } }])

      assert.equal(commit.kind, 'createDataSetAndAddPieces')
      assert.equal(commit.kind === 'createDataSetAndAddPieces' && commit.payee, service.provider.payee)
      assert.deepEqual(commit.pieces, [{ pieceCid: pieceCid.toString(), metadata: { name: 'a' } }])
      assert.deepEqual(JSON.parse(JSON.stringify(commit)), commit)
      assert.equal(await service.presignForCommit([{ pieceCid }]).then((hex) => hex.startsWith('0x')), true)
    })

    it('returns an addPieces commit for a context with a data set', async () => {
      const service = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))

      const commit = await service.prepareCommit([{ pieceCid }])

      assert.equal(commit.kind, 'addPieces')
      assert.equal(commit.kind === 'addPieces' && commit.dataSetId, '1')
    })

    it('pull sends the commit pieces and signature', async () => {
      const service = await makeContext()
      const pieceA = await calculate(new Uint8Array(127).fill(1))
      const pieceB = await calculate(new Uint8Array(127).fill(2))
      let captured: Mocks.pdp.PullRequestCapture | undefined
      server.use(
        Mocks.pdp.pullPiecesWithCaptureHandler(
          Mocks.pdp.createPullResponse('complete', [{ pieceCid: pieceA.toString() }, { pieceCid: pieceB.toString() }]),
          (req) => {
            captured = req
          },
          { baseUrl: pdpUrl }
        )
      )

      const commit = await service.prepareCommit([{ pieceCid: pieceA }, { pieceCid: pieceB }])
      const result = await service.pull({ from: pdpUrl, commit: JSON.parse(JSON.stringify(commit)) })

      assert.equal(result.status, 'complete')
      assert.equal(captured?.extraData, commit.extraData)
      assert.deepEqual(
        captured?.pieces.map((piece) => piece.pieceCid),
        [pieceA.toString(), pieceB.toString()]
      )
      assert.deepEqual(
        result.pieces.map((piece) => piece.pieceCid.toString()),
        [pieceA.toString(), pieceB.toString()]
      )
    })

    it('pull rejects a commit prepared for another data set', async () => {
      const fresh = await makeContext()
      const existing = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await fresh.prepareCommit([{ pieceCid }])

      await rejects(
        existing.pull({ from: pdpUrl, commit }),
        /Commit creates a new data set, but this context uses data set 1/
      )
    })

    it('commit rejects a create commit on a context with a data set', async () => {
      const fresh = await makeContext()
      const existing = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await fresh.prepareCommit([{ pieceCid }])

      await rejects(existing.commit({ commit }), /Commit creates a new data set, but this context uses data set 1/)
    })

    it('commit rejects an addPieces commit for another data set id', async () => {
      const existing = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await existing.prepareCommit([{ pieceCid }])
      assert.equal(commit.kind, 'addPieces')

      await rejects(
        existing.commit({ commit: { ...commit, dataSetId: '2' } as typeof commit }),
        /Commit adds pieces to data set 2, but this context uses data set 1/
      )
    })

    it('commit rejects an addPieces commit on a context without a data set', async () => {
      const fresh = await makeContext()
      const existing = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await existing.prepareCommit([{ pieceCid }])

      await rejects(
        fresh.commit({ commit }),
        /Commit adds pieces to data set 1, but this context creates a new data set/
      )
    })

    it('commit rejects a create commit prepared with another withCDN', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }), Mocks.PING())
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const warmStorageService = new WarmStorageService({ client })
      const plain = await StorageContext.create({ synapse, warmStorageService })
      const withCDN = await StorageContext.create({ synapse, warmStorageService, withCDN: true })
      assert.equal(plain.dataSetId, undefined)
      assert.equal(withCDN.dataSetId, undefined)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await plain.prepareCommit([{ pieceCid }])

      await rejects(withCDN.commit({ commit }), /Commit withCDN is false, but this context expects true/)
    })

    it('commit rejects a create commit prepared with other data set metadata', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const commit = await service.prepareCommit([{ pieceCid }])
      assert.equal(commit.kind, 'createDataSetAndAddPieces')

      await rejects(
        service.commit({ commit: { ...commit, metadata: { project: 'other' } } as typeof commit }),
        /Commit data set metadata \{"project":"other"\} does not match this context's \{\}/
      )
    })

    it('commit fails without submitting when an addPieces commit already landed', async () => {
      const service = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      server.use(
        http.post(`${pdpUrl}/pdp/data-sets/:id/pieces`, () =>
          HttpResponse.text('estimateGas failed: nonce already used', { status: 400 })
        )
      )
      const commit = await service.prepareCommit([{ pieceCid }])

      let submitted = false
      await rejects(
        service.commit({
          commit,
          onSubmitted: () => {
            submitted = true
          },
        }),
        (error: any) => {
          assert.include(error.message, 'Failed to commit pieces on-chain')
          assert.include(String(error.cause?.message), 'nonce already used')
          return true
        }
      )
      assert.isFalse(submitted)
      assert.equal(service.dataSetId, 1n)
    })

    it('commit fails without submitting when a create commit already landed', async () => {
      const service = await makeContext()
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      server.use(
        http.post(`${pdpUrl}/pdp/data-sets/create-and-add`, () =>
          HttpResponse.text('estimateGas failed: client data set id already used', { status: 400 })
        )
      )
      const commit = await service.prepareCommit([{ pieceCid }])

      let submitted = false
      await rejects(
        service.commit({
          commit,
          onSubmitted: () => {
            submitted = true
          },
        }),
        /Failed to commit pieces on-chain/
      )
      assert.isFalse(submitted)
      assert.equal(service.dataSetId, undefined)
    })

    it('commit with pieces validates the data set before signing', async () => {
      const service = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      let signs = 0
      const account = client.account as { signTypedData: (...args: any[]) => Promise<Hex> }
      const signTypedData = account.signTypedData.bind(account)
      account.signTypedData = async (...args) => {
        signs++
        return signTypedData(...args)
      }
      ;(service as any)._warmStorageService.validateDataSet = async () => {
        throw new Error('Data set 1 is not live')
      }

      await rejects(service.commit({ pieces: [{ pieceCid }] }), /Failed to commit pieces on-chain/)
      assert.equal(signs, 0)
      // The spy sees signing, so the zero above means commit() never reached it.
      await service.prepareCommit([{ pieceCid }])
      assert.equal(signs, 1)
    })

    it('commit submits a commit loaded from JSON', async () => {
      const service = await makeContext(1n)
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      let body: { extraData: Hex; pieces: { pieceCid: string }[] } | undefined
      server.use(
        http.post(`${pdpUrl}/pdp/data-sets/:id/pieces`, async ({ request, params }) => {
          body = (await request.json()) as typeof body
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/${params.id}/pieces/added/${mockTxHash}` },
          })
        })
      )

      const commit = JSON.parse(JSON.stringify(await service.prepareCommit([{ pieceCid }])))
      // Stop once submitted: this test checks the request, not the confirmation wait.
      const controller = new AbortController()
      let submittedHash: Hex | undefined
      try {
        await service.commit({
          commit,
          signal: controller.signal,
          onSubmitted: (txHash) => {
            submittedHash = txHash
            controller.abort()
          },
        })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.instanceOf(error.cause, AbortError)
      }
      assert.equal(submittedHash, mockTxHash)
      assert.equal(body?.extraData, commit.extraData)
      assert.deepEqual(
        body?.pieces.map((piece) => piece.pieceCid),
        [pieceCid.toString()]
      )
    })
  })

  describe('upload', () => {
    it('should handle errors in batch processing gracefully', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.post<Record<string, never>, { pieceCid: string }>('https://pdp.example.com/pdp/piece', async () => {
          return HttpResponse.error()
        }),
        http.post<Record<string, never>, { pieceCid: string }>(
          'https://pdp.example.com/pdp/piece/uploads',
          async () => {
            return HttpResponse.error()
          }
        )
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      // Create 3 uploads
      const uploads = [
        service.upload(new Uint8Array(127).fill(1)),
        service.upload(new Uint8Array(128).fill(2)),
        service.upload(new Uint8Array(129).fill(3)),
      ]

      // All uploads in the batch should fail with the same error
      const results = await Promise.allSettled(uploads)

      // First two should fail together (same batch)
      assert.equal(results[0].status, 'rejected')
      assert.equal(results[1].status, 'rejected')

      if (results[0].status === 'rejected' && results[1].status === 'rejected') {
        assert.include(results[0].reason.message, 'Failed to store piece on service provider')
        assert.include(results[1].reason.message, 'Failed to store piece on service provider')
      }

      // Third upload should also fail since the mock always errors
      if (results[2].status === 'rejected') {
        assert.include(results[2].reason.message, 'Failed to store piece on service provider')
      }
    })

    // can t fake this in the browser, so skipping
    it.skip('should enforce 1 GiB size limit', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING()
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      // Create minimal data but mock length to simulate oversized data
      // This tests validation without allocating 63.5+ GiB
      const smallData = new Uint8Array(127)
      const testSize = SIZE_CONSTANTS.MAX_UPLOAD_SIZE + 1
      Object.defineProperty(smallData, 'size', { value: testSize })

      try {
        await service.upload(smallData)
        assert.fail('Should have thrown size limit error')
      } catch (error: any) {
        console.log('🚀 ~ error:', error)

        assert.include(error.message, 'exceeds maximum allowed size')
        assert.include(error.message, String(testSize))
        assert.include(error.message, String(SIZE_CONSTANTS.MAX_UPLOAD_SIZE))
      }
    })

    it.skip('should fail if new server verification fails', async () => {
      const testData = new Uint8Array(127).fill(42) // 127 bytes to meet minimum
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.post<Record<string, never>, { pieceCid: string }>('https://pdp.example.com/pdp/piece', async () => {
          return HttpResponse.error()
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      try {
        await service.upload(testData)
        assert.fail('Should have thrown error for verification failure')
      } catch (error: any) {
        // The error is wrapped by createError
        assert.include(error.message, 'StorageContext addPieces failed:')
        assert.include(error.message, 'Failed to verify piece addition')
        assert.include(error.message, 'The transaction was confirmed on-chain but the server failed to acknowledge it')
      }
    })

    it.skip('should handle piece parking timeout', async () => {
      const testData = new Uint8Array(127).fill(42)
      const testPieceCID = 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace'
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      const mockUuid = '12345678-90ab-cdef-1234-567890abcdef'
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        http.post('https://pdp.example.com/pdp/piece', async () => {
          return HttpResponse.text('Created', {
            status: 201,
            headers: {
              Location: `/pdp/piece/upload/${mockUuid}`,
            },
          })
        }),
        Mocks.pdp.uploadPieceHandler(mockUuid, pdpOptions),
        http.get('https://pdp.example.com/pdp/piece', async () => {
          return HttpResponse.json({ pieceCid: testPieceCID })
        }),
        Mocks.pdp.createAndAddPiecesHandler(mockTxHash, pdpOptions)
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      try {
        await service.upload(testData)
        assert.fail('Should have thrown timeout error')
      } catch (error: any) {
        assert.include(error.message, 'Timeout waiting for piece to be parked')
      }
    })

    it('should handle upload piece failure', async () => {
      const testData = new Uint8Array(127).fill(42)
      const testPieceCID = (await Piece.calculate(testData)).toString()
      const mockUuid = '12345678-90ab-cdef-1234-567890abcdef'
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        Mocks.pdp.postPieceHandler(testPieceCID, mockUuid, pdpOptions),
        http.put('https://pdp.example.com/pdp/piece/upload/:uuid', async () => {
          return HttpResponse.error()
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      try {
        await service.upload(testData)
        assert.fail('Should have thrown upload error')
      } catch (error: any) {
        assert.include(error.message, 'Failed to store piece on service provider')
      }
    })

    it('should handle add pieces failure', async () => {
      const testData = new Uint8Array(127).fill(42)
      const testPieceCID = (await Piece.calculate(testData)).toString()
      const mockUuid = '12345678-90ab-cdef-1234-567890abcdef'
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        }),
        Mocks.PING(),
        Mocks.pdp.postPieceUploadsHandler(mockUuid, pdpOptions),
        Mocks.pdp.uploadPieceStreamingHandler(mockUuid, pdpOptions),
        Mocks.pdp.finalizePieceUploadHandler(mockUuid, undefined, pdpOptions),
        Mocks.pdp.findPieceHandler(testPieceCID, true, pdpOptions),
        http.post('https://pdp.example.com/pdp/data-sets/:id/pieces', () => {
          return HttpResponse.error()
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      try {
        await service.upload(testData)
        assert.fail('Should have thrown add pieces error')
      } catch (error: any) {
        assert.include(error.message, 'Failed to commit pieces on-chain')
      }
    })

    it('should abort the commit confirmation wait when the signal fires (batching disabled)', async () => {
      const testData = new Uint8Array(127).fill(42)
      const testPieceCID = (await Piece.calculate(testData)).toString()
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      const mockUuid = '12345678-90ab-cdef-1234-567890abcdef'
      const controller = new AbortController()
      let receiptPolls = 0
      // The transaction is still pending. Abort once the confirmation wait has polled,
      // rather than on a timer that slow runners can beat.
      const pendingPoll = () => {
        receiptPolls++
        setTimeout(() => controller.abort(), 0)
        return null
      }
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_getTransactionByHash: pendingPoll,
          eth_getTransactionReceipt: pendingPoll,
        }),
        Mocks.PING(),
        Mocks.pdp.postPieceUploadsHandler(mockUuid, pdpOptions),
        Mocks.pdp.uploadPieceStreamingHandler(mockUuid, pdpOptions),
        Mocks.pdp.finalizePieceUploadHandler(mockUuid, undefined, pdpOptions),
        Mocks.pdp.findPieceHandler(testPieceCID, true, pdpOptions),
        http.post('https://pdp.example.com/pdp/data-sets/:id/pieces', ({ params }) => {
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/${params.id}/pieces/added/${mockTxHash}` },
          })
        })
      )
      // Batching shares one commit across uploads, so exercise the direct commit path.
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const start = Date.now()
      try {
        await service.upload(testData, { signal: controller.signal })
        assert.fail('Should have thrown abort error')
      } catch (error: any) {
        assert.include(error.message, 'Failed to commit pieces on-chain')
        assert.instanceOf(error.cause, AbortError)
      }
      assert.isAbove(receiptPolls, 0)
      assert.isBelow(Date.now() - start, 5000)
    })
  })

  describe('store', () => {
    const mockUuid = '12345678-90ab-cdef-1234-567890abcdef'

    async function createService() {
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const warmStorageService = new WarmStorageService({ client })
      return await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
    }

    it('says the piece could not be confirmed when the provider fails the parking lookup', async () => {
      server.use(
        Mocks.JSONRPC({ ...Mocks.presets.basic }),
        Mocks.PING(),
        Mocks.pdp.postPieceUploadsHandler(mockUuid, pdpOptions),
        Mocks.pdp.uploadPieceStreamingHandler(mockUuid, pdpOptions),
        Mocks.pdp.finalizePieceUploadHandler(mockUuid, undefined, pdpOptions),
        http.get('https://pdp.example.com/pdp/piece', () => HttpResponse.text('bad request', { status: 400 }))
      )
      const service = await createService()

      try {
        await service.store(new Uint8Array(127).fill(42))
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'Failed to confirm piece storage')
      }
    })

    it('says the piece could not be stored when the upload fails', async () => {
      server.use(
        Mocks.JSONRPC({ ...Mocks.presets.basic }),
        Mocks.PING(),
        http.post('https://pdp.example.com/pdp/piece/uploads', () => HttpResponse.text('boom', { status: 400 }))
      )
      const service = await createService()

      try {
        await service.store(new Uint8Array(127).fill(42))
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'Failed to store piece on service provider')
      }
    })

    const restrictedRpc = (read = 'restricted') =>
      Mocks.JSONRPC({
        ...Mocks.presets.basic,
        warmStorageView: { ...Mocks.presets.basic.warmStorageView, getAllDataSetMetadata: () => [['read'], [read]] },
      })

    it('stores with read restricted in a restricted data set and gives /download URLs', async () => {
      const restrictedOptions = { ...pdpOptions, read: 'restricted' } as const
      server.use(
        restrictedRpc(' Restricted'),
        Mocks.PING(),
        Mocks.pdp.postPieceUploadsHandler(mockUuid, restrictedOptions),
        Mocks.pdp.uploadPieceStreamingHandler(mockUuid, restrictedOptions),
        Mocks.pdp.finalizePieceUploadHandler(mockUuid, undefined, restrictedOptions),
        Mocks.pdp.findAnyPieceHandler(true, pdpOptions)
      )
      const service = await createService()

      const { pieceCid } = await service.store(new Uint8Array(127).fill(42))

      assert.equal(service.read, 'restricted')
      assert.equal(service.getPieceUrl(pieceCid), `https://pdp.example.com/download/${pieceCid}`)
    })

    it("surfaces the provider's refusal of a restricted piece without an envelope", async () => {
      server.use(
        restrictedRpc(),
        Mocks.PING(),
        Mocks.pdp.postPieceUploadsHandler(mockUuid, pdpOptions),
        Mocks.pdp.uploadPieceStreamingHandler(mockUuid, pdpOptions),
        http.post(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, () =>
          HttpResponse.text('Piece is missing a valid encryption envelope', { status: 400 })
        )
      )
      const service = await createService()

      try {
        await service.store(new Uint8Array(127).fill(42))
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.isTrue(FinalizeUploadError.is(error.cause))
        assert.include(error.cause.message, 'missing a valid encryption envelope')
      }
    })

    it('refuses a data set with an unknown read mode before uploading', async () => {
      server.use(restrictedRpc('private'), Mocks.PING())
      await rejects(createService(), /must be "public" or "restricted"/)
    })

    const makeContext = (withCDN: boolean, dataSetMetadata: Record<string, string>) =>
      new StorageContext({
        synapse: new Synapse({ client, source: null, pieceBatching: false }),
        warmStorageService: new WarmStorageService({ client }),
        provider: { serviceProvider: Mocks.ADDRESSES.serviceProvider1, pdp: { serviceURL: 'https://x' } } as any,
        dataSetId: undefined,
        options: { withCDN },
        dataSetMetadata,
      })

    it('refuses withCDN for a restricted data set, as an option or a metadata key', () => {
      for (const [withCDN, metadata] of [
        [true, { read: 'restricted' }],
        [false, { read: 'restricted', withCDN: '' }],
      ] as const) {
        assert.throws(() => makeContext(withCDN, metadata), /withCDN is not supported for restricted data sets/)
      }
    })

    it('allows a withCDN metadata key on a public data set', () => {
      assert.doesNotThrow(() => makeContext(false, { withCDN: '' }))
    })
  })

  describe('restricted uploads', () => {
    const context = (id: bigint, read: 'public' | 'restricted') => {
      const stored: bigint[] = []
      return {
        stored,
        context: {
          read,
          provider: { id, pdp: { serviceURL: `https://sp${id}.example.com` } },
          store: async () => {
            stored.push(id)
            throw new Error('should not store')
          },
        } as unknown as StorageContext,
      }
    }

    for (const pieceBatching of [false, true]) {
      it(`refuses more than one copy without pullAuthorization before storing (pieceBatching: ${pieceBatching})`, async () => {
        server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
        const synapse = new Synapse({ client, source: null, ...(pieceBatching ? {} : { pieceBatching: false }) })
        const a = context(1n, 'restricted')
        const b = context(2n, 'restricted')

        await rejects(
          synapse.storage.upload(new Uint8Array(127).fill(1), { contexts: [a.context, b.context] }),
          /more than one copy need `pullAuthorization`/
        )
        assert.deepEqual(a.stored, [])
      })
    }

    it('refuses copies with different read modes before storing', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const a = context(1n, 'restricted')
      const b = context(2n, 'public')

      await rejects(
        synapse.storage.upload(new Uint8Array(127).fill(1), {
          contexts: [a.context, b.context],
          pullAuthorization: async () => 'FOC-Grant g',
        }),
        /same `read` mode/
      )
      assert.deepEqual(a.stored, [])
    })
  })

  describe('abort handling', () => {
    it('commit rejects an already-aborted signal before any chain read or request', async () => {
      let ethCalls = 0
      let addPiecesRequests = 0
      server.use(
        Mocks.JSONRPC({ ...Mocks.presets.basic }),
        Mocks.PING(),
        http.post('https://pdp.example.com/pdp/data-sets/:id/pieces', () => {
          addPiecesRequests++
          return HttpResponse.error()
        })
      )
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
      server.use(
        Mocks.JSONRPC(
          { ...Mocks.presets.basic },
          {
            delay: async (request) => {
              if (request.method === 'eth_call') ethCalls++
            },
          }
        )
      )

      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      try {
        await service.commit({ pieces: [{ pieceCid }], signal: AbortSignal.abort() })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.include(error.message, 'Failed to commit pieces on-chain')
        assert.instanceOf(error.cause, AbortError)
      }
      assert.equal(ethCalls, 0)
      assert.equal(addPiecesRequests, 0)
    })

    // Stub contexts that count signing and replacement selection after an abort.
    function abortingSecondaries(controller: AbortController) {
      const counts = { presigns: 0, pulls: 0, replacements: 0 }
      const makeSecondary = (id: bigint) =>
        ({
          provider: { id },
          prepareCommit: async () => {
            counts.presigns++
            return { kind: 'createDataSetAndAddPieces', extraData: '0x' }
          },
          pull: async () => {
            counts.pulls++
            controller.abort()
            throw new Error('StorageContext pull failed', { cause: new AbortError(controller.signal) })
          },
        }) as unknown as StorageContext
      const primary = {
        provider: { id: 1n },
        getPieceUrl: () => 'https://pdp.example.com/public',
      } as unknown as StorageContext
      return { counts, makeSecondary, primary }
    }

    it('upload hands the same prepared commit to the secondary pull and commit', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const prepared = { kind: 'createDataSetAndAddPieces', extraData: '0x1234' }
      const calls: { prepareCommit: unknown[]; pull: any[]; commit: any[] } = {
        prepareCommit: [],
        pull: [],
        commit: [],
      }
      const committed = { txHash: '0xabc', pieceIds: [1n], dataSetId: 9n, isNewDataSet: true }
      const provider = (id: bigint) => ({ id, pdp: { serviceURL: `https://sp${id}.example.com` } })
      const primary = {
        provider: provider(1n),
        store: async () => ({ pieceCid, size: 127 }),
        commit: async () => committed,
        getPieceUrl: () => 'https://sp1.example.com/public',
      } as unknown as StorageContext
      const secondary = {
        provider: provider(2n),
        prepareCommit: async (pieces: unknown) => {
          calls.prepareCommit.push(pieces)
          return prepared
        },
        pull: async (options: any) => {
          calls.pull.push(options)
          return { status: 'complete', pieces: [{ pieceCid, status: 'complete', index: 0 }] }
        },
        commit: async (options: any) => {
          calls.commit.push(options)
          return committed
        },
        getPieceUrl: () => 'https://sp2.example.com/public',
      } as unknown as StorageContext
      const storage = synapse.storage as any
      storage._resolveUploadContexts = async () => ({ contexts: [primary, secondary], explicitProviders: true })

      const result = await synapse.storage.upload(new Uint8Array(127).fill(1), { pieceMetadata: { name: 'a' } })

      assert.equal(result.copies.length, 2)
      assert.deepEqual(calls.prepareCommit, [[{ pieceCid, pieceMetadata: { name: 'a' } }]])
      assert.equal(calls.pull.length, 1)
      assert.strictEqual(calls.pull[0].commit, prepared)
      assert.notProperty(calls.pull[0], 'pieces')
      assert.equal(calls.commit.length, 1)
      assert.strictEqual(calls.commit[0].commit, prepared)
      assert.notProperty(calls.commit[0], 'pieces')
    })

    it('upload keeps the commit error as the failed attempt cause', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const reason = new Error('InsufficientLockupFunds')
      const context = (id: bigint, commit: () => Promise<unknown>) =>
        ({
          provider: { id, pdp: { serviceURL: `https://sp${id}.example.com` } },
          store: async () => ({ pieceCid, size: 127 }),
          prepareCommit: async () => ({ kind: 'createDataSetAndAddPieces', extraData: '0x' }),
          pull: async () => ({ status: 'complete', pieces: [{ pieceCid, status: 'complete', index: 0 }] }),
          commit,
          getPieceUrl: () => `https://sp${id}.example.com/public`,
        }) as unknown as StorageContext
      const fails = async () => {
        throw reason
      }
      const succeeds = async () => ({ txHash: '0xabc', pieceIds: [1n], dataSetId: 9n, isNewDataSet: true })
      const storage = synapse.storage as any

      for (const contexts of [
        [context(1n, fails), context(2n, succeeds)],
        [context(1n, succeeds), context(2n, fails)],
      ]) {
        storage._resolveUploadContexts = async () => ({ contexts, explicitProviders: true })
        const result = await synapse.storage.upload(new Uint8Array(127).fill(1))

        assert.equal(result.failedAttempts.length, 1)
        assert.strictEqual(result.failedAttempts[0].cause, reason)
      }
    })

    it('batched upload keeps the commit error as the failed attempt cause', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null })
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const reason = new Error('InsufficientLockupFunds')
      const context = (id: bigint) =>
        ({
          provider: { id, pdp: { serviceURL: `https://sp${id}.example.com` } },
          getPieceUrl: () => `https://sp${id}.example.com/public`,
        }) as unknown as StorageContext
      const storage = synapse.storage as any

      for (const failingId of [1n, 2n]) {
        const committed = (target: StorageContext) =>
          target.provider.id === failingId
            ? Promise.reject(reason)
            : Promise.resolve({ txHash: '0xabc', pieceId: 1n, dataSetId: 9n, isNewDataSet: true, pieceCid })
        const batching = {
          upload: (target: StorageContext, options: any) => ({
            committed: options.onParked({ pieceCid, size: 127 }).then(() => committed(target)),
          }),
          pull: (target: StorageContext) => {
            const result = committed(target)
            result.catch(() => undefined)
            return { parked: Promise.resolve(), committed: result }
          },
        }
        storage._resolveUploadContexts = async () => ({ contexts: [context(1n), context(2n)], explicitProviders: true })
        const result = await storage._uploadBatched(new Uint8Array(127), {}, batching, { release: () => undefined })

        assert.equal(result.failedAttempts.length, 1)
        assert.strictEqual(result.failedAttempts[0].cause, reason)
      }
    })

    it("upload passes this call's pullAuthorization to the secondary pull, and only to that call", async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const pulls: any[] = []
      const committed = { txHash: '0xabc', pieceIds: [1n], dataSetId: 9n, isNewDataSet: true }
      const primary = {
        provider: { id: 1n, pdp: { serviceURL: 'https://sp1.example.com' } },
        store: async () => ({ pieceCid, size: 127 }),
        commit: async () => committed,
        getPieceUrl: (cid: PieceCID) => `https://sp1.example.com/public/${cid}`,
      } as unknown as StorageContext
      const secondary = {
        provider: { id: 2n, pdp: { serviceURL: 'https://sp2.example.com' } },
        prepareCommit: async () => ({ kind: 'createDataSetAndAddPieces', extraData: '0x1234' }),
        pull: async (options: any) => {
          pulls.push(options)
          return { status: 'complete', pieces: [{ pieceCid, status: 'complete', index: 0 }] }
        },
        commit: async () => committed,
        getPieceUrl: () => 'https://sp2.example.com/public',
      } as unknown as StorageContext
      const storage = synapse.storage as any
      storage._resolveUploadContexts = async () => ({ contexts: [primary, secondary], explicitProviders: true })
      const pullAuthorization = async () => 'FOC-Grant g'

      await synapse.storage.upload(new Uint8Array(127).fill(1), { pullAuthorization })
      await synapse.storage.upload(new Uint8Array(127).fill(1))

      assert.equal(pulls[0].from(pieceCid), `https://sp1.example.com/public/${pieceCid}`)
      assert.strictEqual(pulls[0].pullAuthorization, pullAuthorization)
      assert.isUndefined(pulls[1].pullAuthorization)
    })

    it('batched secondaries pull from the primary with pullAuthorization', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null })
      const pieceCid = await calculate(new Uint8Array(127).fill(1))
      const inputs: any[] = []
      const batching = {
        pull: (_context: unknown, input: any) => {
          inputs.push(input)
          return { parked: Promise.resolve(), committed: Promise.resolve() }
        },
      }
      const primary = {
        provider: { id: 1n, pdp: { serviceURL: 'https://sp1.example.com' } },
        getPieceUrl: (cid: PieceCID) => `https://sp1.example.com/public/${cid}`,
      } as unknown as StorageContext
      const secondary = { provider: { id: 2n } } as unknown as StorageContext
      const storage = synapse.storage as any
      const options = { batching, explicitProviders: true, usedProviderIds: new Set([1n, 2n]), failedAttempts: [] }

      const pullAuthorization = async () => 'FOC-Grant g'
      await storage._parkBatchedSecondary(primary, secondary, pieceCid, { ...options, pullAuthorization })
      await storage._parkBatchedSecondary(primary, secondary, pieceCid, options)

      assert.equal(inputs[0].sourceUrl, `https://sp1.example.com/public/${pieceCid}`)
      assert.strictEqual(inputs[0].authorization, pullAuthorization)
      assert.isUndefined(inputs[1].authorization)
    })

    it('stops the secondary retry loop when the signal aborts', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null, pieceBatching: false })
      const controller = new AbortController()
      const { counts, makeSecondary, primary } = abortingSecondaries(controller)
      const storage = synapse.storage as any
      let nextId = 3n
      storage.createContexts = async () => {
        counts.replacements++
        return [makeSecondary(nextId++)]
      }
      const pieceCid = await calculate(new Uint8Array(127).fill(1))

      try {
        await storage._pullToSecondariesWithRetry(primary, [makeSecondary(2n)], [pieceCid], {
          explicitProviders: false,
          signal: controller.signal,
          pieceInputs: [{ pieceCid }],
        })
        assert.fail('Should have thrown')
      } catch (error: any) {
        assert.instanceOf(error.cause, AbortError)
      }
      assert.deepEqual(counts, { presigns: 1, pulls: 1, replacements: 0 })
    })

    it('stops the batched secondary retry loop when the signal aborts', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }))
      const synapse = new Synapse({ client, source: null })
      const controller = new AbortController()
      const { counts, makeSecondary, primary } = abortingSecondaries(controller)
      const storage = synapse.storage as any
      let nextId = 3n
      storage.createContexts = async () => {
        counts.replacements++
        return [makeSecondary(nextId++)]
      }
      const batching = {
        pull: () => {
          counts.pulls++
          controller.abort()
          const error = new AbortError(controller.signal)
          return { parked: Promise.reject(error), committed: Promise.reject(error) }
        },
      }
      const pieceCid = await calculate(new Uint8Array(127).fill(1))

      try {
        await storage._parkBatchedSecondary(primary, makeSecondary(2n), pieceCid, {
          batching,
          explicitProviders: false,
          usedProviderIds: new Set([1n, 2n]),
          failedAttempts: [],
          signal: controller.signal,
        })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, AbortError)
      }
      assert.deepEqual(counts, { presigns: 0, pulls: 1, replacements: 0 })
    })
  })

  describe('Provider Ping Validation', () => {
    describe('selectRandomProvider with ping validation', () => {
      it('should select first provider that responds to ping', async () => {
        server.use(
          Mocks.JSONRPC({
            ...Mocks.presets.basic,
            serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
          }),
          http.get(`${Mocks.PROVIDERS.provider1.products[0].offering.serviceURL}/pdp/ping`, async () => {
            return HttpResponse.error()
          }),
          Mocks.PING({
            baseUrl: Mocks.PROVIDERS.provider2.products[0].offering.serviceURL,
          })
        )
        const synapse = new Synapse({ client, source: null })
        const warmStorageService = new WarmStorageService({ client })
        const service = await StorageContext.create({ synapse, warmStorageService })
        // Should have selected the second provider (first one failed ping)
        assert.equal(service.serviceProvider, Mocks.PROVIDERS.provider2.providerInfo.serviceProvider)
      })

      // Test removed: selectRandomProvider no longer supports exclusion functionality

      it('should throw error when all providers fail ping', async () => {
        server.use(
          Mocks.JSONRPC({
            ...Mocks.presets.basic,
            serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1, Mocks.PROVIDERS.provider2]),
          }),
          http.get(`${Mocks.PROVIDERS.provider1.products[0].offering.serviceURL}/pdp/ping`, async () => {
            return HttpResponse.error()
          }),
          http.get(`${Mocks.PROVIDERS.provider2.products[0].offering.serviceURL}/pdp/ping`, async () => {
            return HttpResponse.error()
          })
        )
        const synapse = new Synapse({ client, source: null })
        const warmStorageService = new WarmStorageService({ client })

        try {
          await StorageContext.create({ synapse, warmStorageService })
          assert.fail('Should have thrown error')
        } catch (error: any) {
          assert.include(error.message, 'StorageContext resolveProviderAndDataSet failed')
          assert.include(error.message, 'No approved service providers available')
        }
      })
    })
  })

  describe('getProviderInfo', () => {
    it('should return provider info through WarmStorageService', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService })

      const providerInfo = await service.getProviderInfo()

      assert.deepEqual(providerInfo, {
        id: 1n,
        serviceProvider: '0x0000000000000000000000000000000000000001',
        payee: '0x1000000000000000000000000000000000000001',
        name: 'Provider 1',
        description: 'Test provider 1',
        isActive: true,
        pdp: {
          serviceURL: 'https://provider1.example.com',
          minPieceSizeInBytes: 1024n,
          maxPieceSizeInBytes: 34359738368n,
          ipniPiece: false,
          ipniIpfs: false,
          ipniPeerId: undefined,
          storagePricePerTibPerDay: 1000000n,
          minProvingPeriodInEpochs: 30n,
          location: 'us-east',
          paymentTokenAddress: '0xb3042734b608a1b16e9e86b374a3f3e389b4cdf0',
          extraCapabilities: {},
        },
      })
    })
  })

  describe('getPieces', () => {
    it('should successfully fetch data set pieces', async () => {
      const mockDataSetData = {
        id: 1,
        pieces: [
          {
            pieceId: 101,
            pieceCid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
            subPieceCid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
            subPieceOffset: 0,
          },
          {
            pieceId: 102,
            pieceCid: 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace',
            subPieceCid: 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace',
            subPieceOffset: 0,
          },
        ],
        nextChallengeEpoch: 1500,
      }
      // Mock getActivePiecesByCursor to return the expected pieces.
      const piecesData = mockDataSetData.pieces.map((piece) => {
        const cid = CID.parse(piece.pieceCid)
        return { data: bytesToHex(cid.bytes) }
      })
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: () => [piecesData, [101n, 102n], false],
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const result = await Array.fromAsync(service.getPieces())

      assert.isArray(result)
      assert.equal(result.length, 2)
      assert.equal(result[0].pieceCid.toString(), mockDataSetData.pieces[0].pieceCid)
      assert.equal(result[1].pieceCid.toString(), mockDataSetData.pieces[1].pieceCid)
    })

    it('should handle empty data set pieces', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: () => [[], [], false],
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const result = await Array.fromAsync(service.getPieces())

      assert.isArray(result)
      assert.equal(result.length, 0)
    })

    it('should handle invalid CID in response', async () => {
      const invalidCidBytes = bytesToHex(new TextEncoder().encode('invalid-cid-format'))
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: () => [[{ data: invalidCidBytes }], [101n], false],
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      // The new implementation should throw an error when trying to decode invalid CID data
      try {
        await Array.fromAsync(service.getPieces())
        assert.fail('Expected an error to be thrown for invalid CID data')
      } catch (error: any) {
        // The error occurs during CID.decode(), not during PieceCID validation
        assert.include(error.message, 'Invalid CID version')
      }
    })

    it('should handle PDP server errors', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          serviceRegistry: Mocks.mockServiceProviderRegistry([Mocks.PROVIDERS.provider1]),
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: () => {
              throw new Error('Data set not found: 999')
            },
          },
        }),
        Mocks.PING({
          baseUrl: Mocks.PROVIDERS.provider1.products[0].offering.serviceURL,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
      // Mock getActivePiecesByCursor to throw an error.

      try {
        await Array.fromAsync(service.getPieces())
        assert.fail('Should have thrown error for contract call error')
      } catch (error: any) {
        assert.include(error.message, 'Data set not found: 999')
      }
    })
  })

  describe('pieceStatus()', () => {
    const mockPieceCID = 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace'
    it('should return exists=false when piece not in data set', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            findPieceIdsByCid: () => [[]],
          },
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({
        pieceCid: 'bafkzcibduukaynfuioybwrsevewtttso22ucohqntpc5h7crizsaw5h7gxd74eav',
      })

      assert.isNull(status)
    })

    it('should return piece status with proof timing when piece exists', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(4000n),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      assert.equal(status.retrievalUrl, `https://pdp.example.com/public/${mockPieceCID}`)
      assert.isNotNull(status.dataSetLastProven)
      assert.isNotNull(status.dataSetNextProofDue)
      assert.isFalse(status.inChallengeWindow)
      assert.isFalse(status.isProofOverdue)
    })

    it('should detect when in challenge window', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(5030n),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })
      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      // During challenge window
      assert.isTrue(status.inChallengeWindow)
      assert.isFalse(status.isProofOverdue)
    })

    it('should detect when proof is overdue', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(5080n),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      assert.isTrue(status.isProofOverdue)
    })

    it('should handle data set with nextChallengeEpoch=0', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(5100n),
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getNextChallengeEpoch: () => [0n],
          },
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      assert.isNull(status.dataSetLastProven) // No challenge means no proof data
      assert.isNull(status.dataSetNextProofDue)
      assert.isFalse(status.inChallengeWindow)
    })

    it('should handle trailing slash in retrieval URL', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(5100n),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      // Should not have double slash
      assert.equal(status.retrievalUrl, `https://pdp.example.com/public/${mockPieceCID}`)
      // Check that the URL doesn't contain double slashes after the protocol
      const urlWithoutProtocol = (status.retrievalUrl ?? '').substring(8) // Remove 'https://'
      assert.notInclude(urlWithoutProtocol, '//')
    })

    it('should handle invalid PieceCID', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      try {
        await service.pieceStatus({ pieceCid: 'invalid-pieceCid' })
        assert.fail('Should have thrown error for invalid PieceCID')
      } catch (error: any) {
        assert.include(error.message, 'Invalid PieceCID provided')
      }
    })

    it('should calculate hours until challenge window', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          eth_blockNumber: numberToHex(4880n),
        })
      )
      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const service = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const status = await service.pieceStatus({ pieceCid: mockPieceCID })

      assert.isNotNull(status)
      assert.isFalse(status.inChallengeWindow) // Not yet in challenge window
      assert.isTrue((status.hoursUntilChallengeWindow ?? 0) > 0)
    })
  })

  describe('getScheduledRemovals', () => {
    it('should return scheduled removals for the data set', async () => {
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getScheduledRemovals: () => [[1n, 2n, 5n]],
          },
        })
      )

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const scheduledRemovals = await context.getScheduledRemovals()

      assert.deepEqual(scheduledRemovals, [1n, 2n, 5n])
    })

    it('should return an empty array when no data set is configured', async () => {
      server.use(Mocks.JSONRPC({ ...Mocks.presets.basic }), Mocks.PING())

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      ;(context as any)._dataSetId = undefined

      const scheduledRemovals = await context.getScheduledRemovals()

      assert.deepEqual(scheduledRemovals, [])
    })
  })

  describe('deletePieces', () => {
    it('schedules a large batch of unique piece IDs in one request', async () => {
      const pieceIds = Array.from({ length: 5000 }, (_, i) => BigInt(i + 2))
      const txHash = `0x${'12'.repeat(32)}` as Hex

      server.use(
        Mocks.JSONRPC({ ...Mocks.presets.basic }),
        Mocks.PING(),
        http.delete('https://pdp.example.com/pdp/data-sets/1/pieces/2', async ({ request }) => {
          const body = (await request.json()) as { extraData: Hex; pieceIds: number[] }
          assert.deepEqual(body.pieceIds, pieceIds.map(Number))
          assert.isDefined(body.extraData)
          return HttpResponse.json({ txHash })
        })
      )

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const hash = await context.deletePieces({ pieces: [...pieceIds, 2n] })

      assert.equal(hash, txHash)
    })
  })

  describe('getPieces', () => {
    it('should get all active pieces with pagination', async () => {
      // Use actual valid PieceCIDs from test data
      const piece1Cid = await calculatePieceCID(new Uint8Array(128).fill(1))
      const piece2Cid = await calculatePieceCID(new Uint8Array(256).fill(2))
      const piece3Cid = await calculatePieceCID(new Uint8Array(512).fill(3))

      // Mock cursor-paginated active pieces.
      server.use(
        Mocks.PING(),
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: (args) => {
              const cursor = Number(args[1])

              // First page: return 2 pieces with hasMore=true
              if (cursor === 0) {
                return [[{ data: bytesToHex(piece1Cid.bytes) }, { data: bytesToHex(piece2Cid.bytes) }], [1n, 2n], true]
              }
              // Second page: return 1 piece with hasMore=false
              if (cursor === 3) {
                return [[{ data: bytesToHex(piece3Cid.bytes) }], [3n], false]
              }
              return [[], [], false]
            },
          },
        })
      )

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      // Test getPieces - should collect all pages
      const allPieces = []
      for await (const piece of context.getPieces({ batchSize: 2n })) {
        allPieces.push(piece)
      }

      assert.equal(allPieces.length, 3, 'Should return all 3 pieces across pages')
      assert.equal(allPieces[0].pieceId, 1n)
      assert.equal(allPieces[0].pieceCid.toString(), piece1Cid.toString())

      assert.equal(allPieces[1].pieceId, 2n)
      assert.equal(allPieces[1].pieceCid.toString(), piece2Cid.toString())

      assert.equal(allPieces[2].pieceId, 3n)
      assert.equal(allPieces[2].pieceCid.toString(), piece3Cid.toString())
    })

    it('should handle empty results', async () => {
      // Mock getActivePiecesByCursor to return no pieces.
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: () => [[], [], false],
          },
        })
      )

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      const allPieces = []
      for await (const piece of context.getPieces()) {
        allPieces.push(piece)
      }
      assert.equal(allPieces.length, 0, 'Should return empty array for data set with no pieces')
    })

    it('should work with getPieces generator', async () => {
      // Use actual valid PieceCIDs from test data
      const piece1Cid = await calculatePieceCID(new Uint8Array(128).fill(1))
      const piece2Cid = await calculatePieceCID(new Uint8Array(256).fill(2))

      // Mock cursor-paginated active pieces.
      server.use(
        Mocks.JSONRPC({
          ...Mocks.presets.basic,
          pdpVerifier: {
            ...Mocks.presets.basic.pdpVerifier,
            getActivePiecesByCursor: (args) => {
              const cursor = Number(args[1])

              // First page
              if (cursor === 0) {
                return [[{ data: bytesToHex(piece1Cid.bytes) }], [1n], true]
              }
              // Second page
              if (cursor === 2) {
                return [[{ data: bytesToHex(piece2Cid.bytes) }], [2n], false]
              }
              return [[], [], false]
            },
          },
        })
      )

      const synapse = new Synapse({ client, source: null })
      const warmStorageService = new WarmStorageService({ client })
      const context = await StorageContext.create({ synapse, warmStorageService, dataSetId: 1n })

      // Test the async generator
      const pieces = []
      for await (const piece of context.getPieces({ batchSize: 1n })) {
        pieces.push(piece)
      }

      assert.equal(pieces.length, 2, 'Should yield 2 pieces')
      assert.equal(pieces[0].pieceId, 1n)
      assert.equal(pieces[0].pieceCid.toString(), piece1Cid.toString())
      assert.equal(pieces[1].pieceId, 2n)
      assert.equal(pieces[1].pieceCid.toString(), piece2Cid.toString())
    })
  })
})

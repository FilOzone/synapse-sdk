import { assert } from 'chai'
import { HttpError } from 'iso-web/http'
import { setup } from 'iso-web/msw'
import { delay, HttpResponse, http } from 'msw'
import { createWalletClient, decodeAbiParameters, http as viemHttp } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as Chains from '../src/chains.ts'
import {
  AddPiecesError,
  CreateDataSetError,
  DeletePieceError,
  FinalizeUploadError,
  FindPieceError,
  GetDataSetError,
  InvalidUploadSizeError,
  LocationHeaderError,
  PostPieceError,
  UploadPieceError,
} from '../src/errors/pdp.ts'
import { ProviderError } from '../src/errors/provider.ts'
import { AtLeastOnePieceRequiredError } from '../src/errors/warm-storage.ts'
import { ADDRESSES, PRIVATE_KEYS } from '../src/mocks/index.ts'
import {
  createAndAddPiecesHandler,
  finalizePieceUploadHandler,
  findPieceHandler,
  postPieceHandler,
  postPieceUploadsHandler,
  uploadPieceHandler,
  uploadPieceStreamingHandler,
} from '../src/mocks/pdp.ts'
import * as Piece from '../src/piece/index.ts'
import {
  AbortError,
  addPieces,
  addPiecesApiRequest,
  createDataSet,
  createDataSetAndAddPieces,
  createDataSetAndAddPiecesApiRequest,
  createDataSetApiRequest,
  deletePiece,
  deletePieces,
  findPiece,
  getDataSet,
  NetworkError,
  ping,
  schedulePieceDeletions,
  TimeoutError,
  terminateService,
  terminateServiceApiRequest,
  uploadPiece,
  waitForTerminateService,
} from '../src/sp/index.ts'
import { uploadPieceStreaming } from '../src/sp/upload-streaming.ts'
import * as TypedData from '../src/typed-data/index.ts'
import { SIZE_CONSTANTS } from '../src/utils/constants.ts'

const account = privateKeyToAccount(PRIVATE_KEYS.key1)
const client = createWalletClient({
  account,
  chain: Chains.calibration,
  transport: viemHttp(),
})

describe('SP', () => {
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

  describe('ping', () => {
    it('retries transient failures', async () => {
      let attempts = 0
      server.use(
        http.get('http://pdp.local/pdp/ping', () => {
          attempts++
          if (attempts < 3) {
            return new HttpResponse(null, { status: 503, statusText: 'Service Unavailable' })
          }
          return new HttpResponse(null, { status: 200 })
        })
      )

      await ping('http://pdp.local', { timeout: 5000 })

      assert.equal(attempts, 3)
    })

    it('keeps the serviceURL path when it has no trailing slash', async () => {
      let hit = false
      server.use(
        http.get('http://pdp.local/curio/pdp/ping', () => {
          hit = true
          return new HttpResponse(null, { status: 200 })
        })
      )

      await ping('http://pdp.local/curio', { timeout: 5000 })

      assert.isTrue(hit)
    })

    it('honors a custom total timeout', async () => {
      server.use(
        http.get('http://pdp.local/pdp/ping', async () => {
          await delay(100)
          return new HttpResponse(null, { status: 200 })
        })
      )

      try {
        await ping('http://pdp.local', { timeout: 10 })
        assert.fail('Expected ping to time out')
      } catch (error) {
        assert.instanceOf(error, TimeoutError)
        assert.equal((error as Error).message, 'Request timed out after 10ms')
      }
    })

    it('surfaces the underlying request error', async () => {
      server.use(
        http.get('http://pdp.local/pdp/ping', () => new HttpResponse(null, { status: 400, statusText: 'Bad Request' }))
      )

      try {
        await ping('http://pdp.local')
        assert.fail('Expected ping to fail')
      } catch (error) {
        assert.equal((error as Error).name, 'HttpError')
        assert.equal((error as Error).message, '400 - Bad Request')
      }
    })
  })

  describe('createDataSet', () => {
    it('should handle dataset creation', async () => {
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'

      server.use(
        http.post<never, createDataSetApiRequest.RequestBody>('http://pdp.local/pdp/data-sets', async ({ request }) => {
          const body = await request.json()
          assert.strictEqual(body.extraData, extraData)
          assert.strictEqual(body.recordKeeper, ADDRESSES.calibration.warmStorage)

          const decoded = decodeAbiParameters(TypedData.signCreateDataSetAbiParameters, body.extraData)
          assert.strictEqual(decoded[0], client.account.address)
          assert.strictEqual(decoded[1], 0n)
          assert.deepStrictEqual(decoded[2], [])
          assert.deepStrictEqual(decoded[3], [])
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/created/${mockTxHash}` },
          })
        })
      )
      const extraData = await TypedData.signCreateDataSet(client, {
        clientDataSetId: 0n,
        payee: ADDRESSES.client1,
      })
      const result = await createDataSetApiRequest({
        serviceURL: 'http://pdp.local',
        recordKeeper: ADDRESSES.calibration.warmStorage,
        extraData,
      })
      assert.strictEqual(result.txHash, mockTxHash)
      assert.strictEqual(result.extraData, extraData)
    })

    it('should handle dataset creation with metadata', async () => {
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'

      server.use(
        http.post<never, createDataSetApiRequest.RequestBody>('http://pdp.local/pdp/data-sets', async ({ request }) => {
          const body = await request.json()
          assert.strictEqual(body.extraData, extraData)
          assert.strictEqual(body.recordKeeper, ADDRESSES.calibration.warmStorage)

          const decoded = decodeAbiParameters(TypedData.signCreateDataSetAbiParameters, body.extraData)
          assert.strictEqual(decoded[0], client.account.address)
          assert.strictEqual(decoded[1], 0n)
          assert.deepStrictEqual(decoded[2], ['name'])
          assert.deepStrictEqual(decoded[3], ['test'])
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/created/${mockTxHash}` },
          })
        })
      )
      const extraData = await TypedData.signCreateDataSet(client, {
        clientDataSetId: 0n,
        payee: ADDRESSES.client1,
        metadata: [{ key: 'name', value: 'test' }],
      })
      const result = await createDataSetApiRequest({
        serviceURL: 'http://pdp.local',
        recordKeeper: ADDRESSES.calibration.warmStorage,
        extraData,
      })
      assert.strictEqual(result.txHash, mockTxHash)
      assert.strictEqual(result.extraData, extraData)
    })

    it('should fail with bad location header', async () => {
      server.use(
        http.post<never, createDataSetApiRequest.RequestBody>('http://pdp.local/pdp/data-sets', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/created/invalid-hash` },
          })
        })
      )
      const extraData = await TypedData.signCreateDataSet(client, {
        clientDataSetId: 0n,
        payee: ADDRESSES.client1,
      })
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData,
        })
        assert.fail('Should have thrown error for bad location header')
      } catch (e) {
        const error = e as createDataSetApiRequest.ErrorType
        assert.instanceOf(error, LocationHeaderError)
        assert.equal(error.message, 'Location header format is invalid: /pdp/data-sets/created/invalid-hash')
      }
    })

    it('should fail with no location header', async () => {
      server.use(
        http.post<never, createDataSetApiRequest.RequestBody>('http://pdp.local/pdp/data-sets', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: {},
          })
        })
      )
      const extraData = await TypedData.signCreateDataSet(client, {
        clientDataSetId: 0n,
        payee: ADDRESSES.client1,
      })
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData,
        })
        assert.fail('Should have thrown error for no Location header')
      } catch (e) {
        const error = e as createDataSetApiRequest.ErrorType
        assert.instanceOf(error, LocationHeaderError)
        assert.equal(error.message, 'Location header format is invalid: <none>')
      }
    })

    it('should fail with CreateDataSetError - string error', async () => {
      server.use(
        http.post('http://pdp.local/pdp/data-sets', () => {
          return HttpResponse.text(
            `Failed to send transaction: failed to estimate gas: message execution failed (exit=[33], revert reason=[message failed with backtrace:
00: f0169791 (method 3844450837) -- contract reverted at 75 (33)
01: f0169791 (method 6) -- contract reverted at 4535 (33)
02: f0169800 (method 3844450837) -- contract reverted at 75 (33)
03: f0169800 (method 6) -- contract reverted at 10988 (33)
04: f0169792 (method 3844450837) -- contract reverted at 1775 (33)
 (RetCode=33)], vm error=[Error(invariant failure: insufficient funds to cover lockup after function execution)])
`,
            {
              status: 500,
            }
          )
        })
      )
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: await TypedData.signCreateDataSet(client, {
            clientDataSetId: 0n,
            payee: ADDRESSES.client1,
          }),
          retryCount: 1,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for CreateDataSetError error')
      } catch (e) {
        const error = e as createDataSetApiRequest.ErrorType
        assert.instanceOf(error, CreateDataSetError)
        assert.equal(error.shortMessage, 'Failed to create data set.')
        assert.equal(
          error.message,
          `Failed to create data set.

Details: 
invariant failure: insufficient funds to cover lockup after function execution`
        )
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should keep the 5xx status on CreateDataSetError', async () => {
      server.use(http.post('http://pdp.local/pdp/data-sets', () => new HttpResponse(null, { status: 503 })))
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: await TypedData.signCreateDataSet(client, {
            clientDataSetId: 0n,
            payee: ADDRESSES.client1,
          }),
          retryCount: 0,
        })
        assert.fail('Should have thrown CreateDataSetError')
      } catch (error) {
        assert.instanceOf(error, CreateDataSetError)
        assert.equal(error.status, 503)
        assert.include(error.details, 'HTTP 503')
        assert.isFalse(error.notFound)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should fail with CreateDataSetError - typed error', async () => {
      server.use(
        http.post('http://pdp.local/pdp/data-sets', () => {
          return HttpResponse.text(
            `Failed to send transaction: failed to estimate gas: message execution failed (exit=[33], revert reason=[message failed with backtrace:
00: f0169791 (method 3844450837) -- contract reverted at 75 (33)
01: f0169791 (method 6) -- contract reverted at 4535 (33)
02: f0169800 (method 3844450837) -- contract reverted at 75 (33)
03: f0169800 (method 6) -- contract reverted at 18957 (33)
 (RetCode=33)], vm error=[0x42d750dc0000000000000000000000007e4abd63a7c8314cc28d388303472353d884f292000000000000000000000000b0ff6622d99a325151642386f65ab33a08c30213])
`,
            {
              status: 500,
            }
          )
        })
      )
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: await TypedData.signCreateDataSet(client, {
            clientDataSetId: 0n,
            payee: ADDRESSES.client1,
          }),
          retryCount: 1,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for CreateDataSetError error')
      } catch (error) {
        assert.instanceOf(error, CreateDataSetError)
        assert.equal(error.shortMessage, 'Failed to create data set.')
        assert.equal(
          error.message,
          `Failed to create data set.

Details: Warm Storage
InvalidSignature(address expected, address actual)
                (0x7e4ABd63A7C8314Cc28D388303472353D884f292, 0xb0fF6622D99A325151642386F65AB33a08c30213)`
        )
      }
    })

    it('should fail with CreateDataSetError - reversed typed error', async () => {
      server.use(
        http.post('http://pdp.local/pdp/data-sets', () => {
          return HttpResponse.text(
            `Failed to send transaction: failed to estimate gas: message execution failed (exit=[33], vm error=[message failed with backtrace:
00: f0169791 (method 3844450837) -- contract reverted at 75 (33)
01: f0169791 (method 6) -- contract reverted at 4535 (33)
02: f0169800 (method 3844450837) -- contract reverted at 75 (33)
03: f0169800 (method 6) -- contract reverted at 18957 (33)
(RetCode=33)], revert reason=[0x42d750dc0000000000000000000000007e4abd63a7c8314cc28d388303472353d884f292000000000000000000000000b0ff6622d99a325151642386f65ab33a08c30213])
`,
            {
              status: 500,
            }
          )
        })
      )
      try {
        await createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: await TypedData.signCreateDataSet(client, {
            clientDataSetId: 0n,
            payee: ADDRESSES.client1,
          }),
          retryCount: 1,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for CreateDataSetError error')
      } catch (error) {
        assert.instanceOf(error, CreateDataSetError)
        assert.equal(error.shortMessage, 'Failed to create data set.')
        assert.equal(
          error.message,
          `Failed to create data set.

Details: Warm Storage
InvalidSignature(address expected, address actual)
                (0x7e4ABd63A7C8314Cc28D388303472353D884f292, 0xb0fF6622D99A325151642386F65AB33a08c30213)`
        )
      }
    })
  })

  describe('createDataSetAndAddPieces', () => {
    it('should handle successful data set creation', async () => {
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      const pieceCid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
      server.use(
        createAndAddPiecesHandler(mockTxHash, {
          baseUrl: 'http://pdp.local',
        })
      )

      const extraData = await TypedData.signCreateDataSetAndAddPieces(client, {
        clientDataSetId: 0n,
        payee: ADDRESSES.client1,
        pieces: [{ pieceCid: Piece.from(pieceCid) }],
      })
      const result = await createDataSetAndAddPiecesApiRequest({
        serviceURL: 'http://pdp.local',
        recordKeeper: ADDRESSES.calibration.warmStorage,
        pieces: [Piece.from(pieceCid)],
        extraData,
      })
      assert.strictEqual(result.txHash, mockTxHash)
      assert.strictEqual(result.extraData, extraData)
    })
  })

  describe('addPieces', () => {
    const validPieceCid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'

    it('should handle successful piece addition', async () => {
      const mockTxHash = '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
      const pieceCid = Piece.from(validPieceCid)

      server.use(
        http.post<{ id: string }, addPiecesApiRequest.RequestBody>(
          'http://pdp.local/pdp/data-sets/:id/pieces',
          async ({ request, params }) => {
            const body = await request.json()
            assert.isDefined(body.pieces)
            assert.isDefined(body.extraData)
            const decoded = decodeAbiParameters(TypedData.signAddPiecesAbiParameters, body.extraData)
            assert.strictEqual(decoded[0], 1n)
            assert.deepStrictEqual(decoded[1], [])
            assert.deepStrictEqual(decoded[2], [])
            assert.strictEqual(body.pieces.length, 1)
            assert.strictEqual(body.pieces[0].pieceCid, validPieceCid)
            assert.strictEqual(body.pieces[0].subPieces.length, 1)
            assert.strictEqual(body.pieces[0].subPieces[0].subPieceCid, validPieceCid)
            return new HttpResponse(null, {
              status: 201,
              headers: {
                Location: `/pdp/data-sets/${params.id}/pieces/added/${mockTxHash}`,
              },
            })
          }
        )
      )

      const extraData = await TypedData.signAddPieces(client, {
        nonce: 1n,
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      const result = await addPiecesApiRequest({
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        pieces: [pieceCid],
        extraData,
      })

      assert.strictEqual(result.txHash, mockTxHash)
      assert.strictEqual(result.extraData, extraData)
    })

    it('should handle server errors appropriately', async () => {
      const pieceCid = Piece.from(validPieceCid)

      server.use(
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', () => {
          return HttpResponse.text('Invalid piece CID', {
            status: 400,
            statusText: 'Bad Request',
          })
        })
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      try {
        await addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for server error')
      } catch (error) {
        assert.instanceOf(error, AddPiecesError)
        assert.equal(error.shortMessage, 'Failed to add pieces.')
        assert.include(error.message, 'Invalid piece CID')
      }
    })

    it('should not retry on network errors', async () => {
      const pieceCid = Piece.from(validPieceCid)
      let callCount = 0
      server.use(
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', () => {
          callCount++
          return HttpResponse.error()
        })
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      try {
        await addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for network error')
      } catch (error) {
        assert.strictEqual(callCount, 1)
        assert.instanceOf(error, NetworkError)
        assert.include(error.message, 'Network request failed')
      }
    })

    it('should retry on 429 errors', async () => {
      const pieceCid = Piece.from(validPieceCid)
      let callCount = 0
      server.use(
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', () => {
          callCount++
          return new HttpResponse(null, {
            status: 429,
            headers: {
              'Retry-After': '0.01',
            },
            statusText: 'Too Many Requests',
          })
        })
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      try {
        await addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData,
          retryCount: 2,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for 429 error')
      } catch (error) {
        assert.strictEqual(callCount, 3)
        assert.instanceOf(error, AddPiecesError)
        assert.include(error.message, 'Failed to add pieces.')
      }
    })

    it('should handle multiple pieces', async () => {
      const mockTxHash = '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
      const pieceCid1 = Piece.from(validPieceCid)
      const pieceCid2 = Piece.from(validPieceCid)

      server.use(
        http.post<{ id: string }, addPiecesApiRequest.RequestBody>(
          'http://pdp.local/pdp/data-sets/:id/pieces',
          async ({ request, params }) => {
            const body = await request.json()
            assert.strictEqual(body.pieces.length, 2)
            assert.strictEqual(body.pieces[0].subPieces.length, 1)
            assert.strictEqual(body.pieces[1].subPieces.length, 1)
            assert.strictEqual(body.pieces[0].pieceCid, body.pieces[0].subPieces[0].subPieceCid)
            assert.strictEqual(body.pieces[1].pieceCid, body.pieces[1].subPieces[0].subPieceCid)

            return new HttpResponse(null, {
              status: 201,
              headers: {
                Location: `/pdp/data-sets/${params.id}/pieces/added/${mockTxHash}`,
              },
            })
          }
        )
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid: pieceCid1 }, { pieceCid: pieceCid2 }],
      })

      const result = await addPiecesApiRequest({
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        pieces: [pieceCid1, pieceCid2],
        extraData,
      })

      assert.strictEqual(result.txHash, mockTxHash)
      assert.strictEqual(result.extraData, extraData)
    })

    it('should fail with bad location header', async () => {
      const pieceCid = Piece.from(validPieceCid)

      server.use(
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: `/pdp/data-sets/1/pieces/added/invalid-hash` },
          })
        })
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      try {
        await addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData,
        })
        assert.fail('Should have thrown error for bad location header')
      } catch (error) {
        assert.instanceOf(error, LocationHeaderError)
        assert.include(error.message, 'Location header format is invalid')
      }
    })

    it('should fail with no location header', async () => {
      const pieceCid = Piece.from(validPieceCid)

      server.use(
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: {},
          })
        })
      )

      const extraData = await TypedData.signAddPieces(client, {
        clientDataSetId: 0n,
        pieces: [{ pieceCid }],
      })

      try {
        await addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData,
        })
        assert.fail('Should have thrown error for no location header')
      } catch (error) {
        assert.instanceOf(error, LocationHeaderError)
        assert.include(error.message, 'Location header format is invalid: <none>')
      }
    })
  })

  describe('dedupe', () => {
    const pieceA = Piece.from('bafkzcibcaabffs4jcd4iheeo5wisbmurjb7l4xgpmzgyzrenebvjjhsbwgx4smy')
    const mockTxHash = '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
    let pieceB: Piece.PieceCID
    // Input 2 repeats input 0's PieceCID with different metadata.
    let inputs: addPieces.PieceType[]

    before(async () => {
      pieceB = await Piece.calculate(new Uint8Array(1024).fill(1))
      inputs = [
        { pieceCid: pieceA, metadata: { first: 'a' } },
        { pieceCid: pieceB },
        { pieceCid: pieceA, metadata: { second: 'b' } },
      ]
    })

    function captureAddPieces(url: string, onBody: (body: addPiecesApiRequest.RequestBody) => void) {
      return http.post<Record<string, string>, addPiecesApiRequest.RequestBody>(url, async ({ request }) => {
        onBody(await request.json())
        return new HttpResponse(null, {
          status: 201,
          headers: { Location: `/pdp/data-sets/1/pieces/added/${mockTxHash}` },
        })
      })
    }

    it('addPieces submits each PieceCID once with dedupe on and keeps the first metadata', async () => {
      let body: addPiecesApiRequest.RequestBody | undefined
      server.use(
        captureAddPieces('http://pdp.local/pdp/data-sets/:id/pieces', (b) => {
          body = b
        })
      )

      const result = await addPieces(client, {
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        clientDataSetId: 1n,
        nonce: 1n,
        pieces: inputs,
        dedupe: true,
      })

      assert.deepStrictEqual(
        body?.pieces.map((piece) => piece.pieceCid),
        [pieceA.toString(), pieceB.toString()]
      )
      const [, keys, values] = decodeAbiParameters(TypedData.signAddPiecesAbiParameters, body?.extraData ?? '0x')
      assert.deepStrictEqual(keys, [['first'], []])
      assert.deepStrictEqual(values, [['a'], []])
      assert.strictEqual(result.txHash, mockTxHash)
      assert.deepStrictEqual(result.dropped, [{ index: 2, duplicateOf: 0, pieceCid: pieceA }])
    })

    it('addPieces submits duplicates unchanged when dedupe is off', async () => {
      let body: addPiecesApiRequest.RequestBody | undefined
      server.use(
        captureAddPieces('http://pdp.local/pdp/data-sets/:id/pieces', (b) => {
          body = b
        })
      )

      const result = await addPieces(client, {
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        clientDataSetId: 1n,
        nonce: 1n,
        pieces: inputs,
      })

      assert.deepStrictEqual(
        body?.pieces.map((piece) => piece.pieceCid),
        [pieceA.toString(), pieceB.toString(), pieceA.toString()]
      )
      assert.notProperty(result, 'dropped')
    })

    it('createDataSetAndAddPieces submits each PieceCID once with dedupe on', async () => {
      let body: addPiecesApiRequest.RequestBody | undefined
      server.use(
        captureAddPieces('http://pdp.local/pdp/data-sets/create-and-add', (b) => {
          body = b
        })
      )

      const result = await createDataSetAndAddPieces(client, {
        serviceURL: 'http://pdp.local',
        payee: ADDRESSES.client1,
        clientDataSetId: 1n,
        pieces: inputs,
        dedupe: true,
      })

      assert.deepStrictEqual(
        body?.pieces.map((piece) => piece.pieceCid),
        [pieceA.toString(), pieceB.toString()]
      )
      assert.deepStrictEqual(result.dropped, [{ index: 2, duplicateOf: 0, pieceCid: pieceA }])
    })
  })

  describe('abort signal', () => {
    const pieceCid = Piece.from('bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy')

    async function assertAborts(fn: (signal: AbortSignal) => Promise<unknown>) {
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 20)
      const start = Date.now()
      try {
        await fn(controller.signal)
        assert.fail('Expected the call to be aborted')
      } catch (error) {
        assert.instanceOf(error, AbortError)
      }
      assert.isBelow(Date.now() - start, 1000)
    }

    it('aborts ping', async () => {
      server.use(
        http.get('http://pdp.local/pdp/ping', async () => {
          await delay('infinite')
          return new HttpResponse(null, { status: 200 })
        })
      )
      await assertAborts((signal) => ping('http://pdp.local', { signal }))
    })

    it('aborts the api requests', async () => {
      const hang = async () => {
        await delay('infinite')
        return new HttpResponse(null, { status: 200 })
      }
      server.use(
        http.post('http://pdp.local/pdp/data-sets', hang),
        http.post('http://pdp.local/pdp/data-sets/create-and-add', hang),
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', hang),
        http.delete('http://pdp.local/pdp/data-sets/:id/pieces/:pieceId', hang),
        http.post('http://pdp.local/pdp/data-sets/:id/terminate', hang)
      )
      await assertAborts((signal) =>
        createDataSetApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: '0x',
          signal,
        })
      )
      await assertAborts((signal) =>
        createDataSetAndAddPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          recordKeeper: ADDRESSES.calibration.warmStorage,
          extraData: '0x',
          pieces: [pieceCid],
          signal,
        })
      )
      await assertAborts((signal) =>
        addPiecesApiRequest({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieces: [pieceCid],
          extraData: '0x',
          signal,
        })
      )
      await assertAborts((signal) =>
        deletePieces({ serviceURL: 'http://pdp.local', dataSetId: 1n, pieceIds: [1n], extraData: '0x', signal })
      )
      await assertAborts((signal) =>
        terminateServiceApiRequest({ serviceURL: 'http://pdp.local', dataSetId: 1n, extraData: '0x', signal })
      )
    })

    it('aborts the signing wrappers', async () => {
      // assertAddPiecesFit rejects pieces below the minimum upload size
      const sizedPieceCid = await Piece.calculate(new Uint8Array(127))
      const hang = async () => {
        await delay('infinite')
        return new HttpResponse(null, { status: 200 })
      }
      server.use(
        http.post('http://pdp.local/pdp/data-sets', hang),
        http.post('http://pdp.local/pdp/data-sets/create-and-add', hang),
        http.post('http://pdp.local/pdp/data-sets/:id/pieces', hang),
        http.delete('http://pdp.local/pdp/data-sets/:id/pieces/:pieceId', hang),
        http.post('http://pdp.local/pdp/data-sets/:id/terminate', hang)
      )
      await assertAborts((signal) =>
        createDataSet(client, { serviceURL: 'http://pdp.local', cdn: false, payee: ADDRESSES.client1, signal })
      )
      await assertAborts((signal) =>
        createDataSetAndAddPieces(client, {
          serviceURL: 'http://pdp.local',
          payee: ADDRESSES.client1,
          pieces: [{ pieceCid: sizedPieceCid }],
          signal,
        })
      )
      await assertAborts((signal) =>
        addPieces(client, {
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          clientDataSetId: 1n,
          pieces: [{ pieceCid: sizedPieceCid }],
          signal,
        })
      )
      await assertAborts((signal) =>
        schedulePieceDeletions(client, {
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          clientDataSetId: 1n,
          pieceIds: [1n],
          signal,
        })
      )
      await assertAborts((signal) =>
        terminateService(client, { serviceURL: 'http://pdp.local', dataSetId: 1n, signal })
      )
    })

    it('does not sign when the signal is already aborted', async () => {
      // assertAddPiecesFit rejects pieces below the minimum upload size
      const sizedPieceCid = await Piece.calculate(new Uint8Array(127))
      let signatures = 0
      const spyClient = createWalletClient({
        account: {
          ...account,
          signTypedData: (parameters) => {
            signatures++
            return account.signTypedData(parameters)
          },
        },
        chain: Chains.calibration,
        transport: viemHttp(),
      })
      const signal = AbortSignal.abort()
      const calls: Array<() => Promise<unknown>> = [
        () =>
          createDataSet(spyClient, { serviceURL: 'http://pdp.local', cdn: false, payee: ADDRESSES.client1, signal }),
        () =>
          createDataSetAndAddPieces(spyClient, {
            serviceURL: 'http://pdp.local',
            payee: ADDRESSES.client1,
            pieces: [{ pieceCid: sizedPieceCid }],
            signal,
          }),
        () =>
          addPieces(spyClient, {
            serviceURL: 'http://pdp.local',
            dataSetId: 1n,
            clientDataSetId: 1n,
            pieces: [{ pieceCid: sizedPieceCid }],
            signal,
          }),
        () =>
          schedulePieceDeletions(spyClient, {
            serviceURL: 'http://pdp.local',
            dataSetId: 1n,
            clientDataSetId: 1n,
            pieceIds: [1n],
            signal,
          }),
        () => terminateService(spyClient, { serviceURL: 'http://pdp.local', dataSetId: 1n, signal }),
      ]
      for (const call of calls) {
        try {
          await call()
          assert.fail('Expected the call to be aborted')
        } catch (error) {
          assert.instanceOf(error, AbortError)
        }
      }
      assert.equal(signatures, 0)
    })

    it('aborts the termination status poller', async () => {
      server.use(
        http.get('http://pdp.local/pdp/data-sets/:id/terminate', () =>
          HttpResponse.json({ terminationTxHash: '', fwssTerminated: null, serviceTerminationEpoch: null })
        )
      )
      await assertAborts((signal) =>
        waitForTerminateService({ statusUrl: 'http://pdp.local/pdp/data-sets/1/terminate', pollInterval: 5, signal })
      )
    })
  })

  describe('deletePiece', () => {
    it('should handle successful delete', async () => {
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      const mockResponse = {
        txHash: mockTxHash,
      }

      server.use(
        http.delete('http://pdp.local/pdp/data-sets/1/pieces/2', async ({ request }) => {
          const body = (await request.json()) as { extraData: string; pieceIds: number[] }
          assert.hasAllKeys(body, ['extraData', 'pieceIds'])
          assert.isDefined(body.extraData)
          assert.deepEqual(body.pieceIds, [2])
          return HttpResponse.json(mockResponse, {
            status: 200,
          })
        })
      )

      const extraData = await TypedData.signSchedulePieceRemovals(client, {
        clientDataSetId: 0n,
        pieceIds: [2n],
      })

      const result = await deletePiece({
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        pieceId: 2n,
        extraData,
      })

      assert.strictEqual(result.txHash, mockTxHash)
    })

    it('should reject a response without a valid txHash', async () => {
      for (const body of [{}, { txHash: '0x1234' }, { txHash: 42 }]) {
        server.use(http.delete('http://pdp.local/pdp/data-sets/1/pieces/2', () => HttpResponse.json(body)))

        try {
          await deletePiece({ serviceURL: 'http://pdp.local', dataSetId: 1n, pieceId: 2n, extraData: '0x' })
          assert.fail('Should have thrown DeletePieceError')
        } catch (error) {
          assert.instanceOf(error, DeletePieceError)
          assert.include(error.message, 'Invalid txHash')
        }
      }
    })

    it('should handle server errors', async () => {
      server.use(
        http.delete('http://pdp.local/pdp/data-sets/1/pieces/2', async () => {
          return HttpResponse.text('Database error', {
            status: 500,
          })
        })
      )

      const extraData = await TypedData.signSchedulePieceRemovals(client, {
        clientDataSetId: 0n,
        pieceIds: [2n],
      })

      try {
        await deletePiece({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieceId: 2n,
          extraData,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for server error')
      } catch (error) {
        assert.instanceOf(error, DeletePieceError)
        assert.equal(error.shortMessage, 'Failed to delete piece.')
        assert.include(error.message, 'Database error')
      }
    })
  })

  describe('deletePieces', () => {
    it('deletes multiple pieces with one request and matching authorization', async () => {
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      const submittedPieceIds = [2n, 3n, 2n, 9_007_199_254_740_993n]
      const expectedPieceIds = [2n, 3n, 9_007_199_254_740_993n]

      server.use(
        http.delete('http://pdp.local/pdp/data-sets/1/pieces/2', async ({ request }) => {
          const rawBody = await request.text()
          assert.include(rawBody, '"pieceIds":[2,3,9007199254740993]')

          const body = JSON.parse(rawBody) as { extraData: `0x${string}` }
          const expectedExtraData = await TypedData.signSchedulePieceRemovals(client, {
            clientDataSetId: 0n,
            pieceIds: expectedPieceIds,
          })
          assert.equal(body.extraData, expectedExtraData)

          return HttpResponse.json({ txHash: mockTxHash })
        })
      )

      const result = await schedulePieceDeletions(client, {
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        clientDataSetId: 0n,
        pieceIds: submittedPieceIds,
      })

      assert.deepStrictEqual(result, { txHash: mockTxHash, dataSetId: 1n, pieceIds: expectedPieceIds })
    })

    it('preserves the response body for HTTP 429 errors', async () => {
      const submittedPieceIds = [2n, 3n, 2n, 9_007_199_254_740_993n]

      server.use(
        http.delete('http://pdp.local/pdp/data-sets/1/pieces/2', async () => {
          return HttpResponse.text('Provider rate limit exceeded', { status: 429 })
        })
      )
      try {
        await schedulePieceDeletions(client, {
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          clientDataSetId: 0n,
          pieceIds: submittedPieceIds,
          retryCount: 1,
          retryDelay: 10,
        })
        assert.fail('Should have thrown DeletePieceError')
      } catch (error) {
        assert.instanceOf(error, DeletePieceError)
        assert.include(error.message, 'Provider rate limit exceeded')
      }
    })

    it('rejects an empty batch', async () => {
      try {
        await deletePieces({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieceIds: [],
          extraData: '0x',
        })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, AtLeastOnePieceRequiredError)
      }
    })

    it('signs and submits a large deletion batch in one request', async () => {
      const pieceIds = Array.from({ length: 5000 }, (_, i) => BigInt(i))
      const mockTxHash = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
      let requests = 0
      const expectedExtraData = await TypedData.signSchedulePieceRemovals(client, {
        clientDataSetId: 0n,
        pieceIds,
      })

      server.use(
        http.delete('http://pdp.local/pdp/data-sets/1/pieces/0', async ({ request }) => {
          requests++
          const body = (await request.json()) as { extraData: string; pieceIds: number[] }
          assert.deepEqual(body.pieceIds, pieceIds.map(Number))
          assert.equal(body.extraData, expectedExtraData)
          return HttpResponse.json({ txHash: mockTxHash })
        })
      )

      const result = await schedulePieceDeletions(client, {
        serviceURL: 'http://pdp.local',
        dataSetId: 1n,
        clientDataSetId: 0n,
        pieceIds,
      })
      assert.equal(result.txHash, mockTxHash)
      assert.equal(requests, 1)
    })

    it("rejects piece IDs outside Curio's signed 64-bit range", async () => {
      try {
        await deletePieces({
          serviceURL: 'http://pdp.local',
          dataSetId: 1n,
          pieceIds: [1n << 63n],
          extraData: '0x',
        })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, RangeError)
      }
    })
  })

  describe('findPiece', () => {
    const mockPieceCidStr = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'

    it('should find a piece successfully', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)

      server.use(findPieceHandler(mockPieceCidStr, true))

      const result = await findPiece({
        serviceURL: 'https://pdp.example.com',
        pieceCid,
      })
      assert.strictEqual(result.toString(), mockPieceCidStr)
    })

    it('should handle piece not found (timeout)', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)

      server.use(findPieceHandler(mockPieceCidStr, false))

      try {
        await findPiece({
          serviceURL: 'https://pdp.example.com',
          pieceCid,
          poll: true,
          timeout: 10,
        })
        assert.fail('Should have thrown error for not found')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.equal(error.shortMessage, 'Failed to find piece.')
        assert.include(error.message, 'Timeout waiting for piece to be found')
      }
    })

    it('should handle server errors', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)

      server.use(
        http.get('https://pdp.example.com/pdp/piece', () => {
          return HttpResponse.text('Database error', {
            status: 500,
          })
        })
      )

      try {
        await findPiece({
          serviceURL: 'https://pdp.example.com',
          pieceCid,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for server error')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.equal(error.shortMessage, 'Failed to find piece.')
        assert.include(error.message, 'Database error')
      }
    })

    it('keeps the HTTP error as cause and retries transient failures', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let attempts = 0
      server.use(
        http.get('https://pdp.example.com/pdp/piece', () => {
          attempts++
          return HttpResponse.text('Database error', { status: 500 })
        })
      )

      try {
        await findPiece({ serviceURL: 'https://pdp.example.com', pieceCid, retryDelay: 10 })
        assert.fail('Should have thrown error for server error')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.isFalse(error.notFound)
        assert.equal(error.status, 500)
        assert.instanceOf(error.cause, HttpError)
        assert.equal((error.cause as HttpError).code, 500)
      }
      assert.equal(attempts, 3)
    })

    it('throws notFound on 404 without retrying when not polling', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let attempts = 0
      server.use(
        http.get('https://pdp.example.com/pdp/piece', () => {
          attempts++
          return HttpResponse.text(null, { status: 404 })
        })
      )

      try {
        await findPiece({ serviceURL: 'https://pdp.example.com', pieceCid })
        assert.fail('Should have thrown error for not found')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.isTrue(error.notFound)
        assert.equal(error.status, 404)
        assert.include(error.details, 'HTTP 404')
        assert.instanceOf(error.cause, HttpError)
      }
      assert.equal(attempts, 1)
    })

    it('throws notFound on 202 when not polling', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      server.use(
        http.get('https://pdp.example.com/pdp/piece', () =>
          HttpResponse.json({ message: 'Processing' }, { status: 202 })
        )
      )

      try {
        await findPiece({ serviceURL: 'https://pdp.example.com', pieceCid })
        assert.fail('Should have thrown error for processing piece')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.isTrue(error.notFound)
        assert.equal(error.status, 202)
      }
    })

    it('keeps the TimeoutError as cause', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      server.use(findPieceHandler(mockPieceCidStr, false))

      try {
        await findPiece({ serviceURL: 'https://pdp.example.com', pieceCid, poll: true, timeout: 10 })
        assert.fail('Should have timed out')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
        assert.isFalse(error.notFound)
        assert.isUndefined(error.status)
        assert.instanceOf(error.cause, TimeoutError)
      }
    })

    it('should retry on 202 status and eventually succeed', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let attemptCount = 0

      server.use(
        http.get('http://pdp.local/pdp/piece', () => {
          attemptCount++
          // Return 202 for first 2 attempts, then 200
          if (attemptCount < 3) {
            return HttpResponse.json({ message: 'Processing' }, { status: 202 })
          }
          return HttpResponse.json({ pieceCid: mockPieceCidStr }, { status: 200 })
        })
      )

      const result = await findPiece({
        serviceURL: 'http://pdp.local',
        pieceCid,
        poll: true,
        pollInterval: 10,
      })
      assert.strictEqual(result.toString(), mockPieceCidStr)
      assert.isAtLeast(attemptCount, 3, 'Should have retried at least 3 times')
    })

    it('should wait through 404 status until an uploaded piece becomes visible', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let attemptCount = 0

      server.use(
        http.get('http://pdp.local/pdp/piece', () => {
          attemptCount++
          if (attemptCount <= 12) {
            return HttpResponse.text(null, { status: 404 })
          }
          return HttpResponse.json({ pieceCid: mockPieceCidStr }, { status: 200 })
        })
      )

      const result = await findPiece({
        serviceURL: 'http://pdp.local',
        pieceCid,
        poll: true,
        pollInterval: 1,
        timeout: 1000,
      })

      assert.strictEqual(result.toString(), mockPieceCidStr)
      assert.strictEqual(attemptCount, 13)
    })
  })

  describe('uploadPiece', () => {
    const mockPieceCidStr = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    const mockUuid = '12345678-1234-1234-1234-123456789012'

    function createTestData(size: number): Uint8Array {
      return new Uint8Array(size).fill(0x42)
    }

    it('should upload a piece successfully', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)

      server.use(postPieceHandler(mockPieceCidStr, mockUuid), uploadPieceHandler(mockUuid))

      // Should not throw
      await uploadPiece({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
      })
    })

    it('should handle piece already exists', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)

      // postPieceHandler without uuid returns 200 (piece exists)
      server.use(postPieceHandler(mockPieceCidStr))

      // Should not throw - early return when piece exists
      await uploadPiece({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
      })
    })

    it('should fail with size too small', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE - 1)

      try {
        await uploadPiece({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for size too small')
      } catch (error) {
        assert.instanceOf(error, InvalidUploadSizeError)
        assert.include(error.message, 'Invalid upload size')
        assert.include(error.message, 'Empty data cannot be uploaded')
      }
    })

    it('should fail with size too large', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      // Create a typed array descriptor without actually allocating the memory
      const testData = { length: SIZE_CONSTANTS.MAX_UPLOAD_SIZE + 1 } as Uint8Array

      try {
        await uploadPiece({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for size too large')
      } catch (error) {
        assert.instanceOf(error, InvalidUploadSizeError)
        assert.include(error.message, 'Invalid upload size')
      }
    })

    it('should fail with invalid Location header', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)

      server.use(
        http.post('http://pdp.local/pdp/piece', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: {},
          })
        })
      )

      try {
        await uploadPiece({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for missing Location header')
      } catch (error) {
        assert.instanceOf(error, LocationHeaderError)
        assert.include(error.message, 'Location header format is invalid')
      }
    })

    it('should handle POST errors', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)

      server.use(
        http.post('http://pdp.local/pdp/piece', () => {
          return HttpResponse.text('Server error', { status: 500 })
        })
      )

      try {
        await uploadPiece({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for POST error')
      } catch (error) {
        assert.instanceOf(error, PostPieceError)
        assert.include(error.message, 'Failed to create upload session')
        assert.include(error.details, 'Server error')
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should handle PUT errors', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)

      server.use(
        postPieceHandler(mockPieceCidStr, mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/upload/${mockUuid}`, () => {
          return HttpResponse.text('Upload failed', { status: 500 })
        })
      )

      try {
        await uploadPiece({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for PUT error')
      } catch (error) {
        assert.instanceOf(error, UploadPieceError)
        assert.include(error.message, 'Failed to upload piece')
        assert.include(error.details, 'Upload failed')
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should abort before creating the upload session', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)
      let postCalled = false

      server.use(
        http.post('https://pdp.example.com/pdp/piece', () => {
          postCalled = true
          return HttpResponse.text('Should not be called', { status: 500 })
        })
      )

      try {
        await uploadPiece({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
          signal: AbortSignal.abort(),
        })
        assert.fail('Should have thrown error for aborted signal')
      } catch (error) {
        assert.instanceOf(error, AbortError)
        assert.isFalse(postCalled)
      }
    })

    it('should abort an in-flight PUT upload', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = createTestData(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)
      const controller = new AbortController()

      server.use(
        postPieceHandler(mockPieceCidStr, mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/upload/${mockUuid}`, async () => {
          controller.abort()
          await delay('infinite')
          return new HttpResponse(null, { status: 204 })
        })
      )

      try {
        await uploadPiece({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
          signal: controller.signal,
        })
        assert.fail('Should have thrown error for aborted upload')
      } catch (error) {
        assert.instanceOf(error, AbortError)
      }
    })
  })

  describe('uploadPieceStreaming', () => {
    const mockPieceCidStr = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    const mockUuid = '12345678-1234-1234-1234-123456789012'

    it('should upload a piece successfully with provided PieceCID', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr)
      )

      const result = await uploadPieceStreaming({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
      })

      assert.strictEqual(result.pieceCid.toString(), mockPieceCidStr)
      assert.strictEqual(result.size, testData.length)
    })

    it('should reject empty Uint8Array before creating an upload session', async () => {
      let sessionCalls = 0
      server.use(
        http.post('https://pdp.example.com/pdp/piece/uploads', () => {
          sessionCalls++
          return HttpResponse.text('Created', {
            status: 201,
            headers: { Location: `/pdp/piece/uploads/${mockUuid}` },
          })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: new Uint8Array(0),
        })
        assert.fail('Should have thrown InvalidUploadSizeError')
      } catch (error) {
        assert.instanceOf(error, InvalidUploadSizeError)
        assert.include(error.message, 'Empty data cannot be uploaded')
      }
      assert.strictEqual(sessionCalls, 0)
    })

    it('should reject out-of-range known size before creating an upload session and cancel the stream', async () => {
      let sessionCalls = 0
      let cancelled = false
      const stream = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true
        },
      })
      server.use(
        http.post('https://pdp.example.com/pdp/piece/uploads', () => {
          sessionCalls++
          return HttpResponse.text('Created', {
            status: 201,
            headers: { Location: `/pdp/piece/uploads/${mockUuid}` },
          })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: stream,
          size: 0,
        })
        assert.fail('Should have thrown InvalidUploadSizeError')
      } catch (error) {
        assert.instanceOf(error, InvalidUploadSizeError)
        assert.include(error.message, 'Empty data cannot be uploaded')
      }
      assert.strictEqual(sessionCalls, 0)
      assert.isTrue(cancelled)
    })

    it('should upload an AsyncIterable and calculate its PieceCID', async () => {
      const chunk = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)
      const expected = await Piece.calculate(new Uint8Array([...chunk, ...chunk]))
      let received = 0
      let returned = false
      async function* source() {
        try {
          yield chunk
          yield chunk
        } finally {
          returned = true
        }
      }

      server.use(
        postPieceUploadsHandler(mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, async ({ request }) => {
          received = (await request.arrayBuffer()).byteLength
          return HttpResponse.text('No Content', { status: 204 })
        }),
        finalizePieceUploadHandler(mockUuid, expected.toString())
      )

      const result = await uploadPieceStreaming({ serviceURL: 'https://pdp.example.com', data: source() })

      assert.strictEqual(result.pieceCid.toString(), expected.toString())
      assert.strictEqual(result.size, chunk.length * 2)
      assert.strictEqual(received, chunk.length * 2)
      assert.isTrue(returned)
    })

    it('should close the AsyncIterable when the upload fails', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let yielded = 0
      let returned = false
      async function* source() {
        try {
          yielded++
          yield new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)
          yielded++
          yield 'not bytes' as unknown as Uint8Array
          yielded++
          yield new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)
        } finally {
          returned = true
        }
      }

      server.use(
        postPieceUploadsHandler(mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, async ({ request }) => {
          await request.arrayBuffer()
          return HttpResponse.text('No Content', { status: 204 })
        }),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr)
      )

      let rejected = false
      try {
        await uploadPieceStreaming({ serviceURL: 'https://pdp.example.com', data: source(), pieceCid })
      } catch {
        rejected = true
      }
      assert.isTrue(rejected, 'upload should reject on the invalid chunk')
      assert.isTrue(returned, 'the source should be closed')
      assert.strictEqual(yielded, 2, 'the source should stop at the invalid chunk')
    })

    it('should reject with the source error before creating an upload session', async () => {
      let sessions = 0
      server.use(
        http.post('https://pdp.example.com/pdp/piece/uploads', () => {
          sessions++
          return HttpResponse.text('Created', { status: 201 })
        })
      )
      const sourceError = new Error('source failed')
      // biome-ignore lint/correctness/useYield: fails before its first chunk
      async function* source(): AsyncGenerator<Uint8Array> {
        throw sourceError
      }

      let error: unknown
      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: source(),
          pieceCid: Piece.from(mockPieceCidStr),
        })
      } catch (e) {
        error = e
      }
      assert.strictEqual(error, sourceError)
      assert.strictEqual(sessions, 0)
    })

    it('should reject data that is not bytes, a stream, or an AsyncIterable', async () => {
      server.use(postPieceUploadsHandler(mockUuid))
      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: {} as unknown as Uint8Array,
          pieceCid: Piece.from(mockPieceCidStr),
        })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, TypeError)
        assert.include((error as Error).message, 'AsyncIterable')
      }
    })

    it('should wait for the piece to be parked with waitForParked', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)
      let lookups = 0

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr),
        http.get('https://pdp.example.com/pdp/piece', () => {
          lookups++
          if (lookups === 1) {
            return HttpResponse.text(null, { status: 404 })
          }
          return HttpResponse.json({ pieceCid: mockPieceCidStr })
        })
      )

      const result = await uploadPieceStreaming({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
        waitForParked: true,
      })

      assert.strictEqual(result.pieceCid.toString(), mockPieceCidStr)
      assert.strictEqual(lookups, 2)
    })

    it('should not look the piece up without waitForParked', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      let lookups = 0

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr),
        http.get('https://pdp.example.com/pdp/piece', () => {
          lookups++
          return HttpResponse.json({ pieceCid: mockPieceCidStr })
        })
      )

      await uploadPieceStreaming({
        serviceURL: 'https://pdp.example.com',
        data: new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE),
        pieceCid,
      })

      assert.strictEqual(lookups, 0)
    })

    it('should throw FindPieceError when waitForParked fails', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr),
        http.get('https://pdp.example.com/pdp/piece', () => HttpResponse.text('bad request', { status: 400 }))
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE),
          pieceCid,
          waitForParked: true,
        })
        assert.fail('Should have thrown')
      } catch (error) {
        assert.instanceOf(error, FindPieceError)
      }
    })

    it('should track progress during upload', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(256).fill(0x42)
      const progressCalls: number[] = []

      server.use(
        postPieceUploadsHandler(mockUuid),
        // Custom handler that consumes the stream
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, async ({ request }) => {
          // Consume the stream to trigger progress callbacks
          const body = await request.arrayBuffer()
          assert.strictEqual(body.byteLength, testData.length)
          return HttpResponse.text('No Content', { status: 204 })
        }),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr)
      )

      const result = await uploadPieceStreaming({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
        onProgress: (bytes) => progressCalls.push(bytes),
      })

      assert.strictEqual(result.size, testData.length)
      assert.isAbove(progressCalls.length, 0, 'Should have received progress callbacks')
      // Last progress call should equal total size
      assert.strictEqual(progressCalls[progressCalls.length - 1], testData.length)
    })

    it('should not set Content-Length on a streaming ReadableStream body', async () => {
      // Length on a streaming body is conveyed via chunked encoding.
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)
      let capturedHeaders: Headers | undefined

      server.use(
        postPieceUploadsHandler(mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, async ({ request }) => {
          capturedHeaders = request.headers
          // Drain the body so the upstream pipeline runs to completion.
          await request.arrayBuffer()
          return HttpResponse.text('No Content', { status: 204 })
        }),
        finalizePieceUploadHandler(mockUuid, mockPieceCidStr)
      )

      await uploadPieceStreaming({
        serviceURL: 'https://pdp.example.com',
        data: testData,
        pieceCid,
      })

      assert.isDefined(capturedHeaders)
      assert.strictEqual(capturedHeaders?.get('content-length'), null)
    })

    it('should fail when session creation returns error', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        http.post('http://pdp.local/pdp/piece/uploads', () => {
          return HttpResponse.text('Server error', { status: 500 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for session creation failure')
      } catch (error) {
        assert.instanceOf(error, PostPieceError)
        assert.include(error.message, 'Failed to create upload session')
        assert.include(error.details, 'Server error')
        assert.notInclude(error.details, 'Failed to')
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should fail when session creation returns wrong status', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        http.post('http://pdp.local/pdp/piece/uploads', () => {
          return HttpResponse.text('OK', { status: 200 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for wrong status')
      } catch (error) {
        assert.instanceOf(error, PostPieceError)
        assert.include(error.message, 'Expected 201 Created')
      }
    })

    it('should fail with missing Location header', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        http.post('http://pdp.local/pdp/piece/uploads', () => {
          return new HttpResponse(null, { status: 201 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for missing Location header')
      } catch (error) {
        assert.instanceOf(error, LocationHeaderError)
        assert.include(error.message, 'Location header missing')
      }
    })

    it('should fail with invalid Location header format', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        http.post('http://pdp.local/pdp/piece/uploads', () => {
          return new HttpResponse(null, {
            status: 201,
            headers: { Location: '/invalid/path' },
          })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'http://pdp.local',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for invalid Location header')
      } catch (error) {
        assert.instanceOf(error, LocationHeaderError)
        assert.include(error.message, 'Invalid Location header format')
      }
    })

    it('should fail when PUT upload returns error', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        postPieceUploadsHandler(mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, () => {
          return HttpResponse.text('Upload failed', { status: 500 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for PUT failure')
      } catch (error) {
        assert.instanceOf(error, UploadPieceError)
        assert.include(error.message, 'Failed to upload piece')
        assert.include(error.details, 'Upload failed')
        assert.notInclude(error.details, 'Failed to')
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should fail when PUT upload returns wrong status', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        postPieceUploadsHandler(mockUuid),
        http.put(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, () => {
          return HttpResponse.text('OK', { status: 200 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for wrong PUT status')
      } catch (error) {
        assert.instanceOf(error, UploadPieceError)
        assert.include(error.message, 'Expected 204 No Content')
      }
    })

    it('should fail when finalize returns error', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        http.post(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, () => {
          return HttpResponse.text('Finalize failed', { status: 500 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for finalize failure')
      } catch (error) {
        assert.instanceOf(error, FinalizeUploadError)
        assert.instanceOf(error, PostPieceError)
        assert.isTrue(FinalizeUploadError.is(error))
        assert.isTrue(PostPieceError.is(error))
        assert.equal(error.shortMessage, 'Failed to finalize upload.')
        assert.include(error.details, 'Finalize failed')
        assert.notInclude(error.details, 'Failed to')
        assert.equal(error.status, 500)
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should fail when finalize returns wrong status', async () => {
      const pieceCid = Piece.from(mockPieceCidStr)
      const testData = new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE).fill(0x42)

      server.use(
        postPieceUploadsHandler(mockUuid),
        uploadPieceStreamingHandler(mockUuid),
        http.post(`https://pdp.example.com/pdp/piece/uploads/${mockUuid}`, () => {
          return HttpResponse.text('Created', { status: 201 })
        })
      )

      try {
        await uploadPieceStreaming({
          serviceURL: 'https://pdp.example.com',
          data: testData,
          pieceCid,
        })
        assert.fail('Should have thrown error for wrong finalize status')
      } catch (error) {
        assert.instanceOf(error, FinalizeUploadError)
        assert.include(error.message, 'Expected 200 OK for finalization')
      }
    })
  })

  describe('ProviderError subclasses', () => {
    it('keep the one-argument constructors working', () => {
      for (const ErrorClass of [
        CreateDataSetError,
        PostPieceError,
        UploadPieceError,
        AddPiecesError,
        DeletePieceError,
      ]) {
        const error = new ErrorClass('boom')
        assert.include(error.details, 'boom')
        assert.isUndefined(error.status)
        assert.isFalse(error.notFound)
        assert.isUndefined(error.cause)
        assert.isTrue(ErrorClass.is(error))
        assert.isTrue(ProviderError.is(error))
      }
      assert.isFalse(ProviderError.is(new LocationHeaderError('x')))
    })

    it('keep the legacy GetDataSetError not-found message for an empty body', () => {
      assert.equal(new GetDataSetError('').shortMessage, 'Data set not found.')
      assert.equal(new GetDataSetError('boom').shortMessage, 'Failed to get data set.')
      assert.equal(new GetDataSetError('boom', { status: 404 }).shortMessage, 'Data set not found.')
      assert.equal(new GetDataSetError('', { status: 500 }).shortMessage, 'Failed to get data set.')
      assert.isTrue(new GetDataSetError('').notFound)
      assert.isFalse(new GetDataSetError('boom').notFound)
      assert.isFalse(new GetDataSetError('', { status: 500 }).notFound)
    })

    it('keep PostPieceError and FinalizeUploadError apart', () => {
      const create = new PostPieceError('boom')
      const finalize = new FinalizeUploadError('boom', { status: 500 })
      assert.equal(create.shortMessage, 'Failed to create upload session.')
      assert.equal(finalize.shortMessage, 'Failed to finalize upload.')
      assert.equal(finalize.name, 'FinalizeUploadError')
      assert.equal(finalize.status, 500)
      assert.isTrue(PostPieceError.is(finalize))
      assert.isFalse(FinalizeUploadError.is(create))
    })

    it('default FindPieceError notFound to a 404 status', () => {
      assert.isTrue(new FindPieceError('x', { status: 404 }).notFound)
      assert.isFalse(new FindPieceError('x', { status: 500 }).notFound)
      assert.isTrue(new FindPieceError('x', { status: 202, notFound: true }).notFound)
    })
  })

  describe('getDataSet', () => {
    it('should successfully fetch data set data', async () => {
      const mockDataSetData = {
        id: 292,
        pieces: [
          {
            pieceId: 101,
            pieceCid: 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace',
            subPieceCid: 'bafkzcibeqcad6efnpwn62p5vvs5x3nh3j7xkzfgb3xtitcdm2hulmty3xx4tl3wace',
            subPieceOffset: 0,
          },
          {
            pieceId: 102,
            pieceCid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
            subPieceCid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
            subPieceOffset: 0,
          },
        ],
        nextChallengeEpoch: 1500,
      }

      server.use(
        http.get('http://pdp.local/pdp/data-sets/292', () => {
          return HttpResponse.json(mockDataSetData, {
            status: 200,
          })
        })
      )

      const result = await getDataSet({
        serviceURL: 'http://pdp.local',
        dataSetId: 292n,
      })

      assert.strictEqual(result.id, BigInt(mockDataSetData.id))
      assert.strictEqual(result.nextChallengeEpoch, mockDataSetData.nextChallengeEpoch)
      assert.strictEqual(result.pieces.length, mockDataSetData.pieces.length)
      assert.strictEqual(result.pieces[0].pieceId, BigInt(mockDataSetData.pieces[0].pieceId))
      assert.strictEqual(result.pieces[0].pieceCid.toString(), mockDataSetData.pieces[0].pieceCid)
    })

    it('should handle data set not found', async () => {
      server.use(
        http.get('http://pdp.local/pdp/data-sets/999', () => {
          return new HttpResponse(null, {
            status: 404,
          })
        })
      )

      try {
        await getDataSet({
          serviceURL: 'http://pdp.local',
          dataSetId: 999n,
        })
        assert.fail('Should have thrown error for not found data set')
      } catch (error) {
        assert.instanceOf(error, GetDataSetError)
        assert.equal(error.shortMessage, 'Data set not found.')
        assert.equal(error.status, 404)
        assert.isTrue(error.notFound)
        assert.include(error.details, 'HTTP 404')
        assert.isTrue(HttpError.is(error.cause))
      }
    })

    it('should handle server errors', async () => {
      server.use(
        http.get('http://pdp.local/pdp/data-sets/292', () => {
          return HttpResponse.text('Database error', {
            status: 500,
          })
        })
      )

      try {
        await getDataSet({
          serviceURL: 'http://pdp.local',
          dataSetId: 292n,
          retryDelay: 10,
        })
        assert.fail('Should have thrown error for server error')
      } catch (error) {
        assert.instanceOf(error, GetDataSetError)
        assert.equal(error.shortMessage, 'Failed to get data set.')
        assert.include(error.message, 'Database error')
        assert.equal(error.status, 500)
        assert.isFalse(error.notFound)
      }
    })

    it('should handle data set with no pieces', async () => {
      const emptyDataSetData = {
        id: 292,
        pieces: [],
        nextChallengeEpoch: 1500,
      }

      server.use(
        http.get('http://pdp.local/pdp/data-sets/292', () => {
          return HttpResponse.json(emptyDataSetData, {
            status: 200,
          })
        })
      )

      const result = await getDataSet({
        serviceURL: 'http://pdp.local',
        dataSetId: 292n,
      })

      assert.deepStrictEqual(result, {
        id: 292n,
        pieces: [],
        nextChallengeEpoch: 1500,
      })
    })
  })
})

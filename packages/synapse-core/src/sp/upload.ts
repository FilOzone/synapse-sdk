import { type AbortError, HttpError, type NetworkError, request, type TimeoutError } from 'iso-web/http'
import type { Account, Chain, Client, Transport } from 'viem'
import { asChain } from '../chains.ts'
import { InvalidUploadSizeError, LocationHeaderError, PostPieceError, UploadPieceError } from '../errors/pdp.ts'
import { DataSetNotFoundError, PDPProviderUnavailableError } from '../errors/warm-storage.ts'
import * as Piece from '../piece/index.ts'
import type { PieceCID } from '../piece/piece-cid.ts'
import { RETRY_CONSTANTS, SIZE_CONSTANTS } from '../utils/constants.ts'
import { type PieceRead, readModeFromMetadata } from '../utils/metadata.ts'
import { getPayerAddress } from '../utils/payer.ts'
import { createPieceUrl, createPieceUrlPDP } from '../utils/piece-url.ts'
import { serviceURLJoin } from '../utils/service-url.ts'
import { getPdpDataSet } from '../warm-storage/get-pdp-data-set.ts'
import type { PdpDataSet } from '../warm-storage/types.ts'
import { addPieces, findPiece } from './index.ts'

export namespace uploadPiece {
  export type OptionsType = {
    /** The service URL of the PDP API. */
    serviceURL: string
    /** The data to upload. */
    data: Uint8Array
    /** The piece CID to upload. */
    pieceCid: PieceCID
    /**
     * How the piece is read. A `restricted` piece is served only on `/download/{cid}`, to holders of a FOC grant. Curio
     * refuses one that is not a CAR holding a Keysmith-labelled encryption envelope. Use the read mode of the data set
     * it will be added to. Defaults to `public`.
     */
    read?: PieceRead
    /** The number of retries. Defaults to 2. */
    retryCount?: number
    /** The delay with exponential backoff between retries in milliseconds. Defaults to {@link RETRY_CONSTANTS.RETRY_DELAY}. */
    retryDelay?: number
    /** The signal to abort the request. */
    signal?: AbortSignal
  }
  export type ErrorType = InvalidUploadSizeError | LocationHeaderError | TimeoutError | NetworkError | AbortError
}

/**
 * Upload a piece to the PDP API.
 *
 * POST /pdp/piece
 *
 * @param options - {@link uploadPiece.OptionsType}
 * @throws Errors {@link uploadPiece.ErrorType}
 */
export async function uploadPiece(options: uploadPiece.OptionsType): Promise<void> {
  const size = options.data.length
  if (size < SIZE_CONSTANTS.MIN_UPLOAD_SIZE || size > SIZE_CONSTANTS.MAX_UPLOAD_SIZE) {
    throw new InvalidUploadSizeError(size)
  }

  const pieceCid = options.pieceCid
  if (!Piece.is(pieceCid)) {
    throw new Error(`Invalid PieceCID: ${String(options.pieceCid)}`)
  }
  const response = await request.post(serviceURLJoin(`pdp/piece`, options.serviceURL), {
    json: {
      pieceCid: pieceCid.toString(),
      // Curio serves a public piece on /public as soon as it arrives, before commit.
      read: options.read ?? 'public',
    },
    retry: {
      methods: ['post'],
      retries: options.retryCount,
      minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    },
    timeout: RETRY_CONSTANTS.TIMEOUT,
    signal: options.signal,
  })

  if (response.error) {
    if (HttpError.is(response.error)) {
      throw await PostPieceError.fromHttpError(response.error)
    }
    throw response.error
  }

  if (response.result.status === 200) {
    // Piece already exists on server
    return
  }

  // Extract upload ID from Location header
  const location = response.result.headers.get('Location')
  const uploadUuid = location?.split('/').pop()
  if (!location || !uploadUuid) {
    throw new LocationHeaderError(location)
  }

  const uploadResponse = await request.put(serviceURLJoin(`pdp/piece/upload/${uploadUuid}`, options.serviceURL), {
    body: options.data as BufferSource,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': options.data.length.toString(),
    },
    timeout: false,
    retry: {
      retries: options.retryCount,
      minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    },
    signal: options.signal,
  })

  if (uploadResponse.error) {
    if (HttpError.is(uploadResponse.error)) {
      throw await UploadPieceError.fromHttpError(uploadResponse.error)
    }
    throw uploadResponse.error
  }
}

export namespace upload {
  export type Events = {
    pieceUploaded: {
      pieceCid: Piece.PieceCID
      dataSet: PdpDataSet
    }
    pieceParked: {
      pieceCid: Piece.PieceCID
      url: string
      dataSet: PdpDataSet
    }
  }
  export type OptionsType = {
    /** The ID of the data set. */
    dataSetId: bigint
    /** The data to upload. */
    data: File[]
    /** The callback to call when an event occurs. */
    onEvent?: <T extends keyof upload.Events>(event: T, data: upload.Events[T]) => void
    /** The signal to abort the SP requests (upload, piece polling and add pieces). */
    signal?: AbortSignal
  }
  export type OutputType = {
    pieceCid: Piece.PieceCID
    url: string
    metadata: { name: string; type: string }
  }
  export type ErrorType =
    | PDPProviderUnavailableError
    | DataSetNotFoundError
    | uploadPiece.ErrorType
    | findPiece.ErrorType
    | addPieces.ErrorType
}

/**
 * Upload multiple pieces to a data set on the PDP API.
 *
 * @param client - The client to use to upload the pieces.
 * @param options - {@link upload.OptionsType}
 * @returns Upload response {@link upload.OutputType}
 * @throws Errors {@link upload.ErrorType}
 */
export async function upload(client: Client<Transport, Chain, Account>, options: upload.OptionsType) {
  const dataSet = await getPdpDataSet(client, {
    dataSetId: options.dataSetId,
  })
  if (!dataSet) {
    throw new DataSetNotFoundError(options.dataSetId)
  }
  if (dataSet.provider == null) {
    throw new PDPProviderUnavailableError(dataSet.providerId)
  }
  const chain = asChain(client.chain)
  const serviceURL = dataSet.provider.pdp.serviceURL
  const read = readModeFromMetadata(dataSet.metadata)

  // Aborted when any file fails, so sibling uploads and polls stop instead of running in the background
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal

  const uploadFile = async (file: File) => {
    const data = new Uint8Array(await file.arrayBuffer())
    const pieceCid = await Piece.calculate(data)
    const url =
      read === 'restricted'
        ? createPieceUrlPDP({ cid: pieceCid.toString(), serviceURL, read })
        : createPieceUrl({
            cid: pieceCid.toString(),
            cdn: dataSet.cdn,
            address: getPayerAddress(client.account),
            chain: chain,
            serviceURL,
          })
    await uploadPiece({
      data,
      pieceCid,
      read,
      serviceURL,
      signal,
    })
    options.onEvent?.('pieceUploaded', { pieceCid, dataSet })

    await findPiece({
      pieceCid,
      serviceURL,
      poll: true,
      signal,
    })

    options.onEvent?.('pieceParked', { pieceCid, url, dataSet })

    return {
      pieceCid,
      url,
      metadata: { name: file.name, type: file.type },
    }
  }

  // Promise.all rejects with the first failure, so the AbortErrors from cancelled siblings are ignored
  const uploadResponses = await Promise.all(
    options.data.map(async (file) => {
      try {
        return await uploadFile(file)
      } catch (error) {
        controller.abort()
        throw error
      }
    })
  )

  const addPiecesResponse = await addPieces(client, {
    serviceURL,
    dataSetId: options.dataSetId,
    pieces: uploadResponses.map((response) => ({
      pieceCid: response.pieceCid,
      metadata: response.metadata,
    })),
    clientDataSetId: dataSet.clientDataSetId,
    signal,
  })

  return { ...addPiecesResponse, pieces: uploadResponses }
}

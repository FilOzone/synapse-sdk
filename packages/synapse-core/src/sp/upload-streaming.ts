import { HttpError, NetworkError, request } from 'iso-web/http'
import {
  FinalizeUploadError,
  InvalidUploadSizeError,
  LocationHeaderError,
  PostPieceError,
  UploadPieceError,
  UploadRedirectError,
} from '../errors/pdp.ts'
import * as Piece from '../piece/index.ts'
import type { PieceCID } from '../piece/piece-cid.ts'
import { RETRY_CONSTANTS, SIZE_CONSTANTS } from '../utils/constants.ts'
import type { PieceRead } from '../utils/metadata.ts'
import { serviceURLJoin } from '../utils/service-url.ts'
import {
  isAsyncIterable,
  isReadableStream,
  isUint8Array,
  readableStreamFromAsyncIterable,
  supportsStreamingFetchBody,
} from '../utils/streams.ts'
import { findPiece } from './find-piece.ts'

/** PUT statuses a provider can use to reject a body of the wrong size (Bad Request, Content Too Large). */
const SIZE_REJECTION_STATUSES = new Set([400, 413])

/**
 * Data accepted by {@link uploadPieceStreaming}.
 *
 * `AsyncIterable<Uint8Array>` covers a Node.js `Readable`, so `fs.createReadStream(path)` can be
 * passed as is.
 */
export type UploadPieceStreamingData =
  | Uint8Array
  | ReadableStream
  | import('node:stream/web').ReadableStream
  | AsyncIterable<Uint8Array>

export namespace uploadPieceStreaming {
  export type OptionsType = {
    /** The service URL of the PDP API. */
    serviceURL: string
    /** The data to upload. */
    data: UploadPieceStreamingData
    /** The size of the data. If defined, it will be used to set the Content-Length header. */
    size?: number
    /** The progress callback. */
    onProgress?: (bytesUploaded: number) => void
    /** The piece CID to upload. */
    pieceCid?: PieceCID
    /**
     * How the piece is read. A `restricted` piece is served only on `/download/{cid}`, to holders of a FOC grant. Curio
     * refuses one that is not a CAR holding a Keysmith-labelled encryption envelope. Use the read mode of the data set
     * it will be added to. Defaults to `public`.
     */
    read?: PieceRead
    /** The signal to abort the request. */
    signal?: AbortSignal
    /** The number of retries. Defaults to 2. */
    retryCount?: number
    /** The delay with exponential backoff between retries in milliseconds. Defaults to {@link RETRY_CONSTANTS.RETRY_DELAY}. */
    retryDelay?: number
    /**
     * Whether to wait for the provider to park the piece before returning. When true, polls
     * {@link findPiece} after finalizing, with the same `signal`. A parked piece can be committed,
     * pulled by other providers, or retrieved. Defaults to false.
     */
    waitForParked?: boolean
  }
  export type OutputType = {
    pieceCid: PieceCID
    size: number
  }

  export type ErrorType =
    | InvalidUploadSizeError
    | PostPieceError
    | FinalizeUploadError
    | LocationHeaderError
    | UploadRedirectError
    | UploadPieceError
    | findPiece.ErrorType
}

/**
 * Upload piece data using the 3-step CommP-last streaming protocol.
 *
 * Protocol:
 * 1. POST /pdp/piece/uploads → get upload session UUID
 * 2. PUT /pdp/piece/uploads/{uuid} → stream data while calculating CommP
 * 3. POST /pdp/piece/uploads/{uuid} → finalize with calculated CommP
 * 4. With `waitForParked`, GET /pdp/piece?pieceCid={pieceCid} until the piece is parked
 *
 * @example
 * ```ts
 * import { createReadStream } from 'node:fs'
 * import * as SP from '@filoz/synapse-core/sp'
 *
 * const { pieceCid, size } = await SP.uploadPieceStreaming({
 *   serviceURL: 'https://pdp.example.com',
 *   data: createReadStream('./file.bin'),
 *   waitForParked: true,
 * })
 * ```
 *
 * @param options - {@link uploadPieceStreaming.OptionsType}
 * @returns PieceCID and size of uploaded data {@link uploadPieceStreaming.OutputType}
 * @throws Errors {@link uploadPieceStreaming.ErrorType}
 */
export async function uploadPieceStreaming(
  options: uploadPieceStreaming.OptionsType
): Promise<uploadPieceStreaming.OutputType> {
  // Before the session is created, so a source that fails at once (such as a missing file) rejects
  // with its own error and never reaches the provider.
  const dataStream = await toReadableStream(options.data, options.signal)

  const size = isUint8Array(options.data) ? options.data.length : options.size
  if (size != null && (size < SIZE_CONSTANTS.MIN_UPLOAD_SIZE || size > SIZE_CONSTANTS.MAX_UPLOAD_SIZE)) {
    const error = new InvalidUploadSizeError(size)
    dataStream.cancel(error).catch(() => undefined)
    throw error
  }

  let uploadUuid: string
  try {
    uploadUuid = await createUploadSession(options)
  } catch (error) {
    // the source is never read, so release it (closes a file stream's handle)
    dataStream.cancel(error).catch(() => undefined)
    throw error
  }

  // Create CommP calculator stream only if PieceCID not provided.
  let pieceCidPromise: Promise<PieceCID> = Promise.resolve(options.pieceCid as PieceCID)
  let pieceCidStream: TransformStream<Uint8Array, Uint8Array> | null = null

  if (options.pieceCid == null) {
    const { transform, result } = Piece.transformStream()
    pieceCidStream = transform
    pieceCidPromise = result
  }

  // Add size tracking and progress reporting
  let bytesUploaded = 0
  let sizeError: InvalidUploadSizeError | undefined
  let trackingController: TransformStreamDefaultController<Uint8Array> | undefined
  const trackingStream = new TransformStream<unknown, Uint8Array>({
    start(controller) {
      trackingController = controller
    },
    transform(chunk, controller) {
      let bytes: Uint8Array | undefined

      if (isUint8Array(chunk)) {
        bytes = chunk
      } else if (ArrayBuffer.isView(chunk)) {
        bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      } else {
        controller.error('Invalid chunk type only Uint8Array and TypedArray are supported')
        return
      }

      bytesUploaded += bytes.length

      if (bytesUploaded > SIZE_CONSTANTS.MAX_UPLOAD_SIZE) {
        sizeError = new InvalidUploadSizeError(bytesUploaded)
        controller.error(sizeError)
        return
      }

      // Report progress if callback provided
      if (options.onProgress) {
        options.onProgress(bytesUploaded)
      }

      controller.enqueue(bytes)
    },
    flush(controller) {
      if (bytesUploaded < SIZE_CONSTANTS.MIN_UPLOAD_SIZE) {
        sizeError = new InvalidUploadSizeError(bytesUploaded)
        controller.error(sizeError)
        return
      }
    },
  })

  // Chain streams: data → tracking → CommP calculation (if needed)
  const bodyStream = pieceCidStream
    ? dataStream.pipeThrough(trackingStream).pipeThrough(pieceCidStream)
    : dataStream.pipeThrough(trackingStream)

  // Determine fetch body: stream it directly when the environment supports
  // ReadableStream as a request body (Chrome, Firefox 162+, Safari 27.3+,
  // Node.js, Deno, Bun), otherwise drain the pipeline into a Blob first
  // (older browsers). Draining still runs the full TransformStream chain so
  // CommP calculation and progress tracking both execute regardless of path.
  let fetchBody: ReadableStream | Blob
  let fetchOptions: { duplex?: 'half'; redirect?: RequestRedirect } = {}
  // PUT /pdp/piece/uploads/{uuid}
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  }

  if (supportsStreamingFetchBody()) {
    fetchBody = bodyStream
    // 'follow' buffers the whole streamed body for a possible replay
    fetchOptions = { duplex: 'half', redirect: 'error' }
    // Length on a ReadableStream body is conveyed via chunked encoding.
  } else {
    const chunks: Uint8Array[] = []
    let totalSize = 0
    const reader = bodyStream.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      totalSize += value.length
    }
    fetchBody = new Blob(chunks as BlobPart[])
    headers['Content-Length'] = (size ?? totalSize).toString()
  }

  const uploadURL = serviceURLJoin(`pdp/piece/uploads/${uploadUuid}`, options.serviceURL)
  const uploadResponse = await request.put(uploadURL, {
    body: fetchBody,
    headers,
    timeout: false, // No timeout for streaming upload
    signal: options.signal,
    ...fetchOptions,
  })

  if (uploadResponse.error) {
    const error = uploadResponse.error
    try {
      if (HttpError.is(error)) {
        // Read the provider's explanation first: the cleanup below also ends the response.
        const httpError = await UploadPieceError.fromHttpError(error)
        // The provider may be rejecting a body that already failed the local size check.
        if (sizeError && SIZE_REJECTION_STATUSES.has(error.response.status)) throw sizeError
        throw httpError
      }
      if (NetworkError.is(error)) {
        const cause = (error.cause as Error)?.cause as Error | undefined
        // The stream can error while fetch reports an unrelated transport failure.
        if (sizeError && (cause == null || cause === sizeError)) throw sizeError

        // undici reports redirect: 'error' as a network error caused by 'unexpected redirect'
        // (pinned by the redirect tests in upload-streaming.node.ts). Browsers raise a generic
        // TypeError instead, so they get the plain NetworkError.
        if (cause?.message === 'unexpected redirect') {
          throw new UploadRedirectError(uploadURL.href, error)
        }
      }
      throw error
    } finally {
      // fetch does not cancel a body it stopped reading (such as on a refused connection), so
      // error the pipe, which cancels the source (closes a file stream's handle). Aborting the
      // pipe instead would wait forever on a chunk that nothing reads. No-op once the body is read.
      trackingController?.error(error)
    }
  }

  if (uploadResponse.result.status !== 204) {
    throw new UploadPieceError(`Expected 204 No Content, got ${uploadResponse.result.status}`)
  }

  // Get PieceCID (either provided or calculated) and finalize.
  const pieceCid = await pieceCidPromise

  // POST /pdp/piece/uploads/{uuid} with PieceCID
  const finalizeResponse = await request.post(serviceURLJoin(`pdp/piece/uploads/${uploadUuid}`, options.serviceURL), {
    json: {
      pieceCid: pieceCid.toString(),
      // Curio serves a public piece on /public as soon as it arrives, before commit.
      read: options.read ?? 'public',
    },
    timeout: RETRY_CONSTANTS.TIMEOUT,
    retry: {
      methods: ['post'],
      retries: options.retryCount,
      minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    },
    signal: options.signal,
  })

  if (finalizeResponse.error) {
    if (HttpError.is(finalizeResponse.error)) {
      throw await FinalizeUploadError.fromHttpError(finalizeResponse.error)
    }
    throw finalizeResponse.error
  }

  if (finalizeResponse.result.status !== 200) {
    throw new FinalizeUploadError(`Expected 200 OK for finalization, got ${finalizeResponse.result.status}`)
  }

  if (options.waitForParked) {
    await findPiece({
      serviceURL: options.serviceURL,
      pieceCid,
      poll: true,
      signal: options.signal,
    })
  }

  return {
    pieceCid,
    size: bytesUploaded,
  }
}

/** POST /pdp/piece/uploads and return the session UUID from the Location header. */
async function createUploadSession(options: uploadPieceStreaming.OptionsType): Promise<string> {
  // Create upload session (POST /pdp/piece/uploads)
  const createResponse = await request.post(serviceURLJoin('pdp/piece/uploads', options.serviceURL), {
    timeout: RETRY_CONSTANTS.TIMEOUT,
    retry: {
      methods: ['post'],
      retries: options.retryCount,
      minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    },
    signal: options.signal,
  })

  if (createResponse.error) {
    if (HttpError.is(createResponse.error)) {
      throw await PostPieceError.fromHttpError(createResponse.error)
    }
    throw createResponse.error
  }

  if (createResponse.result.status !== 201) {
    throw new PostPieceError(`Expected 201 Created, got ${createResponse.result.status}`)
  }

  // Extract UUID from Location header: /pdp/piece/uploads/{uuid}
  const location = createResponse.result.headers.get('Location')
  if (!location) {
    throw new LocationHeaderError('Upload session created but Location header missing')
  }

  const locationMatch = location.match(/\/pdp\/piece\/uploads\/([a-fA-F0-9-]+)/)
  if (!locationMatch) {
    throw new LocationHeaderError(`Invalid Location header format: ${location}`)
  }

  return locationMatch[1] as string
}

async function toReadableStream(data: UploadPieceStreamingData, signal?: AbortSignal): Promise<ReadableStream> {
  if (isUint8Array(data)) {
    return new Blob([data as Uint8Array<ArrayBuffer>]).stream()
  }
  // ReadableStream types dont match between browsers and Node.js. Checked before AsyncIterable,
  // because ReadableStream is async iterable in some environments.
  if (isReadableStream(data)) {
    return data as ReadableStream
  }
  if (isAsyncIterable(data)) {
    return await readableStreamFromAsyncIterable(data, signal)
  }
  throw new TypeError('Upload data must be a Uint8Array, ReadableStream, or AsyncIterable<Uint8Array>')
}

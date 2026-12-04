import { HttpError, type RequestErrors, request } from 'iso-web/http'
import type { MaybeResult, RetryOptions } from 'iso-web/types'
import type { Account, Address, Chain, Client, Hex, Transport } from 'viem'
import { asChain } from '../chains.ts'
import { PullError } from '../errors/pull.ts'
import type { PieceCID } from '../piece/piece-cid.ts'
import { signAddPieces } from '../typed-data/sign-add-pieces.ts'
import { signCreateDataSetAndAddPieces } from '../typed-data/sign-create-dataset-add-pieces.ts'
import type { MetadataEntry } from '../typed-data/type-definitions.ts'
import { throwIfAborted } from '../utils/abort.ts'
import { RETRY_CONSTANTS } from '../utils/constants.ts'
import { type DroppedPiece, dedupePieces } from '../utils/dedupe-pieces.ts'
import { datasetMetadataObjectToEntry, type MetadataObject, pieceMetadataObjectToEntry } from '../utils/metadata.ts'
import { redactPullGrants } from '../utils/piece-url.ts'
import { randU256 } from '../utils/rand.ts'
import { serviceURLJoin } from '../utils/service-url.ts'

// =============================================================================
// SP-to-SP Piece Pull Operations
// =============================================================================

export namespace pullPiecesApiRequest {
  /**
   * Status of a pull operation or individual piece.
   *
   * Status progression:
   * - `pending`: Piece is queued but download hasn't started
   * - `inProgress`: Download task is actively running (first attempt)
   * - `retrying`: Download task is running after one or more failures
   * - `complete`: Piece successfully downloaded and verified
   * - `failed`: Piece permanently failed after exhausting retries
   *
   * Overall response status stays `retrying`, `inProgress` or `pending` (in that order) while any piece is still
   * running. Once every piece is `complete` or `failed`, it is `failed` only when every piece failed, otherwise
   * `complete`, so an overall `complete` can include failed pieces: check each piece's status. Older Curio versions
   * reported the worst piece status instead (`failed` as soon as any piece failed).
   */
  export type PullStatus = 'pending' | 'inProgress' | 'retrying' | 'complete' | 'failed'

  /**
   * Input piece for a pull request.
   */
  export type PullPieceInput = {
    /** PieceCIDv2 format (encodes both CommP and raw size) */
    pieceCid: string
    /** HTTPS URL to pull the piece from (must end in /piece/{pieceCid}) */
    sourceUrl: string
  }

  /**
   * Status of a single piece in a pull response.
   */
  export type PullPieceStatus = {
    /** PieceCIDv2 of the piece */
    pieceCid: string
    /** Current status of this piece */
    status: PullStatus
  }

  /**
   * Options for pulling pieces from external SPs.
   */
  export type OptionsType = {
    /** The service URL of the PDP API. */
    serviceURL: string
    /** The record keeper contract address (e.g., FWSS). */
    recordKeeper: Address
    /** EIP-712 signed extraData for authorization. */
    extraData: Hex
    /** Optional target dataset ID (omit or 0n to create new). */
    dataSetId?: bigint
    /** Pieces to pull with their source URLs. */
    pieces: PullPieceInput[]
    /** Optional AbortSignal to cancel the request. */
    signal?: AbortSignal
    /** The number of retries. Defaults to 2. */
    retryCount?: number
    /** The delay with exponential backoff between retries in milliseconds. Defaults to {@link RETRY_CONSTANTS.RETRY_DELAY}. */
    retryDelay?: number
  }

  export type ReturnType = {
    /** Overall status. Can be `complete` while some pieces failed; see {@link PullStatus}. */
    status: PullStatus
    /** Per-piece status */
    pieces: PullPieceStatus[]
  }

  export type ErrorType = PullError | RequestErrors

  export type RequestBody = {
    extraData: Hex
    recordKeeper: Address
    pieces: PullPieceInput[]
    dataSetId?: number
  }
}

/**
 * Build the JSON request body for a pull request.
 */
function buildPullRequestBody(options: pullPiecesApiRequest.OptionsType): pullPiecesApiRequest.RequestBody {
  const body: pullPiecesApiRequest.RequestBody = {
    extraData: options.extraData,
    recordKeeper: options.recordKeeper,
    pieces: options.pieces,
  }

  // Only include dataSetId if specified and non-zero
  if (options.dataSetId != null && options.dataSetId > 0n) {
    body.dataSetId = Number(options.dataSetId)
  }

  return body
}

/**
 * Turn a pull endpoint response into its JSON body, or throw: an HTTP error becomes a {@link PullError} with the SP's
 * response text, HTTP `status` and the `HttpError` as `cause`. Curio can echo a source URL in an error, so any FOC grant
 * in the text is removed first.
 */
async function parsePullResponse(
  response: MaybeResult<Response, RequestErrors>
): Promise<pullPiecesApiRequest.ReturnType> {
  if (response.error) {
    if (HttpError.is(response.error)) {
      const { status } = response.error.response
      const body = redactPullGrants(await response.error.response.text().catch(() => ''))
      throw new PullError(body || `HTTP ${status}`, { cause: response.error, status })
    }
    throw response.error
  }
  return (await response.result.json()) as pullPiecesApiRequest.ReturnType
}

/**
 * A `fetch` that sends a newly built pull request body on each attempt until the SP accepts one, then resends that
 * body. Lazy sources carry grants that expire, so a retry after a 429 or 5xx needs new ones. Once the SP has accepted
 * the pull it keys it by `extraData` and ignores new source URLs, so status polls reuse the accepted body.
 */
function freshBodyFetch(build: () => Promise<string>): typeof fetch {
  let accepted: string | undefined
  return async (input, init) => {
    const request = new Request(input, init)
    const body = accepted ?? (await build())
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      body,
    })
    if (response.ok) {
      accepted = body
    }
    return response
  }
}

/**
 * Initiate a piece pull request or get status of an existing one.
 *
 * POST /pdp/piece/pull
 *
 * This endpoint is idempotent - calling with the same extraData returns
 * the status of the existing pull rather than creating duplicates.
 * This allows safe retries and status polling using the same request.
 *
 * @param options - {@link pullPiecesApiRequest.OptionsType}
 * @returns The current status of the pull operation. {@link pullPiecesApiRequest.ReturnType}
 * @throws Errors {@link pullPiecesApiRequest.ErrorType}
 */
export async function pullPiecesApiRequest(
  options: pullPiecesApiRequest.OptionsType
): Promise<pullPiecesApiRequest.ReturnType> {
  const response = await request.post(serviceURLJoin('pdp/piece/pull', options.serviceURL), {
    json: buildPullRequestBody(options),
    timeout: RETRY_CONSTANTS.TIMEOUT,
    retry: {
      methods: ['post'],
      retries: options.retryCount,
      minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    },
    signal: options.signal,
  })
  return parsePullResponse(response)
}

/**
 * Options for waiting until a pull finishes, shared by {@link waitForPullPiecesApiRequest} and {@link waitForPullPieces}.
 */
export type PullWaitOptions = {
  /** Total time in milliseconds to wait for the pull to finish. Defaults to {@link RETRY_CONSTANTS.PULL_TIMEOUT} (2 hours). */
  timeout?: number
  /**
   * The number of retries for errors other than 429. Defaults to 2. A 429 (the SP's pull queue is full) waits for
   * `Retry-After` and retries until `timeout`, and fails right away when `Retry-After` is longer than the time left.
   */
  retryCount?: number
  /** The delay with exponential backoff between retries in milliseconds. Defaults to {@link RETRY_CONSTANTS.RETRY_DELAY}. */
  retryDelay?: number
  /** The poll interval in milliseconds. Defaults to {@link RETRY_CONSTANTS.POLL_INTERVAL}. */
  pollInterval?: number
}

export namespace waitForPullPiecesApiRequest {
  /**
   * Options for polling pull status.
   */
  export type OptionsType = Omit<pullPiecesApiRequest.OptionsType, 'pieces'> &
    PullWaitOptions & {
      /**
       * Pieces to pull with their source URLs, or a function that returns them. The function is called for each
       * request the SP has not yet accepted (the first, and retries after a 429 or 5xx), never for status polls: use it
       * for source URLs that carry a short-lived grant.
       */
      pieces: pullPiecesApiRequest.PullPieceInput[] | (() => Promise<pullPiecesApiRequest.PullPieceInput[]>)
      /** Callback invoked on each poll with current status. */
      onStatus?: (response: pullPiecesApiRequest.ReturnType) => void
    }

  export type ReturnType = pullPiecesApiRequest.ReturnType

  export type ErrorType = pullPiecesApiRequest.ErrorType
}

function isSettled(status: pullPiecesApiRequest.PullStatus): boolean {
  return status === 'complete' || status === 'failed'
}

/**
 * Retry options for the pull wait.
 *
 * Curio answers a new pull with 429 and `Retry-After` while its pull queue is full. Those retries wait for
 * `Retry-After` and do not count against `retryCount`, so a full queue only ends the wait at `timeout` (or right
 * away when `Retry-After` is longer than the time left). Other retryable errors are retried up to `retryCount` times.
 */
function pullWaitRetryOptions(options: PullWaitOptions): RetryOptions {
  const retryCount = options.retryCount ?? 2
  let failures = 0
  return {
    methods: ['post'],
    retries: Number.POSITIVE_INFINITY,
    minTimeout: options.retryDelay ?? RETRY_CONSTANTS.RETRY_DELAY,
    // Bound the backoff, which keeps growing across 429s that come without `Retry-After`.
    maxTimeout: RETRY_CONSTANTS.POLL_INTERVAL,
    shouldRetry: ({ error, defaultShouldRetry }) => {
      if (!defaultShouldRetry) {
        return false
      }
      if (HttpError.is(error) && error.code === 429) {
        return true
      }
      failures++
      return failures <= retryCount
    },
  }
}

/**
 * Wait for pull pieces completion API request.
 *
 * Repeatedly calls the pull endpoint until every piece is `complete` or `failed`.
 * Since the endpoint is idempotent, this effectively polls for status updates.
 *
 * @param options - {@link waitForPullPiecesApiRequest.OptionsType}
 * @returns The final status once every piece is complete or failed. {@link waitForPullPiecesApiRequest.ReturnType}
 * @throws Errors {@link waitForPullPiecesApiRequest.ErrorType}
 */
export async function waitForPullPiecesApiRequest(
  options: waitForPullPiecesApiRequest.OptionsType
): Promise<waitForPullPiecesApiRequest.ReturnType> {
  const url = serviceURLJoin('pdp/piece/pull', options.serviceURL)
  const { pieces } = options
  // With lazy pieces `json` is only a placeholder the fetch replaces, so no grant reaches the `HttpError`'s options.
  const fresh =
    typeof pieces === 'function'
      ? freshBodyFetch(async () => JSON.stringify(buildPullRequestBody({ ...options, pieces: await pieces() })))
      : undefined

  const response = await request.post(url, {
    json: buildPullRequestBody({ ...options, pieces: typeof pieces === 'function' ? [] : pieces }),
    ...(fresh && { fetch: fresh }),
    retry: pullWaitRetryOptions(options),
    poll: {
      limit: RETRY_CONSTANTS.POLL_LIMIT,
      interval: options.pollInterval ?? RETRY_CONSTANTS.POLL_INTERVAL,
      statusCodes: [202, 200], // 202 is processing, 200 is success
      shouldPoll: async (ctx) => {
        const data = (await ctx.response.clone().json()) as pullPiecesApiRequest.ReturnType
        // Invoke status callback if provided
        if (options.onStatus) {
          options.onStatus(data)
        }
        // Go by each piece, not the overall status, which older Curio versions report as `failed` while
        // other pieces are still pulling. No pieces yet means the SP has not started.
        return data.pieces.length === 0 || !data.pieces.every((piece) => isSettled(piece.status))
      },
    },
    timeout: options.timeout ?? RETRY_CONSTANTS.PULL_TIMEOUT,
    signal: options.signal,
  })
  return parsePullResponse(response)
}

/**
 * Where to pull a piece from: a URL, or a function that returns one when the request is sent.
 *
 * Use a function for a URL that carries a short-lived FOC grant (see `pieceUrlWithGrant`). It is called after the
 * pull is signed, one piece at a time, and again only for requests the SP did not accept (after a 429 or 5xx), never
 * for status polls.
 */
export type PullSourceUrl = string | (() => Promise<string>)

/**
 * Input piece for a pull request with typed PieceCID.
 */
export type PullPieceInput = {
  /** PieceCID for the piece */
  pieceCid: PieceCID
  /** HTTPS URL to pull the piece from (`/public/{pieceCid}`, or `/download/{pieceCid}` with a grant) */
  sourceUrl: PullSourceUrl
  /** Optional metadata for the piece */
  metadata?: MetadataObject
}

/**
 * Base options for pulling pieces.
 */
export type BasePullPiecesOptions = {
  /** The service URL of the PDP API. */
  serviceURL: string
  /** Pieces to pull with their source URLs. */
  pieces: PullPieceInput[]
  /** Optional nonce for the add pieces signature. Ignored when extraData is provided. */
  nonce?: bigint
  /** The address of the record keeper. If not provided, the default is the Warm Storage contract address. */
  recordKeeper?: Address
  /** Optional AbortSignal to cancel the request. */
  signal?: AbortSignal
  /**
   * Pre-built signed extraData. When provided, skips internal EIP-712 signing.
   * With `dedupe: true` it must be signed over the deduped pieces.
   */
  extraData?: Hex
  /**
   * Remove inputs whose PieceCID already appeared earlier in `pieces` before signing and pulling.
   * The first input wins. Removed inputs still get a result that shares the kept input's status,
   * and are listed in the result's `dropped`. Defaults to false.
   */
  dedupe?: boolean
}

/**
 * Status of one input piece, matched back to its position in the `pieces` input.
 */
export type PullPieceResult = pullPiecesApiRequest.PullPieceStatus & {
  /** Index of this piece in the `pieces` input array. */
  index: number
}

/**
 * Options for pulling pieces into an existing data set.
 */
export type PullToExistingDataSetOptions = BasePullPiecesOptions & {
  /** The ID of the existing data set to add pieces to. */
  dataSetId: bigint
  /** The client data set ID (used for signing). */
  clientDataSetId: bigint
}

/**
 * Options for creating a new data set and pulling pieces into it.
 */
export type PullToNewDataSetOptions = BasePullPiecesOptions & {
  /** Omit or set to 0n to create a new data set. */
  dataSetId?: undefined | 0n
  /** The client data set ID. Must be unique for each data set. If not provided, a random value is generated. */
  clientDataSetId?: bigint
  /** The address that will receive payments (service provider). Required for new data sets. */
  payee: Address
  /**
   * The address that will pay for the storage (client). If not provided, the default is the root address
   * for a session key client, otherwise the client address.
   */
  payer?: Address
  /** Whether the data set should use CDN. */
  cdn?: boolean
  /** The metadata for the data set. */
  metadata?: MetadataObject
}

export namespace pullPieces {
  /**
   * Options for pulling pieces from external SPs.
   * Use dataSetId > 0n to add to an existing data set, or omit/0n to create a new one.
   */
  export type OptionsType = PullToExistingDataSetOptions | PullToNewDataSetOptions

  export type ReturnType = {
    /** Overall status reported by the SP. Can be `complete` while some pieces failed; see {@link pullPiecesApiRequest.PullStatus}. */
    status: pullPiecesApiRequest.PullStatus
    /** One entry per input piece, in input order. Inputs with the same PieceCID share its status. */
    pieces: PullPieceResult[]
    /** With `dedupe: true`, the inputs not sent to the SP because an earlier input had the same PieceCID. */
    dropped?: DroppedPiece[]
  }

  export type ErrorType =
    | pullPiecesApiRequest.ErrorType
    | signAddPieces.ErrorType
    | signCreateDataSetAndAddPieces.ErrorType
}

/**
 * Check if options are for adding to an existing data set.
 */
function isExistingDataSet(options: pullPieces.OptionsType): options is PullToExistingDataSetOptions {
  return options.dataSetId != null && options.dataSetId > 0n
}

/**
 * Convert PullPieceInput to signing input format.
 */
function toSigningPieces(pieces: PullPieceInput[]): { pieceCid: PieceCID; metadata?: MetadataEntry[] }[] {
  return pieces.map((piece) => ({
    pieceCid: piece.pieceCid,
    metadata: pieceMetadataObjectToEntry(piece.metadata),
  }))
}

type ApiPieces = waitForPullPiecesApiRequest.OptionsType['pieces']

/**
 * Convert PullPieceInput to SP pull input format: an array when every source is a URL, otherwise a function that
 * resolves the sources in order, one at a time.
 */
function toPullPieces(pieces: PullPieceInput[]): ApiPieces {
  if (pieces.every((piece) => typeof piece.sourceUrl === 'string')) {
    return pieces.map((piece) => ({ pieceCid: piece.pieceCid.toString(), sourceUrl: piece.sourceUrl as string }))
  }
  return async () => {
    const resolved: pullPiecesApiRequest.PullPieceInput[] = []
    for (const piece of pieces) {
      const { sourceUrl } = piece
      resolved.push({
        pieceCid: piece.pieceCid.toString(),
        sourceUrl: typeof sourceUrl === 'string' ? sourceUrl : await sourceUrl(),
      })
    }
    return resolved
  }
}

/**
 * Apply the `dedupe` option. Returns the options to sign and send, and the removed inputs.
 */
function dedupePullOptions<T extends pullPieces.OptionsType>(options: T): { options: T; dropped?: DroppedPiece[] } {
  if (!options.dedupe) {
    return { options }
  }
  const { pieces, dropped } = dedupePieces(options.pieces)
  return { options: { ...options, pieces }, dropped }
}

/**
 * Map the SP response back onto the caller's inputs: one result per input, in input order.
 *
 * The SP may return pieces in any order and reports each PieceCID once, so results are
 * matched by PieceCID. A piece missing from the response is `failed` once the SP has
 * finished, and `pending` until then. Finished means a terminal overall status and every
 * reported piece `complete` or `failed`: older Curio versions report an overall `failed`
 * while other pieces are still pulling, and an empty piece list has no piece statuses.
 */
function toPullResult(
  inputs: PullPieceInput[],
  response: pullPiecesApiRequest.ReturnType,
  dropped?: DroppedPiece[]
): pullPieces.ReturnType {
  const statusByCid = new Map(response.pieces.map((piece) => [piece.pieceCid, piece.status]))
  const finished = isSettled(response.status) && response.pieces.every((piece) => isSettled(piece.status))
  const missing = finished ? 'failed' : 'pending'
  const pieces = inputs.map((input, index) => {
    const pieceCid = input.pieceCid.toString()
    return { pieceCid, status: statusByCid.get(pieceCid) ?? missing, index }
  })
  return dropped ? { status: response.status, pieces, dropped } : { status: response.status, pieces }
}

/**
 * Sign extraData for a pull operation when not pre-built by the caller.
 */
async function signPullExtraData(
  client: Client<Transport, Chain, Account>,
  options: pullPieces.OptionsType
): Promise<Hex> {
  if (isExistingDataSet(options)) {
    return signAddPieces(client, {
      clientDataSetId: options.clientDataSetId,
      nonce: options.nonce,
      pieces: toSigningPieces(options.pieces),
    })
  }
  return signCreateDataSetAndAddPieces(client, {
    clientDataSetId: options.clientDataSetId ?? randU256(),
    payee: options.payee,
    payer: options.payer,
    metadata: datasetMetadataObjectToEntry(options.metadata, {
      cdn: options.cdn ?? false,
    }),
    nonce: options.nonce,
    pieces: toSigningPieces(options.pieces),
  })
}

/**
 * Resolve the common SP-level options from high-level pull options.
 * Signs extraData if not pre-built by the caller.
 * Throws AbortError before signing if the signal has already been aborted, so an
 * aborted call never triggers a wallet prompt.
 */
async function resolvePullParams(
  client: Client<Transport, Chain, Account>,
  options: pullPieces.OptionsType
): Promise<Omit<pullPiecesApiRequest.OptionsType, 'pieces'> & { pieces: ApiPieces }> {
  throwIfAborted(options.signal)
  const chain = asChain(client.chain)
  return {
    serviceURL: options.serviceURL,
    recordKeeper: options.recordKeeper ?? chain.contracts.fwss.address,
    extraData: options.extraData ?? (await signPullExtraData(client, options)),
    dataSetId: isExistingDataSet(options) ? options.dataSetId : undefined,
    pieces: toPullPieces(options.pieces),
    signal: options.signal,
  }
}

/**
 * Pull pieces from external storage providers into a data set.
 *
 * Handles EIP-712 signing for authorization and calls the
 * Curio POST /pdp/piece/pull endpoint. Curio verifies the client can pay
 * by running an estimateGas on the resulting contract call.
 *
 * The endpoint is idempotent - calling with the same extraData returns
 * the status of the existing request rather than creating duplicates.
 *
 * @param client - The viem client with account for signing.
 * @param options - {@link pullPieces.OptionsType}
 * @returns The current status of the pull operation. {@link pullPieces.ReturnType}
 * @throws Errors {@link pullPieces.ErrorType}
 */
export async function pullPieces(
  client: Client<Transport, Chain, Account>,
  options: pullPieces.OptionsType
): Promise<pullPieces.ReturnType> {
  const deduped = dedupePullOptions(options)
  const params = await resolvePullParams(client, deduped.options)
  // One request, so lazy sources are resolved once. `waitForPullPieces` refreshes them on retries.
  const pieces = typeof params.pieces === 'function' ? await params.pieces() : params.pieces
  const response = await pullPiecesApiRequest({ ...params, pieces })
  return toPullResult(options.pieces, response, deduped.dropped)
}

export namespace waitForPullPieces {
  /**
   * Options for waiting for pull pieces completion.
   */
  export type OptionsType = pullPieces.OptionsType &
    PullWaitOptions & {
      /** Callback invoked on each poll with current status. */
      onStatus?: (response: pullPieces.ReturnType) => void
    }

  export type ReturnType = pullPieces.ReturnType

  export type ErrorType = pullPieces.ErrorType
}

/**
 * Wait for pull pieces completion.
 *
 * Repeatedly calls the pull endpoint until every piece is `complete` or `failed`.
 * Since the endpoint is idempotent, this effectively polls for status updates.
 *
 * @param client - The viem client with account for signing.
 * @param options - {@link waitForPullPieces.OptionsType}
 * @returns The final status once every piece is complete or failed. {@link waitForPullPieces.ReturnType}
 * @throws Errors {@link waitForPullPieces.ErrorType}
 */
export async function waitForPullPieces(
  client: Client<Transport, Chain, Account>,
  options: waitForPullPieces.OptionsType
): Promise<waitForPullPieces.ReturnType> {
  const deduped = dedupePullOptions(options)
  const params = await resolvePullParams(client, deduped.options)
  const { onStatus } = options
  const response = await waitForPullPiecesApiRequest({
    ...params,
    onStatus: onStatus ? (response) => onStatus(toPullResult(options.pieces, response, deduped.dropped)) : undefined,
    timeout: options.timeout,
    pollInterval: options.pollInterval,
    retryCount: options.retryCount,
    retryDelay: options.retryDelay,
  })
  return toPullResult(options.pieces, response, deduped.dropped)
}

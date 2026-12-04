/**
 * Synapse SDK Type Definitions
 *
 * This file contains type aliases, option objects, and data structures
 * used throughout the SDK. Concrete classes are defined in their own files.
 */

import type { FilecoinChain } from '@filoz/synapse-core/chains'
import type { PieceCID } from '@filoz/synapse-core/piece'
import type { Permission, SessionKey, SessionKeyAccount } from '@filoz/synapse-core/session-key'
import type { Commit, PieceBatcherWait, pullPiecesApiRequest } from '@filoz/synapse-core/sp'
import type { PDPProvider } from '@filoz/synapse-core/sp-registry'
import type { DroppedPiece, MetadataObject } from '@filoz/synapse-core/utils'
import type { getPriceList, getUploadCosts } from '@filoz/synapse-core/warm-storage'
import type { Account, Address, Chain, Client, Hash, Hex, Transport } from 'viem'
import type { Synapse } from './synapse.ts'
import type { WarmStorageService } from './warm-storage/service.ts'

// Re-export PieceCID, PDPProvider, and PullStatus types
export type { PDPProvider, PieceBatcherWait, PieceCID }
export type PullStatus = pullPiecesApiRequest.PullStatus
export type PrivateKey = string
export type TokenAmount = bigint
export type DataSetId = bigint
export type ServiceProvider = Address

export type { RailInfo } from '@filoz/synapse-core/pay'
export type { MetadataEntry, MetadataObject } from '@filoz/synapse-core/utils'

// Re-export upload cost types from synapse-core
export type { getPriceList, getUploadCosts }

/** Alias for the upload costs return type */
export type UploadCosts = getUploadCosts.OutputType
/** Alias for the upload costs options type */
export type GetUploadCostsOptions = getUploadCosts.OptionsType

/**
 * Options for the fund() method on PaymentsService.
 * Re-exported from synapse-core.
 */
export type FundOptions = import('@filoz/synapse-core/pay').fund.OptionsType

/**
 * Options for the prepare() method on StorageManager
 */
export interface PrepareOptions {
  /** StorageContext(s) to prepare for upload. */
  context?: import('./storage/context.ts').StorageContext | import('./storage/context.ts').StorageContext[]
  /** Exact raw payload size of every piece planned per context; multi-piece fee estimates are conservative. */
  pieceSizes: readonly bigint[]
  /** Extra runway in epochs beyond the required lockup. */
  extraRunwayEpochs?: bigint
  /** Safety margin in epochs. Default: 5n */
  bufferEpochs?: bigint
  /**
   * Aggregate costs precomputed for the exact contexts and piece sizes being prepared.
   * Use `calculateMultiContextCosts()` when preparing multiple contexts; `getUploadCosts()`
   * only calculates one context. Supplying this value skips internal cost calculation.
   */
  costs?: UploadCosts
}

/**
 * Result of the prepare() method on StorageManager
 */
export interface PrepareResult {
  /** The cost breakdown (either passed in or freshly computed). */
  costs: UploadCosts
  /** The single transaction to execute, or null if already ready. */
  transaction: {
    /** Amount to deposit into the payments contract. 0n when only approval is needed. */
    depositAmount: bigint
    /** Whether this transaction includes FWSS operator approval. */
    includesApproval: boolean
    /** Execute the transaction, wait for confirmation, and return the hash + receipt. */
    execute: (options?: {
      onHash?: (hash: Hash) => void
    }) => Promise<{ hash: Hash; receipt: import('viem').TransactionReceipt | null }>
  } | null
}

/**
 * Supported Filecoin network types
 */
export type FilecoinNetworkType = 'mainnet' | 'calibration' | 'devnet'

/** Configuration for automatic addPieces batching. */
export interface PieceBatchingOptions {
  /** Defaults to `{ kind: 'delay', ms: 0 }`. */
  wait?: PieceBatcherWait
}

/**
 * Token identifier for balance queries
 */
export type TokenIdentifier = 'USDFC' | string

/**
 * Options for initializing the Synapse instance
 */
export interface SynapseOptions {
  /**
   * Viem transport
   *
   * @see https://viem.sh/docs/clients/intro#transports
   */
  transport?: Transport

  /**
   * Filecoin chain
   *
   */
  chain?: FilecoinChain

  /**
   * Viem account
   *
   * @see https://viem.sh/docs/accounts/jsonRpc
   * @see https://viem.sh/docs/accounts/local
   */
  account: Account | Address

  sessionKey?: SessionKey<'Secp256k1'>

  /**
   * The set of session key permissions `Synapse.create` validates as authorized and unexpired.
   *
   * Defaults to `SessionKey.DefaultFwssPermissions` (all four FWSS permissions:
   * `CreateDataSet`, `AddPieces`, `SchedulePieceRemovals`, `TerminateService`), which matches
   * the operations exposed by the high-level Synapse class.
   *
   * Pass a narrower array (e.g. `[CreateDataSetPermission, AddPiecesPermission]`) to keep
   * least-privilege session keys on the `Synapse.create` happy path when the app only exercises
   * a subset of the SDK surface. Operations whose permissions are not listed here will revert
   * on-chain if attempted; the SDK does not enforce per-operation checks.
   *
   * Only meaningful together with `sessionKey`.
   */
  requiredPermissions?: Permission[]

  /** Whether to use CDN for retrievals (default: false) */
  withCDN?: boolean

  /** Automatic addPieces batching. Enabled by default; pass `false` to disable. */
  pieceBatching?: false | PieceBatchingOptions

  /**
   * Application identifier for namespace isolation. When set to a non-empty string, datasets
   * are tagged with this value and only datasets with a matching source are reused. Set to
   * `null` to explicitly opt out.
   */
  source: string | null
}

export interface SynapseFromClientOptions {
  /**
   * Viem wallet client
   *
   * @see https://viem.sh/docs/clients/wallet#optional-hoist-the-account
   */
  client: Client<Transport, Chain, Account>

  /**
   * Viem public client for read operations
   */
  readClient?: Client<Transport, Chain>

  // Advanced Configuration
  sessionClient?: Client<Transport, Chain, SessionKeyAccount<'Secp256k1'>>

  /** Whether to use CDN for retrievals (default: false) */
  withCDN?: boolean

  /** Automatic addPieces batching. Enabled by default; pass `false` to disable. */
  pieceBatching?: false | PieceBatchingOptions

  /**
   * Application identifier for namespace isolation. When set to a non-empty string, datasets
   * are tagged with this value and only datasets with a matching source are reused. Set to
   * `null` to explicitly opt out.
   */
  source: string | null
}

/**
 * Storage service options
 */
export interface StorageOptions {
  /** Existing data set ID to use (optional) */
  dataSetId?: DataSetId
  /** Preferred service provider (optional) */
  serviceProvider?: ServiceProvider
}

/**
 * Upload task tracking
 */
export interface UploadTask {
  /** Get the PieceCID (Piece CID) once calculated */
  pieceCid: () => Promise<PieceCID>
  /** Get the service provider once data is stored */
  store: () => Promise<ServiceProvider>
  /** Wait for the entire upload process to complete, returns transaction hash */
  done: () => Promise<string>
}

/**
 * Download options
 */
export type DownloadOptions = {
  withCDN?: boolean
  pieceCid: string | PieceCID
  /** Signal to abort provider discovery and the download. */
  signal?: AbortSignal
}

/**
 * Streaming download options
 */
export type DownloadStreamOptions = DownloadOptions & {
  /**
   * Whether to validate the PieceCID of the streamed bytes. Defaults to `true`.
   * When enabled, the stream errors after the last chunk if the PieceCID doesn't match.
   */
  validate?: boolean
}

export interface PieceFetchOptions {
  pieceCid: PieceCID // Internal interface uses PieceCID type for validation
  client: Address
  providerAddress?: Address // Restrict to specific provider
  withCDN?: boolean // Enable CDN retrieval attempts
  signal?: AbortSignal // Optional AbortSignal for request cancellation
}

/**
 * PieceRetriever interface for fetching pieces from various sources
 * Returns standard Web API Response objects for flexibility
 */
export interface PieceRetriever {
  /**
   * Fetch a piece from available sources
   * @param options - Retrieval parameters
   * @param options.pieceCid - The PieceCID identifier of the piece (validated internally)
   * @param options.client - The client address requesting the piece
   * @param options.providerAddress - Restrict retrieval to a specific provider
   * @param options.withCDN - Enable CDN retrieval attempts
   * @param options.signal - Optional AbortSignal for request cancellation
   * @returns A Response object that can be processed for the piece data
   */
  fetchPiece: (options: PieceFetchOptions) => Promise<Response>
}

/**
 * Data set information returned from Warm Storage contract
 */
export interface DataSetInfo {
  /** ID of the PDP payment rail */
  pdpRailId: bigint
  /** For CDN add-on: ID of the cache miss payment rail */
  cacheMissRailId: bigint
  /** For CDN add-on: ID of the CDN payment rail */
  cdnRailId: bigint
  /** Address paying for storage */
  payer: Address
  /** SP's beneficiary address */
  payee: Address
  /** Service provider address (operator) */
  serviceProvider: Address
  /** Commission rate in basis points (dynamic based on CDN usage) */
  commissionBps: bigint
  /** Client's sequential dataset ID within this Warm Storage contract */
  clientDataSetId: bigint
  /** Epoch when PDP payments end (0 if not terminated) */
  pdpEndEpoch: bigint
  /** Provider ID from the ServiceProviderRegistry */
  providerId: bigint
  /** One-time operation fees waiting to be flushed from the lifecycle reserve. */
  pendingOneTimePayments: bigint
  /** Current fixed lifecycle reserve balance mirrored from the PDP payment rail. */
  lifecycleReserveBalance: bigint
  // Legacy alias for backward compatibility
  paymentEndEpoch?: bigint
  /** PDP Data Set ID */
  dataSetId: bigint
}

/**
 * Enhanced data set information with chain details and clear ID separation
 */
export interface EnhancedDataSetInfo extends DataSetInfo {
  /** PDPVerifier global data set ID */
  pdpVerifierDataSetId: bigint
  /** Whether the data set contains at least one active piece (non-zero leaf count). */
  hasActivePieces: boolean
  /** Whether the data set is live on-chain */
  isLive: boolean
  /** Whether this data set is managed by the current Warm Storage contract */
  isManaged: boolean
  /** Whether the data set is using CDN (cdnRailId > 0 and withCDN metadata key present) */
  withCDN: boolean
  /** Metadata associated with this data set (key-value pairs) */
  metadata: Record<string, string>
}

/**
 * Settlement result from settling a payment rail
 */
export interface SettlementResult {
  /** Total amount that was settled */
  totalSettledAmount: bigint
  /** Net amount sent to payee after commission */
  totalNetPayeeAmount: bigint
  /** Commission amount for operator */
  totalOperatorCommission: bigint
  /** Payments contract network fee */
  totalNetworkFee: bigint
  /** Final epoch that was settled */
  finalSettledEpoch: bigint
  /** Note about the settlement */
  note: string
}

// ============================================================================
// Storage Context Creation Types
// ============================================================================
//
// BaseContextOptions contains shared fields: withCDN, metadata, callbacks.
//
// StorageServiceOptions extends BaseContextOptions with singular fields
// (providerId, dataSetId) for single-context creation via createContext().
//
// CreateContextsOptions extends BaseContextOptions with plural fields
// (providerIds, dataSetIds, count, excludeProviderIds) for createContexts().
//
// StorageManagerUploadOptions (in manager.ts) extends CreateContextsOptions
// with upload-specific fields (contexts, pieceCid, pieceMetadata, signal).
//
// ============================================================================

/**
 * Callbacks for storage context creation process
 *
 * These callbacks provide visibility into the context creation process,
 * including provider and data set selection.
 */
export interface StorageContextCallbacks {
  /**
   * Called when a service provider has been selected
   * @param provider - The selected provider info
   */
  onProviderSelected?: (provider: PDPProvider) => void

  /**
   * Called when an existing data set is matched during provider selection.
   * Not called when a new data set will be created (dataSetId is null on the
   * resolution result); the data set ID is assigned during commit.
   * @param info - The matched data set and its provider
   */
  onDataSetResolved?: (info: { dataSetId: bigint; provider: PDPProvider }) => void
}

/**
 * Base options shared by all context creation methods
 *
 * Contains fields common to both single and multi-context creation:
 * CDN enablement, metadata matching, and creation callbacks.
 */
export interface BaseContextOptions {
  /** Whether to enable CDN services */
  withCDN?: boolean

  /**
   * Custom metadata for data sets (key-value pairs).
   * Used to match existing data sets during provider selection.
   */
  metadata?: Record<string, string>

  /** Callbacks for creation process */
  callbacks?: StorageContextCallbacks
}

/**
 * Options for creating multiple storage contexts via createContexts()
 *
 * Extends BaseContextOptions with plural provider/dataset selection
 * and count for multi-provider redundancy.
 *
 * Provider targeting is mutually exclusive, use ONE of:
 * - `providerIds` to target specific providers (SDK handles dataset resolution)
 * - `dataSetIds` to target specific existing datasets
 * - Neither, to let the SDK auto-select providers
 */
export interface CreateContextsOptions extends BaseContextOptions {
  /** Number of storage copies to create (optional, defaults to 2) */
  copies?: number

  /**
   * Specific data set IDs to target. Each must be an active data set owned by
   * the caller. Mutually exclusive with `providerIds`.
   *
   * Use this only when resuming into a known data set from a prior operation.
   * For first-time uploads to specific providers, use `providerIds` instead,
   * the SDK handles data set creation automatically.
   */
  dataSetIds?: bigint[]

  /**
   * Specific provider IDs to upload to. The SDK resolves or creates data sets
   * on each provider automatically. Mutually exclusive with `dataSetIds`.
   *
   * This is the recommended way to target specific providers. Do not call
   * `createContext()` to resolve data sets first, pass provider IDs here
   * and the SDK handles the rest.
   *
   * @example Upload to two specific providers
   * ```ts
   * await synapse.storage.upload(data, { providerIds: [4n, 9n] })
   * ```
   */
  providerIds?: bigint[]

  /** Do not select any of these providers */
  excludeProviderIds?: bigint[]
}

export interface ContextCreateContextsOptions extends CreateContextsOptions {
  /** The Synapse instance */
  synapse: Synapse
  /** The WarmStorageService instance */
  warmStorageService: WarmStorageService
}

/**
 * Options for creating or selecting a single storage context via createContext()
 *
 * Extends BaseContextOptions with singular provider/dataset selection.
 */
export interface StorageServiceOptions extends BaseContextOptions {
  /** Specific provider ID to use (optional) */
  providerId?: bigint
  /** Do not select any of these providers */
  excludeProviderIds?: bigint[]
  /** Specific data set ID to use (optional) */
  dataSetId?: bigint
}

export interface StorageContextCreateOptions extends StorageServiceOptions {
  /** The Synapse instance */
  synapse: Synapse
  /** The WarmStorageService instance */
  warmStorageService: WarmStorageService
}

// ============================================================================
// Upload Types
// ============================================================================
// The SDK provides different upload options for different use cases:
//
// 1. UploadCallbacks - Progress callbacks only (used by all upload methods)
// 2. UploadOptions - For StorageContext.upload() (adds piece metadata)
// 3. StorageManagerUploadOptions - For StorageManager.upload() (internal type
//    that combines context creation + upload in one call)
// ============================================================================

export interface UploadCallbacks {
  /** Called periodically during upload with bytes uploaded so far */
  onProgress?: (bytesUploaded: number) => void
  /** Called when piece data has been stored on a provider (before on-chain commit) */
  onStored?: (providerId: bigint, pieceCid: PieceCID) => void
  /** Called when the addPieces transaction has been submitted for a provider */
  onPiecesAdded?: (transaction: Hex, providerId: bigint, pieces: { pieceCid: PieceCID }[]) => void
  /** Called when the addPieces transaction is confirmed on-chain for a provider */
  onPiecesConfirmed?: (dataSetId: bigint, providerId: bigint, pieces: PieceRecord[]) => void
  /** Called when a secondary copy completes successfully */
  onCopyComplete?: (providerId: bigint, pieceCid: PieceCID) => void
  /** Called when a secondary copy fails */
  onCopyFailed?: (providerId: bigint, pieceCid: PieceCID, error: Error) => void
  /** Called with pull status updates during SP-to-SP transfer */
  onPullProgress?: (providerId: bigint, pieceCid: PieceCID, status: PullStatus) => void
}

/**
 * Canonical representation of a piece within a data set.
 *
 * This is used when reporting confirmed pieces and when iterating over pieces
 * in a data set.
 */
export interface PieceRecord {
  pieceId: bigint
  pieceCid: PieceCID
}

/**
 * Options for uploading individual pieces to an existing storage context
 *
 * Used by StorageContext.upload() for uploading data to a specific provider
 * and data set that has already been created/selected.
 */
export interface UploadOptions extends StoreOptions, UploadCallbacks {
  /**
   * Custom metadata for this specific piece (key-value pairs).
   *
   * Piece metadata is not stored on chain, so it can't be read back from the contracts. Fetch it from the Filecoin API (https://api.filecoin.io/docs).
   */
  pieceMetadata?: MetadataObject
  /**
   * Optional AbortSignal to cancel the upload.
   *
   * With piece batching disabled, it cancels the store and the commit (see
   * {@link CommitOptions.signal}). With batching enabled (the default), it cancels the
   * store but not the shared batch commit or its confirmation wait.
   */
  signal?: AbortSignal
}

/**
 * Role of a copy in a multi-provider upload.
 *
 * - `'primary'`: The provider that received the original upload (store).
 * - `'secondary'`: A provider that pulled the data from the primary (SP-to-SP transfer).
 */
export type CopyRole = 'primary' | 'secondary'

/**
 * Result for a single successful copy of data on a provider
 */
export interface CopyResult {
  /** Provider ID that holds this copy */
  providerId: bigint
  /** Data set ID on this provider */
  dataSetId: bigint
  /** Piece ID within the data set */
  pieceId: bigint
  /** Whether this is the primary (store) or secondary (pull) copy */
  role: CopyRole
  /** URL where this copy can be retrieved */
  retrievalUrl: string
  /** Whether a new data set was created for this copy */
  isNewDataSet: boolean
}

/**
 * A provider attempt that did not produce a successful copy.
 *
 * A non-empty `failedAttempts` array does NOT mean the upload failed.
 * Failed attempts include providers that were tried and replaced by
 * successful attempts on other providers. Always check `UploadResult.complete`
 * to determine overall success.
 */
export interface FailedAttempt {
  /** Provider ID that was attempted */
  providerId: bigint
  /** Role the provider was being used for */
  role: CopyRole
  /** Error description */
  error: string
  /** Whether the provider was explicitly specified (no auto-retry for explicit) */
  explicit: boolean
}

/**
 * Result of a multi-copy upload operation.
 *
 * To determine success, check `complete`, it's `true` when all requested
 * copies were successfully stored and recorded on-chain. Do NOT use
 * `failedAttempts.length > 0` as a failure signal; failed attempts may have
 * been resolved by successful retries on other providers.
 *
 * @example
 * ```typescript
 * const result = await synapse.storage.upload(data, { copies: 3 })
 * if (!result.complete) {
 *   console.warn(`Got ${result.copies.length}/${result.requestedCopies} copies`)
 *   for (const attempt of result.failedAttempts) {
 *     console.warn(`  Provider ${attempt.providerId}: ${attempt.error}`)
 *   }
 * }
 * ```
 */
export interface UploadResult {
  /** PieceCID of the uploaded data */
  pieceCid: PieceCID
  /** Size of the original data */
  size: number
  /** Number of copies that were requested */
  requestedCopies: number
  /** True when all requested copies were successfully stored and recorded on-chain */
  complete: boolean
  /** Successful copies across providers */
  copies: CopyResult[]
  /**
   * Provider attempts that did not produce a copy. A non-empty array does NOT
   * indicate upload failure, check `complete` or compare `copies.length`
   * against `requestedCopies` to determine overall success.
   */
  failedAttempts: FailedAttempt[]
}

// ============================================================================
// Split Operation Types
// ============================================================================
// The upload flow can be decomposed into: store → pull → commit
// These types support that split flow for advanced use cases.
// ============================================================================

/**
 * Options for storing data on a provider without on-chain commit
 */
export interface StoreOptions {
  /** Optional pre-calculated PieceCID to skip CommP calculation */
  pieceCid?: PieceCID
  /** Optional AbortSignal to cancel the store */
  signal?: AbortSignal
  /** Progress callback for upload bytes */
  onProgress?: (bytesUploaded: number) => void
}

/**
 * Result of a store operation
 */
export interface StoreResult {
  /** PieceCID of the stored data */
  pieceCid: PieceCID
  /** Size of the original data in bytes */
  size: number
}

/**
 * Source for pulling pieces from another provider.
 * Either a base URL string or a function that returns a piece URL for a given PieceCID.
 */
export type PullSource = string | ((pieceCid: PieceCID) => string)

/**
 * Signs a FOC grant for one piece, so a secondary provider can pull a restricted piece from the source provider's
 * `/download`.
 *
 * Return what `@filoz/keysmith`'s `authorizationHeader()` returns for the PieceCID: `FOC-Grant <base64url>`. Each grant
 * lasts at most `MAX_REQUEST_LIFETIME` (300 seconds), so it is requested when a pull request is sent, once per piece.
 * Each call is one signature: sign with a session or delegated key, not a wallet.
 */
export type GetGrant = (pieceCid: PieceCID) => Promise<string>

/**
 * Options for pulling pieces from a source provider.
 *
 * Pass either `pieces` (optionally with a deprecated pre-signed `extraData`) or a `commit` from
 * `StorageContext.prepareCommit()`, which carries its own pieces.
 */
export type PullOptions = PullBaseOptions &
  (
    | {
        /** Pieces to pull */
        pieces: PieceCID[]
        /**
         * Pre-built signed extraData (avoids double wallet prompts).
         * @deprecated Pass a {@link Commit} from `StorageContext.prepareCommit()` as `commit` instead.
         */
        extraData?: Hex
        /**
         * Remove pieces whose PieceCID already appeared earlier in `pieces` before signing and pulling.
         * The first one wins. Removed pieces still get a result that shares the kept piece's status,
         * and are listed in the result's `dropped`. A pre-built `extraData` must be signed over the
         * deduped pieces. Defaults to false.
         */
        dedupe?: boolean
        commit?: undefined
      }
    | {
        /**
         * A signed commit from `StorageContext.prepareCommit()`, reused for the later `commit()` so the wallet signs
         * once. Its pieces are pulled in the order they were signed.
         */
        commit: Commit
        pieces?: undefined
        extraData?: undefined
        dedupe?: undefined
      }
  )

/**
 * Options shared by every form of {@link PullOptions}
 */
export interface PullBaseOptions {
  /** Source provider to pull from (URL or context with getPieceUrl) */
  from: PullSource
  /**
   * Pull restricted pieces with a grant for each. A URL `from` then pulls from `/download/{pieceCid}`; a function
   * `from` must return `/download` URLs.
   */
  getGrant?: GetGrant
  /** Optional AbortSignal */
  signal?: AbortSignal
  /** Pull progress callback */
  onProgress?: (pieceCid: PieceCID, status: PullStatus) => void
  /** Total time in milliseconds to wait for the pull to finish. Defaults to 2 hours. */
  timeout?: number
}

/**
 * Result of a pull operation
 */
export interface PullResult {
  /** Overall status */
  status: 'complete' | 'failed'
  /** Per-piece status: one entry per input piece, in input order */
  pieces: Array<{
    pieceCid: PieceCID
    status: 'complete' | 'failed'
    /** Index of this piece in the `pieces` input array */
    index: number
  }>
  /** With `dedupe: true`, the pieces not sent to the provider because an earlier piece had the same PieceCID */
  dropped?: DroppedPiece[]
}

/**
 * Options for committing pieces on-chain
 */
export type CommitOptions = CommitBaseOptions &
  (
    | {
        /** Pieces to commit with optional per-piece metadata */
        pieces: Array<{ pieceCid: PieceCID; pieceMetadata?: MetadataObject }>
        /**
         * Pre-built signed extraData (avoids re-signing). Must be signed over `pieces`.
         * @deprecated Pass a {@link Commit} from `StorageContext.prepareCommit()` as `commit` instead.
         */
        extraData?: Hex
        commit?: undefined
      }
    | {
        /**
         * A signed commit from `StorageContext.prepareCommit()`. It carries the pieces and signature, so it can be
         * saved as JSON and committed later, for example after a crash. Resubmitting it can never add the pieces twice.
         */
        commit: Commit
        pieces?: undefined
        extraData?: undefined
      }
  )

/**
 * Options shared by every form of {@link CommitOptions}
 */
export interface CommitBaseOptions {
  /**
   * Optional AbortSignal to cancel the commit requests and the confirmation wait.
   *
   * Aborting after {@link CommitOptions.onSubmitted} only stops waiting: the transaction
   * was already submitted and can still confirm on chain. When this context has no data
   * set yet, it does not learn the new data set ID, so a later commit() on the same
   * context creates another data set.
   */
  signal?: AbortSignal
  /**
   * Called when the commit transaction is submitted (before on-chain confirmation).
   * The hash is Curio's Location wait key and is not guaranteed to be the final
   * included on-chain hash if Curio replaces the send by fee. Prefer
   * {@link CommitResult.confirmedTxHash} after confirmation.
   */
  onSubmitted?: (txHash: Hex) => void
}

/**
 * Result of a commit operation
 */
export interface CommitResult {
  /**
   * Original Location / wait-key transaction hash from Curio.
   * Not necessarily the included on-chain hash after replace-by-fee.
   * Keep using this for Curio status polling / resume URLs.
   */
  txHash: Hex
  /**
   * Hash included on chain once confirmed. Differs from {@link txHash} when
   * Curio replaced the original send by fee. Omitted when the SP does not
   * report it (older Curio).
   * For explorers and receipt lookups use `confirmedTxHash ?? txHash`.
   */
  confirmedTxHash?: Hex
  /** Piece IDs assigned by the contract */
  pieceIds: bigint[]
  /** Data set ID (may be newly created) */
  dataSetId: bigint
  /** Whether a new data set was created */
  isNewDataSet: boolean
}

/**
 * Options for terminating a data set service
 */
export interface TerminateServiceOptions {
  /** The ID of the data set to terminate */
  dataSetId: bigint
  /**
   * Submit the termination transaction directly from the signer's wallet
   * instead of relaying through the service provider. Needs no provider
   * cooperation, but the service runs to the end of the lockup period.
   */
  skipProvider?: boolean
  /**
   * Called when the termination transaction is submitted (before on-chain confirmation).
   * For provider-relayed termination this is Curio's wait-key hash and may differ
   * from the included on-chain hash after replace-by-fee. Prefer
   * {@link TerminateServiceResult.confirmedTxHash} after confirmation.
   */
  onSubmitted?: (txHash: Hex) => void
}

/**
 * Result of a data set service termination
 */
export interface TerminateServiceResult {
  /**
   * Original wait-key transaction hash. Undefined when the service was already
   * terminated without a provider transaction. May differ from the included
   * on-chain hash after replace-by-fee.
   * Keep using this for Curio status polling / resume URLs.
   */
  txHash?: Hex
  /**
   * Hash included on chain once confirmed. Differs from {@link txHash} when
   * Curio replaced the original send by fee. Omitted when the SP does not
   * report it (older Curio) or when no termination tx was sent.
   * For explorers and receipt lookups use `confirmedTxHash ?? txHash`.
   */
  confirmedTxHash?: Hex
  /** The data set ID */
  dataSetId: bigint
  /**
   * Epoch at which the PDP payment rail ends and the service stops.
   * Approximately the current epoch for provider-relayed termination,
   * the end of the lockup period for on-chain termination.
   */
  endEpoch: bigint
}

/**
 * Comprehensive storage service information
 */
export interface StorageInfo {
  /** Pricing information for storage services */
  pricing: {
    /** Pricing without CDN */
    noCDN: {
      /** Cost per TiB per month in token units */
      perTiBPerMonth: bigint
      /** Cost per TiB per day in token units */
      perTiBPerDay: bigint
      /** Cost per TiB per epoch in token units */
      perTiBPerEpoch: bigint
    }
    /** Pricing with CDN enabled */
    withCDN: {
      /** Cost per TiB per month in token units */
      perTiBPerMonth: bigint
      /** Cost per TiB per day in token units */
      perTiBPerDay: bigint
      /** Cost per TiB per epoch in token units */
      perTiBPerEpoch: bigint
    }
    /** Token contract address */
    tokenAddress: Address
    /** Token symbol (always USDFC for now) */
    tokenSymbol: string
    /** Canonical warm storage price list */
    priceList: getPriceList.OutputType
  }

  /** List of approved service providers */
  providers: PDPProvider[]

  /** Service configuration parameters */
  serviceParameters: {
    /** Number of epochs in a month */
    epochsPerMonth: bigint
    /** Number of epochs in a day */
    epochsPerDay: bigint
    /** Duration of each epoch in seconds */
    epochDuration: number
    /** Minimum allowed upload size in bytes */
    minUploadSize: number
    /** Maximum allowed upload size in bytes */
    maxUploadSize: number
  }

  /** Current user allowances (null if wallet not connected) */
  allowances: {
    /** Whether the service operator is approved to act on behalf of the wallet */
    isApproved: boolean
    /** Service contract address */
    service: Address
    /** Maximum payment rate per epoch allowed */
    rateAllowance: bigint
    /** Maximum lockup amount allowed */
    lockupAllowance: bigint
    /** Current rate allowance used */
    rateUsed: bigint
    /** Current lockup allowance used */
    lockupUsed: bigint
    /** Maximum lockup period in epochs the operator can set */
    maxLockupPeriod: bigint
  } | null
}

/**
 * Data set data returned from the API
 */
export interface DataSetData {
  /** The data set ID */
  id: bigint
  /** Array of piece data in the data set */
  pieces: DataSetPieceData[]
  /** Next challenge epoch */
  nextChallengeEpoch: number
}

/**
 * Individual data set piece data from API
 */
export interface DataSetPieceData {
  /** Piece ID within the data set */
  pieceId: bigint
  /** The piece CID */
  pieceCid: PieceCID
  /** Sub-piece CID (usually same as pieceCid) */
  subPieceCid: PieceCID
  /** Sub-piece offset */
  subPieceOffset: number
}

/**
 * Status information for a piece stored on a provider
 * Note: Proofs are submitted for entire data sets, not individual pieces.
 * The timing information reflects the data set's status.
 */
export interface PieceStatus {
  /** When the data set containing this piece was last proven on-chain (null if never proven or not yet due) */
  dataSetLastProven: Date | null
  /** When the next proof is due for the data set containing this piece (end of challenge window) */
  dataSetNextProofDue: Date | null
  /** URL where the piece can be retrieved (null if not available) */
  retrievalUrl: string | null
  /** The piece ID if the piece is in the data set */
  pieceId?: bigint
  /** Whether the data set is currently in a challenge window */
  inChallengeWindow?: boolean
  /** Time until the data set enters the challenge window (in hours) */
  hoursUntilChallengeWindow?: number
  /** Whether the proof is overdue (past the challenge window without being submitted) */
  isProofOverdue?: boolean
}

/**
 * Result of provider selection and data set resolution
 */
export interface ProviderSelectionResult {
  /** Selected service provider */
  provider: PDPProvider
  /** Selected data set ID, or null if a new data set will be created on commit */
  dataSetId: bigint | null
  /** Data set metadata */
  dataSetMetadata: Record<string, string>
}

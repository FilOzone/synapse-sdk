/**
 * Time and size constants
 */
export const TIME_CONSTANTS = {
  /**
   * Duration of each epoch in seconds on Filecoin
   */
  EPOCH_DURATION: 30,

  /**
   * Number of epochs in an hour (60 minutes * 2 epochs per minute)
   */
  EPOCHS_PER_HOUR: 120n,

  /**
   * Number of epochs in a day (24 hours * 60 minutes * 2 epochs per minute)
   */
  EPOCHS_PER_DAY: 2880n,

  /**
   * Number of epochs in a month (30 days)
   */
  EPOCHS_PER_MONTH: 86400n, // 30 * 2880

  /**
   * Number of days in a month (used for pricing calculations)
   */
  DAYS_PER_MONTH: 30n,

  /**
   * Default lockup period in days
   */
  DEFAULT_LOCKUP_DAYS: 30n,

  /**
   * Default expiry time for EIP-2612 permit signatures (in seconds)
   * Permits are time-limited approvals that expire after this duration
   */
  PERMIT_DEADLINE_DURATION: 3600, // 1 hour
} as const

/**
 * Data size constants
 */
export const SIZE_CONSTANTS = {
  /**
   * Bytes in 1 KiB
   */
  KiB: 1024n,

  /**
   * Bytes in 1 MiB
   */
  MiB: 1n << 20n,

  /**
   * Bytes in 1 GiB
   */
  GiB: 1n << 30n,

  /**
   * Bytes in 1 TiB
   */
  TiB: 1n << 40n,

  /**
   * Bytes in 1 PiB
   */
  PiB: 1n << 50n,

  /**
   * Maximum upload size currently supported by PDP servers.
   *
   * 64 GiB padded piece adjusted for fr32 expansion: 64 GiB * (127/128) = 68,182,605,824 bytes (63.5 GiB)
   *
   * Fr32 encoding adds 2 bits of padding per 254 bits of data, resulting in 128 bytes
   * of padded data for every 127 bytes of raw data. A 64 GiB raw payload therefore
   * exceeds this limit once padded.
   *
   * Note: While it's technically possible to upload large pieces as Uint8Array,
   * streaming via ReadableStream is strongly recommended for non-trivial sizes.
   */
  MAX_UPLOAD_SIZE: 68_182_605_824, // 64 GiB * 127/128

  /**
   * Minimum upload size in bytes.
   *
   * FRC-0069 defines a PieceCID for any payload, zero-padding inputs shorter than 127 bytes to a
   * 128 byte piece. PDP rejects the empty piece because a piece with no data can't be challenged,
   * so the smallest upload is 1 byte.
   */
  MIN_UPLOAD_SIZE: 1,

  /**
   * Default number of uploads to batch together in a single addPieces transaction
   * This balances gas efficiency with reasonable transaction sizes
   */
  DEFAULT_UPLOAD_BATCH_SIZE: 32,

  /**
   * Maximum pieces per legacy data-set addition, enforced alongside the message-size limit.
   */
  MAX_LEGACY_ADD_PIECES_BATCH_SIZE: 80,

  /**
   * Pieces per batched SP-to-SP pull request.
   *
   * Curio admits a new pull only if the client's pending pieces stay within 108 minus other clients' pending
   * pieces (never below 10) and the node's within 120, and answers 429 with `Retry-After` otherwise. It also rejects
   * any request above 108 pieces. A request is admitted all or nothing, so a large one can wait a long time behind
   * other clients' pulls. 10 pieces, Curio's per-client floor, is admitted once this client's earlier pulls drain.
   */
  PULL_BATCH_SIZE: 10,

  /**
   * Payload budget (bytes) for one addPieces / createAndAdd Filecoin message.
   *
   * Filecoin messages are capped at 64 KiB. 288 bytes are reserved for message
   * overhead (from, to, nonce, gas, method, …), leaving this much for encoded
   * params. Used by the default piece-batcher limiter.
   */
  MAX_ADD_PIECES_MESSAGE_SIZE: 64 * 1024 - 288,

  /**
   * Bytes per leaf in the PDP merkle tree.
   *
   * Use `leafCountToRawSize()` on the aggregate data-set leaf count when
   * calculating the approximate byte size used by FWSS pricing.
   */
  BYTES_PER_LEAF: 32n,
} as const

/**
 * Default safety margin in epochs when calculating deposit amounts.
 * Accounts for epoch drift between balance check and on-chain execution.
 */
export const DEFAULT_BUFFER_EPOCHS = 5n

/**
 * Default safety margin in epochs when an upload has more than one context
 * (about 2 hours). Commits run after store and pull, and execute at different
 * epochs, so existing rails keep charging for much longer than one transaction.
 */
export const DEFAULT_MULTI_CONTEXT_BUFFER_EPOCHS = 240n

/**
 * Default extra runway in epochs beyond the required lockup.
 * 0n means no additional runway beyond the lockup period.
 */
export const DEFAULT_RUNWAY_EPOCHS = 0n

export const RETRY_CONSTANTS = {
  /** The interval in milliseconds between polls. 4 seconds is the default interval between polls. */
  POLL_INTERVAL: 4000,
  /** The limit of polls. */
  POLL_LIMIT: Infinity,
  /** The delay in milliseconds between retries. 250ms is the default delay between retries. */
  RETRY_DELAY: 250,
  /** The timeout in milliseconds. 5 minutes is the default timeout. */
  TIMEOUT: 1000 * 60 * 5,
  /**
   * Total timeout in milliseconds for waiting on an SP-to-SP pull to finish.
   * 2 hours matches Curio's per-attempt pull download timeout; large pieces
   * (up to {@link SIZE_CONSTANTS.MAX_UPLOAD_SIZE}) can take well over {@link RETRY_CONSTANTS.TIMEOUT} to transfer.
   */
  PULL_TIMEOUT: 1000 * 60 * 60 * 2,
} as const

/**
 * Limits mirrored from
 * [ServiceProviderRegistry.sol](https://github.com/FilOzone/filecoin-services/blob/main/service_contracts/src/ServiceProviderRegistry.sol).
 * Sync with `VERSION` in that contract (currently `1.1.0`) when upgrading.
 */
export const SERVICE_PROVIDER_REGISTRY = {
  /** Maximum UTF-8 byte length for `ServiceProviderInfo.name`. */
  MAX_NAME_LENGTH: 128,

  /** Maximum UTF-8 byte length for `ServiceProviderInfo.description`. */
  MAX_DESCRIPTION_LENGTH: 256,

  /**
   * Maximum UTF-8 byte length for the `location` capability value.
   *
   * Declared on-chain but not currently enforced in a dedicated require — the
   * stricter `MAX_CAPABILITY_VALUE_LENGTH` already covers it.
   */
  MAX_LOCATION_LENGTH: 128,

  /** Maximum UTF-8 byte length for each capability key. */
  MAX_CAPABILITY_KEY_LENGTH: 32,

  /** Maximum byte length for each capability value (raw bytes, not hex chars). */
  MAX_CAPABILITY_VALUE_LENGTH: 128,

  /** Maximum number of capability key/value pairs per product. */
  MAX_CAPABILITIES: 24,

  /**
   * Registration fee in attoFIL (5 FIL) required by `registerProvider`.
   *
   * Callers that pass `value` explicitly are validated against this value.
   * Callers that omit `value` fetch the live `REGISTRATION_FEE()` from the contract.
   */
  REGISTRATION_FEE: 5_000_000_000_000_000_000n,
} as const

/**
 * Capability keys that are decoded into typed PDPOffering fields.
 * (must match ServiceProviderRegistry.sol REQUIRED_PDP_KEYS)
 *
 * @see https://github.com/FilOzone/filecoin-services/blob/c02491bac1f41f12a6fcc7c6d4f211d97b0baf63/service_contracts/src/ServiceProviderRegistry.sol#L14-L25
 *
 */
export const PDP_OFFERING_KEYS = {
  SERVICE_URL: 'serviceURL',
  MIN_PIECE_SIZE: 'minPieceSizeInBytes',
  MAX_PIECE_SIZE: 'maxPieceSizeInBytes',
  STORAGE_PRICE: 'storagePricePerTibPerDay',
  MIN_PROVING_PERIOD: 'minProvingPeriodInEpochs',
  LOCATION: 'location',
  PAYMENT_TOKEN: 'paymentTokenAddress',
  IPNI_PIECE: 'ipniPiece', // Optional (not validated by Bloom filter)
  IPNI_IPFS: 'ipniIpfs', // Optional (not validated by Bloom filter)
  IPNI_PEER_ID: 'ipniPeerId', // Optional (not validated by Bloom filter)
  /** @deprecated Use CAP_IPNI_PEER_ID - kept for reading legacy entries */
  IPNI_PEER_ID_LEGACY: 'IPNIPeerID',
} as const

/**
 * Set of PDP offering keys.
 *
 * @see {@link PDP_OFFERING_KEYS}
 */
export const PDP_OFFERING_KEYS_SET = new Set(Object.values(PDP_OFFERING_KEYS))

import { ValidationError } from '../errors/base.ts'

export type MetadataEntry = {
  readonly key: string
  readonly value: string
}

/**
 * The metadata array is a tuple of two arrays: the keys and the values.
 * Return type from the getAllDataSetMetadata function.
 *
 * @example ['key1', 'key2'], ['value1', 'value2']
 */
export type MetadataArray = readonly [readonly string[], readonly string[]]

export type MetadataObject = Record<string, string>

// Metadata size and count limits from the contract
export const METADATA_LIMITS = {
  MAX_KEY_LENGTH: 32,
  MAX_VALUE_LENGTH: 96,
  MAX_KEYS_PER_DATASET: 10,
  MAX_KEYS_PER_PIECE: 3,
}

export function metadataArrayToObject(metadataArray: MetadataArray): Record<string, string> {
  const [keys, values] = metadataArray
  const metadata: Record<string, string> = {} as Record<string, string>
  for (let i = 0; i < keys.length; i++) {
    metadata[keys[i]] = values[i]
  }
  return metadata
}

/** How a piece is read: on `/public/{cid}` by anyone, or on `/download/{cid}` by holders of a FOC grant. */
export type PieceRead = 'public' | 'restricted'

/**
 * The read mode set by a data set's `read` metadata. No `read` means public.
 *
 * The value is trimmed and compared case-insensitively, for compatibility with Curio, which reads it the same way.
 *
 * @param metadata - The data set metadata.
 * @returns The read mode.
 * @throws ValidationError if `read` is set to anything other than `public` or `restricted`.
 */
export function readModeFromMetadata(metadata?: MetadataObject): PieceRead {
  const value = metadata?.read
  if (value == null) return 'public'
  const read = value.trim().toLowerCase()
  if (read === '' || read === 'public') return 'public'
  if (read === 'restricted') return 'restricted'
  throw new ValidationError(
    `Data set metadata \`read\` must be "public" or "restricted", got ${JSON.stringify(value)}.`
  )
}

export interface MetadataDataSetInternal {
  cdn?: boolean
}

export interface MetadataPieceInternal {
  ipfsRootCID?: string
}
/**
 * Convert a dataset metadata object to an array of metadata entries to be signed.
 *
 * @param metadataObject
 * @param metadataInternal
 * @returns
 */
export function datasetMetadataObjectToEntry(
  metadataObject?: MetadataObject,
  metadataInternal?: MetadataDataSetInternal
): MetadataEntry[] {
  const obj = {
    ...(metadataObject ?? {}),
    ...(metadataInternal?.cdn ? { withCDN: '' } : {}),
  }
  const entries = Object.entries(obj)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => ({ key, value }))

  if (entries.length > METADATA_LIMITS.MAX_KEYS_PER_DATASET) {
    throw new Error('Metadata exceeds the maximum number of keys per data set')
  }

  for (const entry of entries) {
    if (entry.key.length > METADATA_LIMITS.MAX_KEY_LENGTH) {
      throw new Error('Metadata key exceeds the maximum length')
    }
    if (typeof entry.value !== 'string') {
      throw new Error(`Metadata value must be a string, got ${typeof entry.value} for key "${entry.key}"`)
    }
    if (entry.value.length > METADATA_LIMITS.MAX_VALUE_LENGTH) {
      throw new Error('Metadata value exceeds the maximum length')
    }
  }

  return entries
}

/**
 * Convert a dataset metadata object to an array of metadata entries to be signed.
 *
 * @param metadataObject
 * @param metadataInternal
 * @returns
 */
export function pieceMetadataObjectToEntry(
  metadataObject?: MetadataObject,
  metadataInternal?: MetadataPieceInternal
): MetadataEntry[] {
  const obj = {
    ...(metadataObject ?? {}),
    ...(metadataInternal?.ipfsRootCID ? { ipfsRootCID: metadataInternal.ipfsRootCID } : {}),
  }
  const entries = Object.entries(obj)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => ({ key, value }))

  if (entries.length > METADATA_LIMITS.MAX_KEYS_PER_PIECE) {
    throw new Error('Metadata exceeds the maximum number of keys per piece')
  }

  for (const entry of entries) {
    if (entry.key.length > METADATA_LIMITS.MAX_KEY_LENGTH) {
      throw new Error('Metadata key exceeds the maximum length')
    }
    if (typeof entry.value !== 'string') {
      throw new Error(`Metadata value must be a string, got ${typeof entry.value} for key "${entry.key}"`)
    }
    if (entry.value.length > METADATA_LIMITS.MAX_VALUE_LENGTH) {
      throw new Error('Metadata value exceeds the maximum length')
    }
  }

  return entries
}

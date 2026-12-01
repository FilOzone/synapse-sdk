/**
 * Structured errors for Keysmith.
 *
 * Every Keysmith-originated failure is a {@link KeysmithError} with a stable
 * {@link KeysmithErrorCode} so callers can branch on `err.code` instead of
 * matching message text. User-supplied or refused values are kept off `message`
 * (and exposed on `value` only when they are not secrets such as keys or
 * passwords). Errors thrown by caller-provided signers propagate unchanged.
 *
 * @module
 */

/** Stable error codes for {@link KeysmithError}. */
export type KeysmithErrorCode =
  | 'bad-group'
  | 'commitment-mismatch'
  | 'expired'
  | 'format-1'
  | 'invalid-signature'
  | 'malformed'
  | 'needs-piece-labels'
  | 'non-deterministic-signer'
  | 'not-covered'
  | 'piece-mismatch'
  | 'unwrap-failed'
  | 'widens'
  | 'wrong-bearer'
  | 'wrong-signer'

/** Optional metadata carried on a {@link KeysmithError}. */
export interface KeysmithErrorOptions extends ErrorOptions {
  /** The refused input value, when safe to attach (never set for secrets like keys or passwords). */
  value?: unknown
  /** Zero-based index of the claim chain link that failed, when applicable. */
  linkIndex?: number
}

/**
 * Error thrown by Keysmith with a stable machine-readable {@link code}.
 *
 * Refused input values are not interpolated into {@link message} so private
 * group names or accidentally pasted secrets are not leaked into logs. When
 * non-secret, the refused value is available on {@link value}.
 */
export class KeysmithError extends Error {
  readonly code: KeysmithErrorCode
  readonly value?: unknown
  readonly linkIndex?: number

  constructor(code: KeysmithErrorCode, message: string, options?: KeysmithErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'KeysmithError'
    this.code = code
    if (options && 'value' in options) {
      this.value = options.value
    }
    if (options?.linkIndex !== undefined) {
      this.linkIndex = options.linkIndex
    }
  }
}

/**
 * The refusal for anything written by keysmith 0.1.0 (format 1): a different derivation, so it
 * cannot be read, and refusing early beats a confusing failure further down.
 */
export const format1Error = (what: string, options?: KeysmithErrorOptions): KeysmithError =>
  new KeysmithError('format-1', `keysmith 0.1.0 (format 1) data is not supported: ${what}`, options)

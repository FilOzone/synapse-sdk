/**
 * Structured errors for Keysmith.
 *
 * Every Keysmith-originated failure is a {@link KeysmithError} with a stable
 * {@link KeysmithErrorCode} so callers can branch on `err.code` instead of
 * matching message text. User-supplied or refused values are kept off `message`
 * and exposed on non-enumerable `value` only when non-secret (never set for
 * private keys, passwords, or caller-supplied recipient/owner/bearer inputs),
 * so `console.error`, `util.inspect`, and `JSON.stringify` do not leak them into
 * logs. Errors thrown by caller-provided signers propagate unchanged.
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
  /**
   * The refused input value, when safe to attach (never set for private keys,
   * passwords, or caller-supplied recipient/owner/bearer arguments). Stored as
   * a non-enumerable property so log serializers do not print it.
   */
  value?: unknown
  /** Zero-based index of the claim chain link that failed, when applicable. */
  linkIndex?: number
}

/**
 * Error thrown by Keysmith with a stable machine-readable {@link code}.
 *
 * Refused input values are not interpolated into {@link message} and are stored
 * on non-enumerable {@link value} (omitted entirely on secret-adjacent checks)
 * so private group names or accidentally pasted secrets are not leaked into logs.
 */
export class KeysmithError extends Error {
  readonly code: KeysmithErrorCode
  declare readonly value?: unknown
  declare readonly linkIndex?: number

  constructor(code: KeysmithErrorCode, message: string, options?: KeysmithErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'KeysmithError'
    this.code = code
    if (options && 'value' in options) {
      Object.defineProperty(this, 'value', {
        value: options.value,
        enumerable: false,
        configurable: true,
      })
    }
    if (options?.linkIndex !== undefined) {
      Object.defineProperty(this, 'linkIndex', {
        value: options.linkIndex,
        enumerable: true,
        configurable: true,
      })
    }
  }
}

/**
 * The refusal for anything written by keysmith 0.1.0 (format 1): a different derivation, so it
 * cannot be read, and refusing early beats a confusing failure further down.
 */
export const format1Error = (what: string, options?: KeysmithErrorOptions): KeysmithError =>
  new KeysmithError('format-1', `keysmith 0.1.0 (format 1) data is not supported: ${what}`, options)

/** Strip interpolated duplicate map key text from cborg decode errors so logs never leak refused text. */
export function sanitizeCborCause(cause: unknown): unknown {
  if (cause instanceof Error && /found repeat map key/i.test(cause.message)) {
    return new KeysmithError('malformed', 'CBOR decode error: found repeat map key')
  }
  return cause
}

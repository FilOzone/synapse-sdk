/**
 * Internal `AbortSignal` helpers shared by streaming and range decryption.
 *
 * Ensures every pending await can settle promptly with the exact `signal.reason`
 * without leaking `'abort'` listeners or producing unhandled rejections when an
 * underlying operation settles late.
 */
import { describeCborType } from '../cose/headers.ts'
import { MalformedEnvelopeError } from '../errors.ts'

/** Validate an optional caller-supplied `AbortSignal`. */
export function assertOptionalAbortSignal(
  value: unknown,
  label = 'options.signal'
): asserts value is AbortSignal | undefined {
  if (value !== undefined && !(value instanceof AbortSignal)) {
    throw new MalformedEnvelopeError(`Invalid ${label}: expected an AbortSignal, got ${describeCborType(value)}.`)
  }
}

/** Throw the exact `signal.reason` if `signal` is already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason
  }
}

/**
 * Race `promise` against `signal` aborting.
 *
 * Rejects promptly with the exact `signal.reason` if `signal` is already
 * aborted or aborts before `promise` settles, even if `promise` ignores the
 * signal or never settles. Always removes its `'abort'` listener once either
 * side settles, and attaches a handler to `promise` so a late rejection never
 * becomes an unhandled rejection.
 */
export function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort?: (reason: unknown) => void
): Promise<T> {
  if (signal === undefined) {
    return promise
  }
  if (signal.aborted) {
    promise.catch(() => undefined)
    onAbort?.(signal.reason)
    return Promise.reject(signal.reason)
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', handleAbort)
    }
    const handleAbort = () => {
      cleanup()
      onAbort?.(signal.reason)
      reject(signal.reason)
    }

    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value) => {
        cleanup()
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        resolve(value)
      },
      (cause) => {
        cleanup()
        reject(signal.aborted ? signal.reason : cause)
      }
    )
  })
}

/**
 * Internal `AbortSignal` helpers shared by streaming and range decryption.
 */
import { describeCborType } from '../cose/headers.ts'
import { MalformedEnvelopeError } from '../errors.ts'

/** Validate an optional caller-supplied `AbortSignal` (including cross-realm signals). */
export function assertOptionalAbortSignal(value: unknown): asserts value is AbortSignal | undefined {
  if (value === undefined) return
  try {
    AbortSignal.any([value as AbortSignal])
  } catch {
    throw new MalformedEnvelopeError(`Invalid options.signal: expected an AbortSignal, got ${describeCborType(value)}.`)
  }
}

/**
 * Invoke `callback` once with `signal.reason` if `signal` is already aborted
 * or when it aborts; returns a cleanup function that removes the listener.
 *
 * Retains `callback` strongly until `cleanup()` is called so callers holding
 * only a pending stream promise (`reader.read()`, `writer.closed`, etc.) still
 * receive cancellation.
 */
export function onAbort(signal: AbortSignal, callback: (reason: unknown) => void): () => void {
  if (signal.aborted) {
    callback(signal.reason)
    return () => {
      // Already aborted before attaching a listener.
    }
  }
  const cleanup = () => signal.removeEventListener('abort', listener)
  const listener = () => {
    cleanup()
    callback(signal.reason)
  }
  signal.addEventListener('abort', listener, { once: true })
  return cleanup
}

/**
 * Race `promise` against `signal` aborting, rejecting with `signal.reason`.
 * Removes its listener on settlement and suppresses late rejections from `promise`.
 */
export function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbortCallback?: (reason: unknown) => void
): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    promise.catch(() => undefined)
    onAbortCallback?.(signal.reason)
    return Promise.reject(signal.reason)
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = onAbort(signal, (reason) => {
      onAbortCallback?.(reason)
      reject(reason)
    })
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

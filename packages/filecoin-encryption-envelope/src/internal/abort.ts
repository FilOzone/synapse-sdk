/**
 * Internal `AbortSignal` helpers shared by streaming and range decryption.
 *
 * Uses a private dependent signal (`AbortSignal.any([signal])`) so synthetic
 * `dispatchEvent(new Event('abort'))` calls on a live caller signal cannot
 * trigger false aborts, earlier listeners calling `stopImmediatePropagation()`
 * cannot swallow real aborts, and cross-realm `AbortSignal` instances (such as
 * from same-origin iframes) work natively.
 */
import { describeCborType } from '../cose/headers.ts'
import { MalformedEnvelopeError } from '../errors.ts'

const abortSignalAbortedGetter =
  typeof AbortSignal === 'undefined'
    ? undefined
    : Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get

function isAbortSignal(value: unknown): value is AbortSignal {
  if (typeof AbortSignal === 'undefined') return false
  if (typeof value !== 'object' || value === null) return false
  if (abortSignalAbortedGetter === undefined) {
    return value instanceof AbortSignal
  }
  try {
    abortSignalAbortedGetter.call(value)
    return true
  } catch {
    return false
  }
}

/** Validate an optional caller-supplied `AbortSignal` (including cross-realm signals). */
export function assertOptionalAbortSignal(value: unknown): asserts value is AbortSignal | undefined {
  if (value !== undefined && !isAbortSignal(value)) {
    throw new MalformedEnvelopeError(`Invalid options.signal: expected an AbortSignal, got ${describeCborType(value)}.`)
  }
}

const observedSignals = new WeakSet<AbortSignal>()

/**
 * Create an internal `AbortController` whose `signal` is never handed directly
 * to external code, so `toObservedSignal` can observe it in O(1) without
 * allocating a new `AbortSignal.any` wrapper on every operation.
 */
export function createPrivateAbortController(): AbortController {
  const controller = new AbortController()
  observedSignals.add(controller.signal)
  return controller
}

/**
 * Derive an external-facing dependent signal that mirrors `signal` without
 * allowing external listeners or synthetic events to affect `signal` itself.
 */
export function deriveExternalSignal(signal: AbortSignal): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal])
  }
  return signal
}

/**
 * Derive a private dependent `AbortSignal` that follows `signal`'s real abort
 * state without being affected by synthetic `'abort'` events or
 * `stopImmediatePropagation()` on `signal`.
 *
 * Idempotent for signals already created by this module.
 */
export function toObservedSignal(signal: AbortSignal | undefined): AbortSignal | undefined {
  if (signal === undefined) return undefined
  if (observedSignals.has(signal)) return signal
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    const dependent = AbortSignal.any([signal])
    observedSignals.add(dependent)
    return dependent
  }
  return signal
}

/** Throw the exact `signal.reason` if `signal` is already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason
  }
}

interface WeakAbortRegistration {
  observed: AbortSignal
  listener: () => void
}

const weakAbortCleanupRegistry =
  typeof FinalizationRegistry === 'undefined'
    ? undefined
    : new FinalizationRegistry<WeakAbortRegistration>(({ observed, listener }) => {
        observed.removeEventListener('abort', listener)
      })

/** Target notified weakly when an observed `AbortSignal` aborts. */
export interface AbortObserverTarget {
  handleAbort(reason: unknown): void
}

/**
 * Observe `signal` without strongly retaining `target`.
 *
 * The listener keeps only a `WeakRef` to `target` so a long-lived or shared
 * `AbortSignal` cannot pin abandoned streams (and their `CryptoKey`s or
 * sources) in memory. If `target` is collected before settling, a
 * `FinalizationRegistry` removes the listener from the private dependent
 * signal. Calling `cleanup()` removes it immediately on normal settlement.
 */
export function observeAbort(
  signal: AbortSignal,
  target: AbortObserverTarget
): { observed: AbortSignal; cleanup: () => void } {
  const observed = toObservedSignal(signal) ?? signal
  if (observed.aborted) {
    target.handleAbort(observed.reason)
    return {
      observed,
      cleanup: () => {
        // Already aborted before attaching a listener.
      },
    }
  }

  const weakTarget = new WeakRef(target)
  const unregisterToken = {}
  let cleaned = false

  const listener = () => {
    if (!observed.aborted) return
    cleanup()
    weakTarget.deref()?.handleAbort(observed.reason)
  }

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    observed.removeEventListener('abort', listener)
    weakAbortCleanupRegistry?.unregister(unregisterToken)
  }

  observed.addEventListener('abort', listener)
  weakAbortCleanupRegistry?.register(target, { observed, listener }, unregisterToken)

  return { observed, cleanup }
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
  const observed = toObservedSignal(signal)
  if (observed === undefined) {
    return promise
  }
  if (observed.aborted) {
    promise.catch(() => undefined)
    onAbort?.(observed.reason)
    return Promise.reject(observed.reason)
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      observed.removeEventListener('abort', handleAbort)
    }
    const handleAbort = () => {
      if (!observed.aborted) return
      cleanup()
      onAbort?.(observed.reason)
      reject(observed.reason)
    }

    observed.addEventListener('abort', handleAbort)
    promise.then(
      (value) => {
        cleanup()
        if (observed.aborted) {
          reject(observed.reason)
          return
        }
        resolve(value)
      },
      (cause) => {
        cleanup()
        reject(observed.aborted ? observed.reason : cause)
      }
    )
  })
}

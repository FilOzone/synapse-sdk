import assert from 'assert'
import {
  type ChunkedEncryptOptions,
  type DecryptOptions,
  decrypt,
  decryptWith,
  encrypt,
  type KeyResolver,
} from '../src/aes-gcm-stream.ts'
import { KEY_SIZE, MIN_CHUNK_SIZE, TAG_SIZE } from '../src/constants.ts'
import { decodeEnvelope } from '../src/cose/decode.ts'
import {
  AuthenticationError,
  ExcessCiphertextError,
  InvalidRangeError,
  InvalidSourceLengthError,
  KeyResolutionError,
  MalformedEnvelopeError,
  NoUsableRecipientError,
  RecipientUnwrapError,
  TruncatedCiphertextError,
} from '../src/errors.ts'
import { decryptRange, decryptRangeWith, type RangeDecryptOptions } from '../src/range/decrypt.ts'
import { type ParseOptions, parse } from '../src/range/inspect.ts'
import { openExactRange, type RandomAccessSource, readEnvelope } from '../src/range/source.ts'
import { createA256KWUnwrapper } from '../src/recipients/index.ts'
import type { Unwrapper } from '../src/recipients/types.ts'
import { FIXED_CEK } from './aes-gcm-fixtures.ts'
import { deterministicPlaintext, readAllChunks, sourceOf } from './aes-gcm-stream-fixtures.ts'
import { concatBytes } from './cose-fixtures.ts'
import { neverCalledUnwrapper, pipeBytes, a256kwRecipient as recipient } from './helpers.ts'

const CHUNK_SIZE = MIN_CHUNK_SIZE
const STRIDE = CHUNK_SIZE + TAG_SIZE
const KEK_A = Uint8Array.from({ length: KEY_SIZE }, (_, i) => 0x40 + i)
const KID_A = Uint8Array.from([0xa1, 0xa2])
const KEK_B = Uint8Array.from({ length: KEY_SIZE }, (_, i) => 0x80 + i)
const KID_B = Uint8Array.from([0xb1, 0xb2])

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolveFn: ((value: T) => void) | undefined
  let rejectFn: ((reason?: unknown) => void) | undefined
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res
    rejectFn = rej
  })
  return {
    promise,
    resolve: (value: T) => resolveFn?.(value),
    reject: (reason?: unknown) => rejectFn?.(reason),
  }
}

/** Flush queued microtasks and a macrotask so any stray late work would surface. */
function flushTasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function encryptChunked(plaintext: Uint8Array, extra: Partial<ChunkedEncryptOptions> = {}): Promise<Uint8Array> {
  return pipeBytes(encrypt({ cek: new Uint8Array(FIXED_CEK), chunkSize: CHUNK_SIZE, ...extra }), plaintext)
}

const trackedSignals = new WeakMap<AbortSignal, Set<EventListenerOrEventListenerObject>>()

function instrumentSignal(signal: AbortSignal, active: Set<EventListenerOrEventListenerObject>): void {
  const originalAdd = signal.addEventListener.bind(signal)
  const originalRemove = signal.removeEventListener.bind(signal)

  signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (type === 'abort') {
      active.add(listener)
    }
    return originalAdd(type, listener, options)
  }) as AbortSignal['addEventListener']

  signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) => {
    if (type === 'abort') {
      active.delete(listener)
    }
    return originalRemove(type, listener, options)
  }) as AbortSignal['removeEventListener']
}

/**
 * Wrap an AbortController's signal (and any `AbortSignal.any(...)` dependents
 * created from it) so tests can count active `'abort'` listeners and prove
 * none leak after operations settle.
 */
function trackedAbortController(): {
  controller: AbortController
  signal: AbortSignal
  activeAbortListeners: () => number
} {
  const controller = new AbortController()
  const { signal } = controller
  const active = new Set<EventListenerOrEventListenerObject>()
  trackedSignals.set(signal, active)
  instrumentSignal(signal, active)

  return { controller, signal, activeAbortListeners: () => active.size }
}

/** Spy on `crypto.subtle.importKey` calls for the duration of `fn`. */
async function countImportKeyCalls<T>(fn: (getCount: () => number) => Promise<T>): Promise<T> {
  let calls = 0
  const original = globalThis.crypto.subtle.importKey
  globalThis.crypto.subtle.importKey = ((...args: Parameters<SubtleCrypto['importKey']>) => {
    calls++
    return original.apply(globalThis.crypto.subtle, args)
  }) as SubtleCrypto['importKey']
  try {
    return await fn(() => calls)
  } finally {
    globalThis.crypto.subtle.importKey = original
  }
}

describe('AbortSignal support', () => {
  const originalAbortSignalAny = AbortSignal.any
  before(() => {
    if (typeof originalAbortSignalAny === 'function') {
      AbortSignal.any = ((signals: Iterable<AbortSignal>) => {
        const list = Array.from(signals)
        const dependent = originalAbortSignalAny.call(AbortSignal, list)
        for (const sourceSignal of list) {
          const active = trackedSignals.get(sourceSignal)
          if (active !== undefined) {
            trackedSignals.set(dependent, active)
            instrumentSignal(dependent, active)
          }
        }
        return dependent
      }) as typeof AbortSignal.any
    }
  })
  after(() => {
    AbortSignal.any = originalAbortSignalAny
  })
  describe('options validation', () => {
    it('rejects non-object options on all four entry points', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100), { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      for (const bad of [null, 'nope', 42, []] as unknown[]) {
        assert.throws(() => decrypt(new Uint8Array(FIXED_CEK), bad as DecryptOptions), MalformedEnvelopeError)
        assert.throws(() => decryptWith(unwrapper, bad as DecryptOptions), MalformedEnvelopeError)
        await assert.rejects(
          decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, bad as RangeDecryptOptions),
          MalformedEnvelopeError
        )
        await assert.rejects(
          decryptRangeWith(encoded, unwrapper, { offset: 0 }, bad as RangeDecryptOptions),
          MalformedEnvelopeError
        )
      }
    })

    it('rejects non-AbortSignal values in options.signal on all four entry points', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100), { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      for (const badSignal of [
        null,
        'abort',
        123,
        {},
        { aborted: false },
        Object.create(AbortSignal.prototype),
      ] as unknown[]) {
        assert.throws(
          () => decrypt(new Uint8Array(FIXED_CEK), { signal: badSignal as AbortSignal }),
          MalformedEnvelopeError
        )
        assert.throws(() => decryptWith(unwrapper, { signal: badSignal as AbortSignal }), MalformedEnvelopeError)
        await assert.rejects(
          decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: badSignal as AbortSignal }),
          MalformedEnvelopeError
        )
        await assert.rejects(
          decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: badSignal as AbortSignal }),
          MalformedEnvelopeError
        )
      }
    })

    it('reads options.signal exactly once on each entry point', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100), { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      function countingOptions(): { options: DecryptOptions & RangeDecryptOptions; reads: () => number } {
        let reads = 0
        const { signal } = new AbortController()
        return {
          options: {
            get signal() {
              reads++
              return signal
            },
          },
          reads: () => reads,
        }
      }

      const o1 = countingOptions()
      await pipeBytes(decrypt(new Uint8Array(FIXED_CEK), o1.options), encoded)
      assert.strictEqual(o1.reads(), 1)

      const o2 = countingOptions()
      await pipeBytes(decryptWith(unwrapper, o2.options), encoded)
      assert.strictEqual(o2.reads(), 1)

      const o3 = countingOptions()
      const r3 = await decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, o3.options)
      await readAllChunks(r3.stream)
      assert.strictEqual(o3.reads(), 1)

      const o4 = countingOptions()
      const r4 = await decryptRangeWith(encoded, unwrapper, { offset: 0 }, o4.options)
      await readAllChunks(r4.stream)
      assert.strictEqual(o4.reads(), 1)
    })
  })

  describe('pre-aborted signal on all four entry points', () => {
    const reasons: Array<[string, () => unknown]> = [
      ['a custom Error', () => new Error('custom abort error')],
      ['a string reason', () => 'cancelled by user'],
      ['null reason', () => null],
      ['default AbortError DOMException', () => undefined],
    ]

    for (const [label, makeReason] of reasons) {
      it(`decryptRange rejects immediately with exact signal.reason (${label}), without opening source or importing key`, async () => {
        const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
        const info = await parse(encoded)
        assert.strictEqual(info.scheme, 'chunked')
        if (info.scheme !== 'chunked') return

        let openCalls = 0
        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange() {
            openCalls++
            return sourceOf([])
          },
        }

        const controller = new AbortController()
        const custom = makeReason()
        if (custom === undefined) {
          controller.abort()
        } else {
          controller.abort(custom)
        }
        const expectedReason = controller.signal.reason

        await countImportKeyCalls(async (getImportCalls) => {
          await assert.rejects(
            decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: controller.signal }),
            (err) => err === expectedReason
          )
          await assert.rejects(
            decryptRange(
              source,
              new Uint8Array(FIXED_CEK),
              { offset: 0 },
              { params: info.params, signal: controller.signal }
            ),
            (err) => err === expectedReason
          )
          assert.strictEqual(openCalls, 0)
          assert.strictEqual(getImportCalls(), 0)
        })
      })

      it(`decryptRangeWith rejects immediately with exact signal.reason (${label}), without opening source or calling unwrapper`, async () => {
        const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2), {
          recipients: [recipient(KEK_A, KID_A)],
        })
        const info = await parse(encoded)
        assert.strictEqual(info.scheme, 'chunked')
        if (info.scheme !== 'chunked') return

        let openCalls = 0
        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange() {
            openCalls++
            return sourceOf([])
          },
        }
        const { unwrapper, assertNeverCalled } = neverCalledUnwrapper()

        const controller = new AbortController()
        const custom = makeReason()
        if (custom === undefined) {
          controller.abort()
        } else {
          controller.abort(custom)
        }
        const expectedReason = controller.signal.reason

        await countImportKeyCalls(async (getImportCalls) => {
          await assert.rejects(
            decryptRangeWith(source, unwrapper, { offset: 0 }, { signal: controller.signal }),
            (err) => err === expectedReason
          )
          await assert.rejects(
            decryptRangeWith(source, unwrapper, { offset: 0 }, { params: info.params, signal: controller.signal }),
            (err) => err === expectedReason
          )
          assert.strictEqual(openCalls, 0)
          assertNeverCalled()
          assert.strictEqual(getImportCalls(), 0)
        })
      })

      it(`decrypt (direct CEK and KeyResolver) errors immediately with exact signal.reason (${label})`, async () => {
        const encoded = await encryptChunked(deterministicPlaintext(200))
        const controller = new AbortController()
        const custom = makeReason()
        if (custom === undefined) {
          controller.abort()
        } else {
          controller.abort(custom)
        }
        const expectedReason = controller.signal.reason

        let resolverCalls = 0
        const resolver: KeyResolver = () => {
          resolverCalls++
          return new Uint8Array(FIXED_CEK)
        }

        await countImportKeyCalls(async (getImportCalls) => {
          for (const key of [new Uint8Array(FIXED_CEK), resolver] as const) {
            const pair = decrypt(key, { signal: controller.signal })
            await assert.rejects(pair.readable.getReader().read(), (err) => err === expectedReason)
            await assert.rejects(pair.writable.getWriter().write(encoded), (err) => err === expectedReason)

            const upstreamCancelled = deferred<unknown>()
            const upstream = new ReadableStream<Uint8Array>(
              {
                pull(c) {
                  c.enqueue(encoded)
                },
                cancel(reason) {
                  upstreamCancelled.resolve(reason)
                },
              },
              { highWaterMark: 0 }
            )
            const piped = upstream.pipeThrough(decrypt(key, { signal: controller.signal }))
            await assert.rejects(readAllChunks(piped), (err) => err === expectedReason)
            assert.strictEqual(await upstreamCancelled.promise, expectedReason)
          }
          assert.strictEqual(resolverCalls, 0)
          assert.strictEqual(getImportCalls(), 0)
        })
      })

      it(`decryptWith errors immediately with exact signal.reason (${label}), without calling unwrapper`, async () => {
        const encoded = await encryptChunked(deterministicPlaintext(200), {
          recipients: [recipient(KEK_A, KID_A)],
        })
        const controller = new AbortController()
        const custom = makeReason()
        if (custom === undefined) {
          controller.abort()
        } else {
          controller.abort(custom)
        }
        const expectedReason = controller.signal.reason

        const { unwrapper, assertNeverCalled } = neverCalledUnwrapper()

        await countImportKeyCalls(async (getImportCalls) => {
          const pair = decryptWith(unwrapper, { signal: controller.signal })
          await assert.rejects(pair.readable.getReader().read(), (err) => err === expectedReason)
          await assert.rejects(pair.writable.getWriter().write(encoded), (err) => err === expectedReason)

          const upstreamCancelled = deferred<unknown>()
          const upstream = new ReadableStream<Uint8Array>(
            {
              pull(c) {
                c.enqueue(encoded)
              },
              cancel(reason) {
                upstreamCancelled.resolve(reason)
              },
            },
            { highWaterMark: 0 }
          )
          const piped = upstream.pipeThrough(decryptWith(unwrapper, { signal: controller.signal }))
          await assert.rejects(readAllChunks(piped), (err) => err === expectedReason)
          assert.strictEqual(await upstreamCancelled.promise, expectedReason)

          assertNeverCalled()
          assert.strictEqual(getImportCalls(), 0)
        })
      })
    }
  })

  describe('decryptRange and decryptRangeWith setup aborts', () => {
    it('forwards signal to openRange, rejects promptly on abort while openRange hangs, and cancels late stream', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const openStarted = deferred<void>()
      const openGate = deferred<ReadableStream<Uint8Array>>()
      const lateCancelled = deferred<unknown>()
      let receivedSignal: AbortSignal | undefined

      const source: RandomAccessSource = {
        size: encoded.length,
        openRange(_offset, _length, signal) {
          receivedSignal = signal
          openStarted.resolve()
          return openGate.promise
        },
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const pending = decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
      await openStarted.promise
      assert.strictEqual(receivedSignal, signal)

      const reason = new Error('abort during pending envelope open')
      controller.abort(reason)
      await assert.rejects(pending, (err) => err === reason)
      assert.strictEqual(activeAbortListeners(), 0)

      // Source ignores signal and resolves late: late stream must still be cancelled.
      openGate.resolve(
        new ReadableStream<Uint8Array>({
          cancel(cancelReason) {
            lateCancelled.resolve(cancelReason)
          },
        })
      )
      assert.strictEqual(await lateCancelled.promise, reason)
    })

    it('aborts during a multi-span envelope read without opening subsequent spans and cancels active span stream', async () => {
      // Envelope larger than 4096 bytes so readEnvelope probes multiple spans.
      const encoded = await encryptChunked(deterministicPlaintext(100), {
        appMetadata: { note: 'x'.repeat(14800) },
      })
      const firstBlockSent = deferred<void>()
      const secondBlockGate = deferred<void>()
      const spanCancelled = deferred<unknown>()
      const openCalls: Array<{ offset: number; length: number; signal: AbortSignal | undefined }> = []

      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(offset, length, signal) {
          openCalls.push({ offset, length, signal })
          const slice = encoded.subarray(offset, offset + length)
          let step = 0
          return new ReadableStream<Uint8Array>(
            {
              async pull(streamController) {
                if (step === 0) {
                  step++
                  streamController.enqueue(slice.subarray(0, 128))
                  firstBlockSent.resolve()
                  return
                }
                await secondBlockGate.promise
                streamController.enqueue(slice.subarray(128))
                streamController.close()
              },
              cancel(cancelReason) {
                spanCancelled.resolve(cancelReason)
              },
            },
            { highWaterMark: 0 }
          )
        },
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const pending = decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
      await firstBlockSent.promise

      const reason = new Error('abort mid-envelope read')
      controller.abort(reason)
      await assert.rejects(pending, (err) => err === reason)
      assert.strictEqual(await spanCancelled.promise, reason)
      assert.strictEqual(openCalls.length, 1)
      assert.strictEqual(openCalls[0].signal, signal)
      assert.strictEqual(activeAbortListeners(), 0)

      secondBlockGate.resolve()
      await flushTasks()
    })

    it('rejects promptly on abort during pending unwrapper in decryptRangeWith, discards late key without import, and preserves signal.reason', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      const unwrapperEntered = deferred<void>()
      const unwrapperGate = deferred<Uint8Array>()
      let seenSignal: AbortSignal | undefined

      const unwrapper: Unwrapper = async (_recipients, signal) => {
        seenSignal = signal
        unwrapperEntered.resolve()
        return unwrapperGate.promise
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      await countImportKeyCalls(async (getImportCalls) => {
        const pending = decryptRangeWith(encoded, unwrapper, { offset: 0 }, { params: info.params, signal })
        await unwrapperEntered.promise
        assert.strictEqual(seenSignal, signal)

        const reason = new Error('abort while unwrapper pending')
        controller.abort(reason)
        await assert.rejects(pending, (err) => err === reason)
        assert.strictEqual(activeAbortListeners(), 0)

        // Unwrapper ignores signal and resolves late with a valid CEK: must NOT be imported.
        unwrapperGate.resolve(new Uint8Array(FIXED_CEK))
        await flushTasks()
        assert.strictEqual(getImportCalls(), 0)
      })
    })

    it('does not wrap an unwrapper rejection in RecipientUnwrapError when signal aborted', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const { controller, signal } = trackedAbortController()
      const reason = new Error('abort inside unwrapper')
      const unwrapper: Unwrapper = async (_recipients, sig) => {
        controller.abort(reason)
        throw sig?.reason ?? new Error('unexpected')
      }

      await assert.rejects(decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal }), (err) => err === reason)
    })

    it('built-in createA256KWUnwrapper stops remaining attempts when signal aborts', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200), {
        recipients: [recipient(KEK_A, KID_A), recipient(KEK_B, KID_B)],
      })
      const wrongKey1 = Uint8Array.from({ length: KEY_SIZE }, (_, i) => 0x10 + i)
      const wrongKey2 = Uint8Array.from({ length: KEY_SIZE }, (_, i) => 0x20 + i)
      const unwrapper = await createA256KWUnwrapper([{ kek: wrongKey1 }, { kek: wrongKey2 }, { kek: KEK_B }])

      const controller = new AbortController()
      const reason = new Error('abort during a256kw unwrap loop')
      let unwrapCalls = 0
      const originalUnwrapKey = globalThis.crypto.subtle.unwrapKey
      globalThis.crypto.subtle.unwrapKey = ((...args: Parameters<SubtleCrypto['unwrapKey']>) => {
        unwrapCalls++
        if (unwrapCalls === 1) {
          controller.abort(reason)
        }
        return originalUnwrapKey.apply(globalThis.crypto.subtle, args)
      }) as SubtleCrypto['unwrapKey']

      try {
        await assert.rejects(
          decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: controller.signal }),
          (err) => err === reason
        )
        await flushTasks()
        assert.strictEqual(unwrapCalls, 1)
      } finally {
        globalThis.crypto.subtle.unwrapKey = originalUnwrapKey
      }
    })
  })

  describe('decryptRange and decryptRangeWith aborts after RangeResult is returned', () => {
    it('errors the returned stream immediately if aborted before the first read, never opening ciphertext span', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      let openCalls = 0
      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange() {
          openCalls++
          return sourceOf([])
        },
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const result = await decryptRange(
        source,
        new Uint8Array(FIXED_CEK),
        { offset: 0 },
        { params: info.params, signal }
      )
      assert.strictEqual(activeAbortListeners(), 1)

      const reason = new Error('abort before first range read')
      controller.abort(reason)
      assert.strictEqual(activeAbortListeners(), 0)

      await assert.rejects(result.stream.getReader().read(), (err) => err === reason)
      assert.strictEqual(openCalls, 0)
    })

    it('rejects promptly when aborted during pending lazy ciphertext openRange and cancels late stream', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      const openStarted = deferred<void>()
      const openGate = deferred<ReadableStream<Uint8Array>>()
      const lateCancelled = deferred<unknown>()
      let seenSignal: AbortSignal | undefined

      const source: RandomAccessSource = {
        size: encoded.length,
        openRange(_offset, _length, signal) {
          seenSignal = signal
          openStarted.resolve()
          return openGate.promise
        },
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const result = await decryptRange(
        source,
        new Uint8Array(FIXED_CEK),
        { offset: 0 },
        { params: info.params, signal }
      )
      const pendingRead = result.stream.getReader().read()
      await openStarted.promise
      assert.ok(seenSignal instanceof AbortSignal)
      assert.strictEqual(seenSignal.aborted, false)

      const reason = new Error('abort during lazy ciphertext open')
      controller.abort(reason)
      await assert.rejects(pendingRead, (err) => err === reason)
      assert.strictEqual(seenSignal.aborted, true)
      assert.strictEqual(seenSignal.reason, reason)
      assert.strictEqual(activeAbortListeners(), 0)

      openGate.resolve(
        new ReadableStream<Uint8Array>({
          cancel(cancelReason) {
            lateCancelled.resolve(cancelReason)
          },
        })
      )
      assert.strictEqual(await lateCancelled.promise, reason)
    })

    it('errors an already-open range stream while reading chunk 1, cancels the source, and emits no post-abort plaintext', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 3)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])
      const envelopeLength = decodeEnvelope(encoded).envelopeLength

      for (const mode of ['direct', 'with'] as const) {
        const chunk1Started = deferred<void>()
        const chunk1Gate = deferred<void>()
        let cancelReason: unknown = Symbol('not-cancelled')
        let seenSignal: AbortSignal | undefined

        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange(offset, length, signal) {
            seenSignal = signal
            const slice = encoded.subarray(offset, offset + length)
            if (offset < envelopeLength) {
              return sourceOf([slice])
            }
            let chunkIndex = 0
            return new ReadableStream<Uint8Array>(
              {
                async pull(streamController) {
                  if (chunkIndex === 0) {
                    chunkIndex++
                    streamController.enqueue(slice.subarray(0, STRIDE))
                    return
                  }
                  chunk1Started.resolve()
                  await chunk1Gate.promise
                  streamController.enqueue(slice.subarray(STRIDE))
                  streamController.close()
                },
                cancel(reason) {
                  cancelReason = reason
                },
              },
              { highWaterMark: 0 }
            )
          },
        }

        const { controller, signal, activeAbortListeners } = trackedAbortController()
        const result =
          mode === 'direct'
            ? await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
            : await decryptRangeWith(source, unwrapper, { offset: 0 }, { signal })

        const reader = result.stream.getReader()
        const first = await reader.read()
        assert.strictEqual(first.done, false)
        assert.deepStrictEqual(first.value, plaintext.subarray(0, CHUNK_SIZE))
        assert.ok(seenSignal instanceof AbortSignal)
        assert.strictEqual(seenSignal.aborted, false)

        const secondRead = reader.read()
        await chunk1Started.promise

        const reason = new Error(`abort active range stream (${mode})`)
        controller.abort(reason)
        await assert.rejects(secondRead, (err) => err === reason)
        assert.strictEqual(seenSignal.aborted, true)
        assert.strictEqual(seenSignal.reason, reason)
        assert.strictEqual(cancelReason, reason)
        assert.strictEqual(activeAbortListeners(), 0)

        chunk1Gate.resolve()
        await flushTasks()
      }
    })

    it('cancels an already-open range source immediately when aborted while idle between reads', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 3)
      const encoded = await encryptChunked(plaintext)
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      let cancelReason: unknown = Symbol('not-cancelled')
      // Intentionally a 2-argument adapter (ignores signal).
      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(offset, length) {
          const slice = encoded.subarray(offset, offset + length)
          let sent = 0
          return new ReadableStream<Uint8Array>(
            {
              pull(streamController) {
                if (sent >= slice.length) {
                  streamController.close()
                  return
                }
                const next = Math.min(sent + STRIDE, slice.length)
                streamController.enqueue(slice.subarray(sent, next))
                sent = next
              },
              cancel(reason) {
                cancelReason = reason
              },
            },
            { highWaterMark: 0 }
          )
        },
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const result = await decryptRange(
        source,
        new Uint8Array(FIXED_CEK),
        { offset: 0 },
        { params: info.params, signal }
      )
      const reader = result.stream.getReader()

      // Read chunk 0, then stay idle before reading chunk 1.
      const first = await reader.read()
      assert.strictEqual(first.done, false)
      assert.deepStrictEqual(first.value, plaintext.subarray(0, CHUNK_SIZE))

      const reason = new Error('abort idle open range stream')
      controller.abort(reason)
      // Source stream is cancelled right away without waiting for another read().
      assert.strictEqual(cancelReason, reason)
      assert.strictEqual(activeAbortListeners(), 0)

      await assert.rejects(reader.read(), (err) => err === reason)
    })

    it('emits no plaintext when aborted while crypto.subtle.decrypt is in flight on a range stream', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 2)
      const encoded = await encryptChunked(plaintext)
      const decryptEntered = deferred<void>()
      const decryptGate = deferred<void>()

      const originalDecrypt = globalThis.crypto.subtle.decrypt
      globalThis.crypto.subtle.decrypt = (async (...args: Parameters<SubtleCrypto['decrypt']>) => {
        decryptEntered.resolve()
        await decryptGate.promise
        return originalDecrypt.apply(globalThis.crypto.subtle, args)
      }) as SubtleCrypto['decrypt']

      try {
        const { controller, signal, activeAbortListeners } = trackedAbortController()
        const result = await decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
        const reader = result.stream.getReader()
        const pendingRead = reader.read()
        await decryptEntered.promise

        const reason = new Error('abort mid-decrypt')
        controller.abort(reason)
        await assert.rejects(pendingRead, (err) => err === reason)
        assert.strictEqual(activeAbortListeners(), 0)

        decryptGate.resolve()
        await flushTasks()
      } finally {
        globalThis.crypto.subtle.decrypt = originalDecrypt
      }
    })
  })

  describe('decrypt and decryptWith active stream aborts', () => {
    it('errors both sides and unblocks a pending write when aborted before envelope completes', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const { writable, readable } = decrypt(new Uint8Array(FIXED_CEK), { signal })

      const writer = writable.getWriter()
      const reader = readable.getReader()
      await writer.write(encoded.subarray(0, 4)) // partial envelope

      const pendingRead = reader.read()
      const reason = new Error('abort during envelope intake')
      controller.abort(reason)

      await assert.rejects(pendingRead, (err) => err === reason)
      await assert.rejects(writer.write(encoded.subarray(4, 10)), (err) => err === reason)
      assert.strictEqual(activeAbortListeners(), 0)
    })

    it('unblocks a backpressured write immediately on abort', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 3))
      const { controller, signal, activeAbortListeners } = trackedAbortController()
      const { writable, readable } = decrypt(new Uint8Array(FIXED_CEK), { signal })

      const writer = writable.getWriter()
      // Writing multiple chunks without a reader leaves write() pending on framer backpressure.
      const pendingWrite = writer.write(encoded)
      await flushTasks()

      const reason = new Error('abort while write is backpressured')
      controller.abort(reason)

      await assert.rejects(pendingWrite, (err) => err === reason)
      await assert.rejects(readable.getReader().read(), (err) => err === reason)
      assert.strictEqual(activeAbortListeners(), 0)
    })

    it('aborts decrypt while KeyResolver is pending, aborts resolver signal with reason, unblocks write, and discards late key without import', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 3))
      const resolverEntered = deferred<void>()
      const resolverGate = deferred<Uint8Array>()
      let seenSignal: AbortSignal | undefined

      const resolver: KeyResolver = async (_info, sig) => {
        seenSignal = sig
        resolverEntered.resolve()
        return resolverGate.promise
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      await countImportKeyCalls(async (getImportCalls) => {
        const { writable, readable } = decrypt(resolver, { signal })
        const writer = writable.getWriter()
        const reader = readable.getReader()

        const pendingWrite = writer.write(encoded)
        pendingWrite.catch(() => undefined)
        const pendingRead = reader.read()
        await resolverEntered.promise
        assert.ok(seenSignal instanceof AbortSignal)
        assert.strictEqual(seenSignal.aborted, false)

        const reason = new Error('abort while KeyResolver pending')
        controller.abort(reason)

        await assert.rejects(pendingRead, (err) => err === reason)
        await assert.rejects(pendingWrite, (err) => err === reason)
        assert.strictEqual(seenSignal.aborted, true)
        assert.strictEqual(seenSignal.reason, reason)
        assert.strictEqual(activeAbortListeners(), 0)

        // Resolver ignores signal and resolves late: key must not be imported or zeroed.
        const lateKey = new Uint8Array(FIXED_CEK)
        const lateKeySnapshot = new Uint8Array(lateKey)
        resolverGate.resolve(lateKey)
        await flushTasks()
        assert.strictEqual(getImportCalls(), 0)
        assert.deepStrictEqual(lateKey, lateKeySnapshot)
      })
    })

    it('aborts the KeyResolver signal on reader cancel even when options.signal stays unaborted, cleaning up listeners', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const resolverEntered = deferred<void>()
      let seenSignal: AbortSignal | undefined

      const resolver: KeyResolver = (_info, sig) => {
        seenSignal = sig
        resolverEntered.resolve()
        return new Promise<Uint8Array>(() => {
          // Stays pending until cancel.
        })
      }

      const { signal, activeAbortListeners } = trackedAbortController()
      const { writable, readable } = decrypt(resolver, { signal })
      const writer = writable.getWriter()
      await writer.write(encoded.subarray(0, decodeEnvelope(encoded).envelopeLength))

      const reader = readable.getReader()
      const pendingRead = reader.read()
      await resolverEntered.promise

      const cancelReason = new Error('cancel with unaborted options.signal')
      await reader.cancel(cancelReason)
      await pendingRead

      assert.ok(seenSignal instanceof AbortSignal)
      assert.strictEqual(seenSignal.aborted, true)
      assert.strictEqual(seenSignal.reason, cancelReason)
      assert.strictEqual(signal.aborted, false)
      assert.strictEqual(activeAbortListeners(), 0)
    })

    it('does not wrap KeyResolver rejection in KeyResolutionError when signal aborted', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100))
      const { controller, signal } = trackedAbortController()
      const reason = new Error('abort inside KeyResolver')
      const resolver: KeyResolver = (_info, sig) => {
        controller.abort(reason)
        throw sig.reason
      }

      await assert.rejects(pipeBytes(decrypt(resolver, { signal }), encoded), (err) => err === reason)
    })

    it('aborts decryptWith while Unwrapper is pending, aborts unwrapper signal with reason, unblocks write, and discards late key without import', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 3), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const unwrapperEntered = deferred<void>()
      const unwrapperGate = deferred<Uint8Array>()
      let seenSignal: AbortSignal | undefined

      const unwrapper: Unwrapper = async (_recipients, sig) => {
        seenSignal = sig
        unwrapperEntered.resolve()
        return unwrapperGate.promise
      }

      const { controller, signal, activeAbortListeners } = trackedAbortController()
      await countImportKeyCalls(async (getImportCalls) => {
        const { writable, readable } = decryptWith(unwrapper, { signal })
        const writer = writable.getWriter()
        const reader = readable.getReader()

        const pendingWrite = writer.write(encoded)
        pendingWrite.catch(() => undefined)
        const pendingRead = reader.read()
        await unwrapperEntered.promise
        assert.ok(seenSignal instanceof AbortSignal)
        assert.strictEqual(seenSignal.aborted, false)

        const reason = new Error('abort while Unwrapper pending')
        controller.abort(reason)

        await assert.rejects(pendingRead, (err) => err === reason)
        await assert.rejects(pendingWrite, (err) => err === reason)
        assert.strictEqual(seenSignal.aborted, true)
        assert.strictEqual(seenSignal.reason, reason)
        assert.strictEqual(activeAbortListeners(), 0)

        // Unwrapper ignores signal and resolves late: key must not be imported or zeroed.
        const lateKey = new Uint8Array(FIXED_CEK)
        const lateKeySnapshot = new Uint8Array(lateKey)
        unwrapperGate.resolve(lateKey)
        await flushTasks()
        assert.strictEqual(getImportCalls(), 0)
        assert.deepStrictEqual(lateKey, lateKeySnapshot)
      })
    })

    it('aborts active decrypt and decryptWith mid-stream after chunk 0, cancelling upstream source and emitting no further plaintext', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 3)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const envelopeLength = decodeEnvelope(encoded).envelopeLength
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      for (const mode of ['decrypt', 'decryptWith'] as const) {
        const chunk1Requested = deferred<void>()
        const upstreamCancelled = deferred<unknown>()
        let step = 0
        const upstream = new ReadableStream<Uint8Array>(
          {
            pull(streamController) {
              if (step === 0) {
                step++
                // Deliver envelope + chunk 0 + first byte of chunk 1 so chunk 0 is known non-final.
                streamController.enqueue(encoded.subarray(0, envelopeLength + STRIDE + 1))
                return
              }
              // Leave the stream open with no data yet so cancel() fires immediately on abort.
              chunk1Requested.resolve()
            },
            cancel(reason) {
              upstreamCancelled.resolve(reason)
            },
          },
          { highWaterMark: 0 }
        )

        const { controller, signal, activeAbortListeners } = trackedAbortController()
        const transform =
          mode === 'decrypt' ? decrypt(new Uint8Array(FIXED_CEK), { signal }) : decryptWith(unwrapper, { signal })
        const reader = upstream.pipeThrough(transform).getReader()

        const first = await reader.read()
        assert.strictEqual(first.done, false)
        assert.deepStrictEqual(first.value, plaintext.subarray(0, CHUNK_SIZE))

        const secondRead = reader.read()
        await chunk1Requested.promise

        const reason = new Error(`abort active ${mode} mid-stream`)
        controller.abort(reason)
        await assert.rejects(secondRead, (err) => err === reason)
        assert.strictEqual(await upstreamCancelled.promise, reason)
        assert.strictEqual(activeAbortListeners(), 0)
      }
    })

    it('emits no plaintext when aborted while crypto.subtle.decrypt is in flight on decrypt()', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 2)
      const encoded = await encryptChunked(plaintext)
      const decryptEntered = deferred<void>()
      const decryptGate = deferred<void>()

      const originalDecrypt = globalThis.crypto.subtle.decrypt
      globalThis.crypto.subtle.decrypt = (async (...args: Parameters<SubtleCrypto['decrypt']>) => {
        decryptEntered.resolve()
        await decryptGate.promise
        return originalDecrypt.apply(globalThis.crypto.subtle, args)
      }) as SubtleCrypto['decrypt']

      try {
        const { controller, signal, activeAbortListeners } = trackedAbortController()
        const { writable, readable } = decrypt(new Uint8Array(FIXED_CEK), { signal })
        const writer = writable.getWriter()
        const writeDone = writer.write(encoded)
        writeDone.catch(() => undefined)
        const closeDone = writer.close()
        closeDone.catch(() => undefined)

        const pendingRead = readable.getReader().read()
        await decryptEntered.promise

        const reason = new Error('abort mid-stream decrypt')
        controller.abort(reason)
        await assert.rejects(pendingRead, (err) => err === reason)
        assert.strictEqual(activeAbortListeners(), 0)

        decryptGate.resolve()
        await flushTasks()
      } finally {
        globalThis.crypto.subtle.decrypt = originalDecrypt
      }
    })
  })

  describe('non-abort behavior, backward compatibility, and listener cleanup', () => {
    it('omits trailing undefined signal for setup openRange/decryptRangeWith and passes an AbortSignal to streaming callbacks', async () => {
      const plaintext = deterministicPlaintext(200)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const realUnwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      const openRangeArgCounts: number[] = []
      let ciphertextSignal: AbortSignal | undefined
      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(...args) {
          openRangeArgCounts.push(args.length)
          if (args.length === 3) {
            ciphertextSignal = args[2]
          }
          return sourceOf([encoded.subarray(args[0], args[0] + args[1])])
        },
      }
      const rangeRes = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 })
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(rangeRes.stream))), plaintext)
      // Envelope read (setup) omits signal when none is supplied; ciphertext stream supplies its cancel-aware signal.
      assert.deepStrictEqual(openRangeArgCounts, [2, 3])
      assert.ok(ciphertextSignal instanceof AbortSignal)
      assert.strictEqual(ciphertextSignal.aborted, false)

      let rangeUnwrapperArgCount = -1
      const rangeUnwrapper: Unwrapper = async (...args) => {
        rangeUnwrapperArgCount = args.length
        return realUnwrapper(args[0])
      }
      const rangeWithRes = await decryptRangeWith(encoded, rangeUnwrapper, { offset: 0 })
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(rangeWithRes.stream))), plaintext)
      assert.strictEqual(rangeUnwrapperArgCount, 1)

      let resolverArgCount = -1
      let resolverSignal: AbortSignal | undefined
      const resolver: KeyResolver = (...args) => {
        resolverArgCount = args.length
        resolverSignal = args[1]
        return new Uint8Array(FIXED_CEK)
      }
      assert.deepStrictEqual(await pipeBytes(decrypt(resolver), encoded), plaintext)
      assert.strictEqual(resolverArgCount, 2)
      assert.ok(resolverSignal instanceof AbortSignal)
      assert.strictEqual(resolverSignal.aborted, false)

      let unwrapperArgCount = -1
      let unwrapperSignal: AbortSignal | undefined
      const unwrapper: Unwrapper = async (...args) => {
        unwrapperArgCount = args.length
        unwrapperSignal = args[1]
        return realUnwrapper(args[0])
      }
      assert.deepStrictEqual(await pipeBytes(decryptWith(unwrapper), encoded), plaintext)
      assert.strictEqual(unwrapperArgCount, 2)
      assert.ok(unwrapperSignal instanceof AbortSignal)
      assert.strictEqual(unwrapperSignal.aborted, false)
    })

    it('preserves existing error wrappers when failures occur while an unaborted signal is active', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const tag16 = await encryptChunked(deterministicPlaintext(200))
      const wrongCek = Uint8Array.from(FIXED_CEK, (b) => b ^ 0xff)
      const boom = new Error('boom')

      const { signal, activeAbortListeners } = trackedAbortController()

      // KeyResolutionError
      await assert.rejects(
        pipeBytes(
          decrypt(
            async () => {
              throw boom
            },
            { signal }
          ),
          encoded
        ),
        (err: unknown) => err instanceof KeyResolutionError && err.cause === boom
      )
      assert.strictEqual(activeAbortListeners(), 0)

      // RecipientUnwrapError (stream + range)
      await assert.rejects(
        pipeBytes(
          decryptWith(
            async () => {
              throw boom
            },
            { signal }
          ),
          encoded
        ),
        (err: unknown) => err instanceof RecipientUnwrapError && err.cause === boom
      )
      assert.strictEqual(activeAbortListeners(), 0)

      await assert.rejects(
        decryptRangeWith(
          encoded,
          async () => {
            throw boom
          },
          { offset: 0 },
          { signal }
        ),
        (err: unknown) => err instanceof RecipientUnwrapError && err.cause === boom
      )
      assert.strictEqual(activeAbortListeners(), 0)

      // NoUsableRecipientError (tag-16)
      await assert.rejects(
        decryptRangeWith(tag16, async () => new Uint8Array(FIXED_CEK), { offset: 0 }, { signal }),
        NoUsableRecipientError
      )
      assert.strictEqual(activeAbortListeners(), 0)

      // AuthenticationError (stream + range)
      await assert.rejects(pipeBytes(decrypt(wrongCek, { signal }), encoded), AuthenticationError)
      assert.strictEqual(activeAbortListeners(), 0)

      const badRange = await decryptRange(encoded, wrongCek, { offset: 0 }, { signal })
      await assert.rejects(readAllChunks(badRange.stream), AuthenticationError)
      assert.strictEqual(activeAbortListeners(), 0)

      // InvalidRangeError
      await assert.rejects(
        decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: -1, length: 5 }, { signal }),
        InvalidRangeError
      )
      assert.strictEqual(activeAbortListeners(), 0)

      // Transport error from source.openRange propagates unchanged
      const transportError = new Error('network down')
      const failingSource: RandomAccessSource = {
        size: encoded.length,
        openRange: () => Promise.reject(transportError),
      }
      await assert.rejects(
        decryptRange(failingSource, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal }),
        (err) => err === transportError
      )
      assert.strictEqual(activeAbortListeners(), 0)
    })

    it('cleans up abort listeners on normal completion, consumer cancel, and writable abort', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 2)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])
      const { signal, activeAbortListeners } = trackedAbortController()

      // Normal completion across all four entry points.
      assert.deepStrictEqual(await pipeBytes(decrypt(new Uint8Array(FIXED_CEK), { signal }), encoded), plaintext)
      assert.strictEqual(activeAbortListeners(), 0)

      assert.deepStrictEqual(await pipeBytes(decryptWith(unwrapper, { signal }), encoded), plaintext)
      assert.strictEqual(activeAbortListeners(), 0)

      const range1 = await decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(range1.stream))), plaintext)
      assert.strictEqual(activeAbortListeners(), 0)

      const range2 = await decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal })
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(range2.stream))), plaintext)
      assert.strictEqual(activeAbortListeners(), 0)

      // Consumer reader.cancel() on range stream and decrypt stream.
      const range3 = await decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
      await range3.stream.getReader().cancel(new Error('done early'))
      assert.strictEqual(activeAbortListeners(), 0)

      const stream1 = decrypt(new Uint8Array(FIXED_CEK), { signal })
      await stream1.readable.getReader().cancel(new Error('done early'))
      assert.strictEqual(activeAbortListeners(), 0)

      // Writable writer.abort() on decrypt stream.
      const stream2 = decrypt(new Uint8Array(FIXED_CEK), { signal })
      await stream2.writable.getWriter().abort(new Error('writer stopped'))
      assert.strictEqual(activeAbortListeners(), 0)
    })

    it('openExactRange and readEnvelope reject with exact signal.reason and clean up listeners', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200))
      const { controller, signal, activeAbortListeners } = trackedAbortController()

      // Pre-aborted readEnvelope and openExactRange.
      const reason = new Error('already aborted')
      controller.abort(reason)
      let openCalls = 0
      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange() {
          openCalls++
          return sourceOf([])
        },
      }
      await assert.rejects(readEnvelope(source, signal), (err) => err === reason)
      const range = openExactRange(source, 0, 10, signal)
      await assert.rejects(range.read(), (err) => err === reason)
      assert.strictEqual(openCalls, 0)
      assert.strictEqual(activeAbortListeners(), 0)
    })
  })

  describe('edge cases: hung cancel, short EOF, event spoofing, re-entrancy, A256KW zeroing, parse, and cross-realm signals', () => {
    it('parse and decryptRange without cached params settle promptly without waiting on a hung source cancel() after envelope decode', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))

      for (const mode of ['parse', 'decryptRange-no-signal', 'decryptRange-live-signal'] as const) {
        const cancelEntered = deferred<void>()
        const cancelGate = deferred<void>()
        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange(offset, length) {
            const slice = encoded.subarray(offset, offset + length)
            return new ReadableStream<Uint8Array>({
              start(streamController) {
                streamController.enqueue(slice)
              },
              async cancel() {
                cancelEntered.resolve()
                await cancelGate.promise
              },
            })
          },
        }

        if (mode === 'parse') {
          const info = await parse(source)
          assert.strictEqual(info.scheme, 'chunked')
        } else if (mode === 'decryptRange-no-signal') {
          const result = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 })
          assert.strictEqual(result.totalPlaintextLength, CHUNK_SIZE * 2)
        } else {
          const { signal, activeAbortListeners } = trackedAbortController()
          const result = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal })
          assert.strictEqual(result.totalPlaintextLength, CHUNK_SIZE * 2)
          assert.strictEqual(activeAbortListeners(), 1)
          await result.stream.cancel()
          assert.strictEqual(activeAbortListeners(), 0)
        }

        await cancelEntered.promise
        cancelGate.resolve()
        await flushTasks()
      }
    })

    it('decryptRange rejects immediately with InvalidSourceLengthError on oversized block without waiting on a hung source cancel()', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200))
      const cancelEntered = deferred<void>()
      const cancelGate = deferred<void>()

      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(_offset, length) {
          return new ReadableStream<Uint8Array>({
            start(streamController) {
              // Oversized block (> requested length) triggers InvalidSourceLengthError + cancel().
              streamController.enqueue(new Uint8Array(length + 10))
            },
            async cancel() {
              cancelEntered.resolve()
              await cancelGate.promise
            },
          })
        },
      }

      const controller = new AbortController()
      await assert.rejects(
        decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: controller.signal }),
        InvalidSourceLengthError
      )
      await cancelEntered.promise

      cancelGate.resolve()
      await flushTasks()
    })

    it('cancels the opened source when abort fires in the microtask between getReader() and read()', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200))
      const controller = new AbortController()
      const reason = new Error('abort between open and read')
      const cancelled = deferred<unknown>()

      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange() {
          const stream = new ReadableStream<Uint8Array>({
            pull() {
              return new Promise(() => {
                // Stays pending until cancelled.
              })
            },
            cancel(cancelReason) {
              cancelled.resolve(cancelReason)
            },
          })
          // Intercept getReader() so abort runs immediately after reader acquisition,
          // before openExactRange.read() resumes to call readValidated(reader).
          const originalGetReader = stream.getReader.bind(stream)
          stream.getReader = (() => {
            const reader = originalGetReader()
            queueMicrotask(() => controller.abort(reason))
            return reader
          }) as typeof stream.getReader
          return stream
        },
      }

      await assert.rejects(
        decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: controller.signal }),
        (err) => err === reason
      )
      assert.strictEqual(await cancelled.promise, reason)
    })

    it('aborts a pending KeyResolver immediately when writable closes with fewer ciphertext bytes than declared', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(1), { contentLength: 1 })
      const truncated = encoded.subarray(0, encoded.length - 1)
      const resolverEntered = deferred<void>()
      let seenSignal: AbortSignal | undefined

      const resolver: KeyResolver = (_info, sig) => {
        seenSignal = sig
        resolverEntered.resolve()
        return new Promise<Uint8Array>(() => {
          // Never resolves on its own.
        })
      }

      const { writable, readable } = decrypt(resolver)
      const writer = writable.getWriter()
      const reader = readable.getReader()
      await writer.write(truncated)
      const pendingRead = reader.read()
      await resolverEntered.promise

      await assert.rejects(writer.close(), TruncatedCiphertextError)
      await assert.rejects(pendingRead, TruncatedCiphertextError)
      assert.ok(seenSignal instanceof AbortSignal)
      assert.strictEqual(seenSignal.aborted, true)
      assert.ok(seenSignal.reason instanceof TruncatedCiphertextError)
    })

    it('ignores synthetic abort events on live signals and still observes real aborts after stopImmediatePropagation()', async () => {
      const plaintext = deterministicPlaintext(200)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      // 1. Synthetic Event('abort') must NOT abort decrypt / decryptWith / decryptRange / parse.
      const liveController = new AbortController()
      const { writable, readable } = decrypt(new Uint8Array(FIXED_CEK), { signal: liveController.signal })
      liveController.signal.dispatchEvent(new Event('abort'))
      assert.strictEqual(liveController.signal.aborted, false)
      assert.deepStrictEqual(await pipeBytes({ writable, readable }, encoded), plaintext)

      const rangeRes = await decryptRange(
        encoded,
        new Uint8Array(FIXED_CEK),
        { offset: 0 },
        {
          signal: liveController.signal,
        }
      )
      liveController.signal.dispatchEvent(new Event('abort'))
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(rangeRes.stream))), plaintext)

      const info = await parse(encoded, { signal: liveController.signal })
      assert.strictEqual(info.scheme, 'chunked')

      // 2. An earlier listener calling stopImmediatePropagation() must NOT block real abort(null).
      const blockedController = new AbortController()
      blockedController.signal.addEventListener('abort', (event) => {
        event.stopImmediatePropagation()
      })
      const resolverEntered = deferred<void>()
      const blockedPair = decrypt(
        (_info, _sig) => {
          resolverEntered.resolve()
          return new Promise<Uint8Array>(() => {
            // Stays pending until aborted.
          })
        },
        { signal: blockedController.signal }
      )
      const writer = blockedPair.writable.getWriter()
      await writer.write(encoded.subarray(0, decodeEnvelope(encoded).envelopeLength))
      const pendingRead = blockedPair.readable.getReader().read()
      await resolverEntered.promise

      blockedController.abort(null)
      await assert.rejects(pendingRead, (err) => err === null)
      await assert.rejects(writer.closed, (err) => err === null)

      // Also verify decryptWith with stopImmediatePropagation().
      const blockedWithController = new AbortController()
      blockedWithController.signal.addEventListener('abort', (event) => {
        event.stopImmediatePropagation()
      })
      const blockedRange = await decryptRangeWith(
        encoded,
        unwrapper,
        { offset: 0 },
        {
          signal: blockedWithController.signal,
        }
      )
      blockedWithController.abort(null)
      await assert.rejects(blockedRange.stream.getReader().read(), (err) => err === null)
    })

    it('preserves exact signal.reason on both sides even if a resolver abort listener calls writer.abort() or reader.cancel()', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))

      for (const action of ['writerAbort', 'readerCancel'] as const) {
        const resolverEntered = deferred<void>()
        const controller = new AbortController()
        let writerRef: WritableStreamDefaultWriter<Uint8Array> | undefined
        let readerRef: ReadableStreamDefaultReader<Uint8Array> | undefined

        const resolver: KeyResolver = (_info, sig) => {
          sig.addEventListener('abort', () => {
            if (action === 'writerAbort') {
              void writerRef?.abort(new Error('resolver cleanup abort')).catch(() => undefined)
            } else {
              void readerRef?.cancel(new Error('resolver cleanup cancel')).catch(() => undefined)
            }
          })
          resolverEntered.resolve()
          return new Promise<Uint8Array>(() => {
            // Stays pending until aborted.
          })
        }

        const { writable, readable } = decrypt(resolver, { signal: controller.signal })
        writerRef = writable.getWriter()
        readerRef = readable.getReader()
        const pendingWrite = writerRef.write(encoded)
        pendingWrite.catch(() => undefined)
        const pendingRead = readerRef.read()
        await resolverEntered.promise

        const callerReason = new Error(`caller abort (${action})`)
        controller.abort(callerReason)

        await assert.rejects(pendingRead, (err) => err === callerReason)
        await assert.rejects(pendingWrite, (err) => err === callerReason)
        await assert.rejects(writerRef.closed, (err) => err === callerReason)
      }
    })

    it('decryptWith aborts the Unwrapper signal on reader.cancel() with or without options.signal', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const envelopeLength = decodeEnvelope(encoded).envelopeLength

      for (const withOptionsSignal of [false, true]) {
        const unwrapperEntered = deferred<void>()
        let seenSignal: AbortSignal | undefined
        const unwrapper: Unwrapper = (_recipients, sig) => {
          seenSignal = sig
          unwrapperEntered.resolve()
          return new Promise<Uint8Array | undefined>(() => {
            // Stays pending until cancelled.
          })
        }

        const externalController = new AbortController()
        const { writable, readable } = withOptionsSignal
          ? decryptWith(unwrapper, { signal: externalController.signal })
          : decryptWith(unwrapper)
        const writer = writable.getWriter()
        await writer.write(encoded.subarray(0, envelopeLength))

        const reader = readable.getReader()
        const pendingRead = reader.read()
        await unwrapperEntered.promise

        const cancelReason = new Error(`cancel decryptWith (${withOptionsSignal})`)
        await reader.cancel(cancelReason)
        await pendingRead

        assert.ok(seenSignal instanceof AbortSignal)
        assert.strictEqual(seenSignal.aborted, true)
        assert.strictEqual(seenSignal.reason, cancelReason)
        assert.strictEqual(externalController.signal.aborted, false)
      }
    })

    it('built-in createA256KWUnwrapper skips exportKey when aborted during unwrapKey and zeroes exported bytes on abort or after import', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200), {
        recipients: [recipient(KEK_A, KID_A)],
      })
      const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      // 1. Abort while unwrapKey is in flight: exportKey must never be called.
      {
        const unwrapEntered = deferred<void>()
        const unwrapGate = deferred<void>()
        let exportCalls = 0
        const originalUnwrap = globalThis.crypto.subtle.unwrapKey
        const originalExport = globalThis.crypto.subtle.exportKey
        globalThis.crypto.subtle.unwrapKey = (async (...args: Parameters<SubtleCrypto['unwrapKey']>) => {
          const result = await originalUnwrap.apply(globalThis.crypto.subtle, args)
          unwrapEntered.resolve()
          await unwrapGate.promise
          return result
        }) as SubtleCrypto['unwrapKey']
        globalThis.crypto.subtle.exportKey = ((...args: Parameters<SubtleCrypto['exportKey']>) => {
          exportCalls++
          return originalExport.apply(globalThis.crypto.subtle, args)
        }) as SubtleCrypto['exportKey']

        try {
          const controller = new AbortController()
          const pending = decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: controller.signal })
          await unwrapEntered.promise
          controller.abort(null)
          await assert.rejects(pending, (err) => err === null)
          unwrapGate.resolve()
          await flushTasks()
          assert.strictEqual(exportCalls, 0)
        } finally {
          globalThis.crypto.subtle.unwrapKey = originalUnwrap
          globalThis.crypto.subtle.exportKey = originalExport
        }
      }

      // 2. Abort while exportKey is in flight: exported buffer must be zeroed.
      {
        const exportEntered = deferred<void>()
        const exportGate = deferred<void>()
        let exportedBuffer: ArrayBuffer | undefined
        const originalExport = globalThis.crypto.subtle.exportKey
        globalThis.crypto.subtle.exportKey = (async (...args: Parameters<SubtleCrypto['exportKey']>) => {
          const result = (await originalExport.apply(globalThis.crypto.subtle, args)) as ArrayBuffer
          exportedBuffer = result
          exportEntered.resolve()
          await exportGate.promise
          return result
        }) as SubtleCrypto['exportKey']

        try {
          const controller = new AbortController()
          const pending = decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: controller.signal })
          await exportEntered.promise
          controller.abort(null)
          await assert.rejects(pending, (err) => err === null)
          exportGate.resolve()
          await flushTasks()
          assert.ok(exportedBuffer !== undefined)
          assert.deepStrictEqual(new Uint8Array(exportedBuffer), new Uint8Array(KEY_SIZE))
        } finally {
          globalThis.crypto.subtle.exportKey = originalExport
        }
      }

      // 3. Normal decryptWith(createA256KWUnwrapper): temporary exported buffer is zeroed after import.
      {
        let exportedBuffer: ArrayBuffer | undefined
        const originalExport = globalThis.crypto.subtle.exportKey
        globalThis.crypto.subtle.exportKey = (async (...args: Parameters<SubtleCrypto['exportKey']>) => {
          const result = (await originalExport.apply(globalThis.crypto.subtle, args)) as ArrayBuffer
          exportedBuffer = result
          return result
        }) as SubtleCrypto['exportKey']

        try {
          await pipeBytes(decryptWith(unwrapper), encoded)
          assert.ok(exportedBuffer !== undefined)
          assert.deepStrictEqual(new Uint8Array(exportedBuffer), new Uint8Array(KEY_SIZE))
        } finally {
          globalThis.crypto.subtle.exportKey = originalExport
        }
      }
    })

    it('parse() validates options, handles pre-aborted signals, and aborts pending envelope reads', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(200))

      for (const bad of [null, 'nope', 42, []] as unknown[]) {
        await assert.rejects(parse(encoded, bad as ParseOptions), MalformedEnvelopeError)
      }
      for (const badSignal of [
        null,
        'abort',
        123,
        {},
        { aborted: false },
        Object.create(AbortSignal.prototype),
      ] as unknown[]) {
        await assert.rejects(parse(encoded, { signal: badSignal as AbortSignal }), MalformedEnvelopeError)
      }

      // Pre-aborted signal never opens source.
      let openCalls = 0
      const neverSource: RandomAccessSource = {
        size: encoded.length,
        async openRange() {
          openCalls++
          return sourceOf([])
        },
      }
      const preAborted = new AbortController()
      const preReason = new Error('parse pre-aborted')
      preAborted.abort(preReason)
      await assert.rejects(parse(neverSource, { signal: preAborted.signal }), (err) => err === preReason)
      assert.strictEqual(openCalls, 0)

      // Active abort forwards signal and cancels late stream.
      const openStarted = deferred<void>()
      const openGate = deferred<ReadableStream<Uint8Array>>()
      const lateCancelled = deferred<unknown>()
      let seenSignal: AbortSignal | undefined
      const slowSource: RandomAccessSource = {
        size: encoded.length,
        openRange(_offset, _length, signal) {
          seenSignal = signal
          openStarted.resolve()
          return openGate.promise
        },
      }
      const controller = new AbortController()
      const pending = parse(slowSource, { signal: controller.signal })
      await openStarted.promise
      assert.strictEqual(seenSignal, controller.signal)

      const abortReason = new Error('parse aborted mid-flight')
      controller.abort(abortReason)
      await assert.rejects(pending, (err) => err === abortReason)

      openGate.resolve(
        new ReadableStream<Uint8Array>({
          cancel(cancelReason) {
            lateCancelled.resolve(cancelReason)
          },
        })
      )
      assert.strictEqual(await lateCancelled.promise, abortReason)
    })

    it('re-entrant reader.cancel() in resolver abort listener during writable failure never turns an error into clean EOF', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100), { contentLength: 100 })
      const envelopeLength = decodeEnvelope(encoded).envelopeLength

      // 1. Truncated EOF (writer.close() throws TruncatedCiphertextError).
      {
        let readerRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        const entered = deferred<void>()
        const { writable, readable } = decrypt((_info, sig) => {
          sig.addEventListener('abort', () => {
            void readerRef?.cancel().catch(() => undefined)
          })
          entered.resolve()
          return new Promise<Uint8Array>(() => {
            // Stays pending until close fails.
          })
        })
        const writer = writable.getWriter()
        readerRef = readable.getReader()
        await writer.write(encoded.subarray(0, encoded.length - 1))
        const pendingRead = readerRef.read()
        await entered.promise

        await assert.rejects(writer.close(), TruncatedCiphertextError)
        await assert.rejects(pendingRead, TruncatedCiphertextError)
      }

      // 2. Excess bytes (writer.write() throws ExcessCiphertextError).
      {
        let readerRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        const entered = deferred<void>()
        const { writable, readable } = decrypt((_info, sig) => {
          sig.addEventListener('abort', () => {
            void readerRef?.cancel().catch(() => undefined)
          })
          entered.resolve()
          return new Promise<Uint8Array>(() => {
            // Stays pending until write fails.
          })
        })
        const writer = writable.getWriter()
        readerRef = readable.getReader()
        await writer.write(encoded.subarray(0, envelopeLength))
        const pendingRead = readerRef.read()
        await entered.promise

        await assert.rejects(writer.write(new Uint8Array(500)), ExcessCiphertextError)
        await assert.rejects(pendingRead, ExcessCiphertextError)
      }

      // 3. Explicit writer.abort(reason).
      {
        let readerRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        const entered = deferred<void>()
        const { writable, readable } = decrypt((_info, sig) => {
          sig.addEventListener('abort', () => {
            void readerRef?.cancel().catch(() => undefined)
          })
          entered.resolve()
          return new Promise<Uint8Array>(() => {
            // Stays pending until writer aborts.
          })
        })
        const writer = writable.getWriter()
        readerRef = readable.getReader()
        await writer.write(encoded.subarray(0, envelopeLength))
        const pendingRead = readerRef.read()
        await entered.promise

        const reason = new Error('writer abort with re-entrant cancel')
        await writer.abort(reason)
        await assert.rejects(pendingRead, (err) => err === reason)
      }
    })

    it('re-entrant rangeReader.cancel() in source cancel() or adapter abort listener never turns range abort into clean EOF', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(100), { contentLength: 100 })
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      for (const trigger of ['sourceCancel', 'signalAbort'] as const) {
        let rangeReaderRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        const pullStarted = deferred<void>()
        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange(_offset, _length, sig) {
            if (trigger === 'signalAbort') {
              sig?.addEventListener('abort', () => {
                void rangeReaderRef?.cancel().catch(() => undefined)
              })
            }
            return new ReadableStream<Uint8Array>({
              pull() {
                pullStarted.resolve()
                return new Promise(() => {
                  // Stays pending until abort.
                })
              },
              cancel() {
                if (trigger === 'sourceCancel') {
                  void rangeReaderRef?.cancel().catch(() => undefined)
                }
              },
            })
          },
        }

        const controller = new AbortController()
        const result = await decryptRange(
          source,
          new Uint8Array(FIXED_CEK),
          { offset: 0 },
          { params: info.params, signal: controller.signal }
        )
        rangeReaderRef = result.stream.getReader()
        const pendingRead = rangeReaderRef.read()
        await pullStarted.promise

        const reason = new Error(`range abort with re-entrant cancel (${trigger})`)
        controller.abort(reason)
        await assert.rejects(pendingRead, (err) => err === reason)
      }
    })

    it('cancelling RangeResult.stream aborts the AbortSignal passed to openRange without aborting options.signal', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      for (const withOptionsSignal of [false, true]) {
        const openStarted = deferred<void>()
        let seenSignal: AbortSignal | undefined
        const source: RandomAccessSource = {
          size: encoded.length,
          openRange(_offset, _length, sig) {
            seenSignal = sig
            openStarted.resolve()
            return new Promise<ReadableStream<Uint8Array>>(() => {
              // Simulates a fetch still waiting for HTTP response headers.
            })
          },
        }

        const external = new AbortController()
        const result = await decryptRange(
          source,
          new Uint8Array(FIXED_CEK),
          { offset: 0 },
          withOptionsSignal ? { params: info.params, signal: external.signal } : { params: info.params }
        )
        const reader = result.stream.getReader()
        const pendingRead = reader.read()
        await openStarted.promise
        assert.ok(seenSignal instanceof AbortSignal)
        assert.strictEqual(seenSignal.aborted, false)

        const cancelReason = new Error(`cancel range stream (${withOptionsSignal})`)
        await reader.cancel(cancelReason)
        await pendingRead

        assert.strictEqual(seenSignal.aborted, true)
        assert.strictEqual(seenSignal.reason, cancelReason)
        assert.strictEqual(external.signal.aborted, false)
      }
    })

    it('non-abort range failures (tampered final chunk, extra bytes) never turn into clean EOF on re-entrant source cancel() and never hang on hung cancel()', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE * 3)
      const encoded = await encryptChunked(plaintext)
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return

      // 1. Tampered final chunk + source.cancel() calls rangeReader.cancel(): must reject with AuthenticationError.
      {
        const tampered = new Uint8Array(encoded)
        tampered[tampered.length - 1] ^= 0x01
        let rangeReaderRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        let sourceCancelCalled = false
        const source: RandomAccessSource = {
          size: tampered.length,
          async openRange(offset, length) {
            const slice = tampered.subarray(offset, offset + length)
            return new ReadableStream<Uint8Array>({
              start(streamController) {
                // Leave the stream open after enqueuing the span, like an HTTP body.
                streamController.enqueue(slice)
              },
              cancel() {
                sourceCancelCalled = true
                void rangeReaderRef?.cancel().catch(() => undefined)
              },
            })
          },
        }
        const result = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { params: info.params })
        assert.strictEqual(result.includesFinalChunk, true)
        rangeReaderRef = result.stream.getReader()
        const chunk0 = await rangeReaderRef.read()
        assert.strictEqual(chunk0.done, false)
        const chunk1 = await rangeReaderRef.read()
        assert.strictEqual(chunk1.done, false)
        await assert.rejects(rangeReaderRef.read(), AuthenticationError)
        assert.strictEqual(sourceCancelCalled, true)
      }

      // 2. Extra trailing byte after span + source.cancel() calls rangeReader.cancel(): must reject with InvalidSourceLengthError.
      {
        let rangeReaderRef: ReadableStreamDefaultReader<Uint8Array> | undefined
        let sourceCancelCalled = false
        const source: RandomAccessSource = {
          size: encoded.length,
          async openRange(offset, length) {
            const slice = encoded.subarray(offset, offset + length)
            return new ReadableStream<Uint8Array>({
              start(streamController) {
                streamController.enqueue(slice)
                streamController.enqueue(new Uint8Array([0xff]))
              },
              cancel() {
                sourceCancelCalled = true
                void rangeReaderRef?.cancel().catch(() => undefined)
              },
            })
          },
        }
        const result = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 }, { params: info.params })
        assert.strictEqual(result.includesFinalChunk, true)
        rangeReaderRef = result.stream.getReader()
        assert.strictEqual((await rangeReaderRef.read()).done, false)
        assert.strictEqual((await rangeReaderRef.read()).done, false)
        await assert.rejects(rangeReaderRef.read(), InvalidSourceLengthError)
        assert.strictEqual(sourceCancelCalled, true)
      }

      // 3. Tampered final chunk + hung source.cancel() (with and without options.signal): must reject promptly without hanging.
      for (const withSignal of [false, true]) {
        const tampered = new Uint8Array(encoded)
        tampered[tampered.length - 1] ^= 0x01
        const cancelStarted = deferred<void>()
        const cancelGate = deferred<void>()
        const source: RandomAccessSource = {
          size: tampered.length,
          async openRange(offset, length) {
            const slice = tampered.subarray(offset, offset + length)
            return new ReadableStream<Uint8Array>({
              start(streamController) {
                streamController.enqueue(slice)
              },
              async cancel() {
                cancelStarted.resolve()
                await cancelGate.promise
              },
            })
          },
        }
        const result = await decryptRange(
          source,
          new Uint8Array(FIXED_CEK),
          { offset: 0 },
          withSignal ? { params: info.params, signal: new AbortController().signal } : { params: info.params }
        )
        const reader = result.stream.getReader()
        assert.strictEqual((await reader.read()).done, false)
        assert.strictEqual((await reader.read()).done, false)
        await assert.rejects(reader.read(), AuthenticationError)
        await cancelStarted.promise
        cancelGate.resolve()
        await flushTasks()
      }
    })

    it('keeps pending stream promises abortable even when only the promise is retained across GC', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE * 2))
      const info = await parse(encoded)
      assert.strictEqual(info.scheme, 'chunked')
      if (info.scheme !== 'chunked') return
      const { params } = info

      const { controller, signal } = trackedAbortController()
      const reason = new Error('abort retained promises')

      async function spawnRetainedPromises() {
        const pairForRead = decrypt(new Uint8Array(FIXED_CEK), { signal })
        const pendingRead = pairForRead.readable.getReader().read()

        const pairForClosed = decrypt(new Uint8Array(FIXED_CEK), { signal })
        const pendingClosed = pairForClosed.writable.getWriter().closed

        const stalledSource: RandomAccessSource = {
          size: encoded.length,
          openRange() {
            return new Promise(() => {
              // Stalled transport openRange().
            })
          },
        }
        const rangeResult = await decryptRange(
          stalledSource,
          new Uint8Array(FIXED_CEK),
          { offset: 0 },
          { params, signal }
        )
        const pendingRangeRead = rangeResult.stream.getReader().read()

        return { pendingRead, pendingClosed, pendingRangeRead }
      }

      const { pendingRead, pendingClosed, pendingRangeRead } = await spawnRetainedPromises()
      await flushTasks()

      const gc = (globalThis as { gc?: () => void }).gc
      if (typeof gc === 'function') {
        for (let i = 0; i < 10; i++) {
          gc()
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      }

      controller.abort(reason)
      await assert.rejects(pendingRead, (err) => err === reason)
      await assert.rejects(pendingClosed, (err) => err === reason)
      await assert.rejects(pendingRangeRead, (err) => err === reason)
    })

    it('latches TruncatedCiphertextError on writable before notifying resolver abort listeners on short EOF', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE)
      const encoded = await encryptChunked(plaintext, { contentLength: plaintext.length })
      const truncated = encoded.subarray(0, encoded.length - 10)
      const cleanupError = new Error('re-entrant writer cleanup')

      let resolverAbortSeen = false
      const resolverReady = deferred<void>()
      let writerRef: WritableStreamDefaultWriter<Uint8Array> | undefined

      const pair = decrypt((_info, resolverSignal) => {
        resolverSignal.addEventListener('abort', () => {
          resolverAbortSeen = true
          // Synchronously call writer.abort with a different reason during short-EOF teardown.
          void writerRef?.abort(cleanupError).catch(() => undefined)
        })
        resolverReady.resolve()
        return new Promise(() => {
          // Stays pending until short EOF aborts the resolver.
        })
      })

      const writer = pair.writable.getWriter()
      writerRef = writer
      const reader = pair.readable.getReader()
      const closedPromise = writer.closed.catch((err) => err)
      const readPromise = reader.read().catch((err) => err)

      await writer.write(truncated)
      await resolverReady.promise

      let closeErr: unknown
      try {
        await writer.close()
      } catch (err) {
        closeErr = err
      }

      assert.strictEqual(resolverAbortSeen, true)
      assert.ok(closeErr instanceof TruncatedCiphertextError)
      const closedErr = await closedPromise
      const readErr = await readPromise
      assert.strictEqual(closedErr, closeErr)
      assert.strictEqual(readErr, closeErr)
    })

    it('latches ExcessCiphertextError on writable before notifying resolver abort listeners on overrun write', async () => {
      const plaintext = deterministicPlaintext(CHUNK_SIZE)
      const encoded = await encryptChunked(plaintext, { contentLength: plaintext.length })
      const { envelopeLength } = decodeEnvelope(encoded)
      const cleanupError = new Error('re-entrant writer cleanup on excess')

      let resolverAbortSeen = false
      const resolverReady = deferred<void>()
      let writerRef: WritableStreamDefaultWriter<Uint8Array> | undefined

      const pair = decrypt((_info, resolverSignal) => {
        resolverSignal.addEventListener('abort', () => {
          resolverAbortSeen = true
          void writerRef?.abort(cleanupError).catch(() => undefined)
        })
        resolverReady.resolve()
        return new Promise(() => {
          // Stays pending until overrun write aborts the resolver.
        })
      })

      const writer = pair.writable.getWriter()
      writerRef = writer
      const reader = pair.readable.getReader()
      const closedPromise = writer.closed.catch((err) => err)
      const readPromise = reader.read().catch((err) => err)

      // Deliver envelope first so the resolver starts running.
      await writer.write(encoded.subarray(0, envelopeLength))
      await resolverReady.promise

      // Write more ciphertext bytes than declared.
      let writeErr: unknown
      try {
        await writer.write(concatBytes(encoded.subarray(envelopeLength), Uint8Array.of(0x00)))
      } catch (err) {
        writeErr = err
      }

      assert.strictEqual(resolverAbortSeen, true)
      assert.ok(writeErr instanceof ExcessCiphertextError)
      const closedErr = await closedPromise
      const readErr = await readPromise
      assert.strictEqual(closedErr, writeErr)
      assert.strictEqual(readErr, writeErr)
    })

    it('parse() rechecks signal after readEnvelope when probe stream cancel() aborts the signal', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(CHUNK_SIZE))
      const { envelopeLength } = decodeEnvelope(encoded)
      const { controller, signal } = trackedAbortController()
      const reason = new Error('aborted during probe cancel')
      const cancelGate = deferred<void>()
      let cancelCalled = false

      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(offset, length) {
          let sent = false
          return new ReadableStream<Uint8Array>({
            pull(streamController) {
              if (sent) {
                return new Promise(() => {
                  // Keep the probe stream open with unread remaining bytes so readEnvelope cancels it.
                })
              }
              sent = true
              // Deliver just the complete envelope bytes while keeping the span open.
              streamController.enqueue(encoded.subarray(offset, Math.min(offset + length, envelopeLength)))
            },
            cancel() {
              cancelCalled = true
              controller.abort(reason)
              return cancelGate.promise
            },
          })
        },
      }

      try {
        await assert.rejects(parse(source, { signal }), (err) => err === reason)
        assert.strictEqual(cancelCalled, true)
      } finally {
        cancelGate.resolve()
        await flushTasks()
      }
    })

    it('createA256KWUnwrapper rejects with signal.reason after last wrong-key attempt or post-export abort and zeroes discarded CEK', async () => {
      const encoded = await encryptChunked(deterministicPlaintext(128), { recipients: [recipient(KEK_A, KID_A)] })
      const info = await parse(encoded)

      // Case 1: empty recipients with pre-aborted signal rejects instead of returning undefined.
      const unwrapperA = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])
      const preAborted = new AbortController()
      const preReason = new Error('pre-aborted empty recipients')
      preAborted.abort(preReason)
      await assert.rejects(unwrapperA([], preAborted.signal), (err) => err === preReason)

      // Case 2: abort during the last wrong-key attempt rejects instead of resolving undefined.
      const wrongUnwrapper = await createA256KWUnwrapper([{ kek: KEK_B }])
      const originalUnwrapKey = globalThis.crypto.subtle.unwrapKey.bind(globalThis.crypto.subtle)
      const originalExportKey = globalThis.crypto.subtle.exportKey.bind(globalThis.crypto.subtle)
      const subtleProto = Object.getPrototypeOf(globalThis.crypto.subtle) as SubtleCrypto
      const unwrapDesc = Object.getOwnPropertyDescriptor(subtleProto, 'unwrapKey')
      const exportDesc = Object.getOwnPropertyDescriptor(subtleProto, 'exportKey')
      try {
        const wrongController = new AbortController()
        const wrongReason = new Error('aborted during last wrong-key unwrap')
        Object.defineProperty(globalThis.crypto.subtle, 'unwrapKey', {
          configurable: true,
          value: async (...args: Parameters<SubtleCrypto['unwrapKey']>) => {
            wrongController.abort(wrongReason)
            return originalUnwrapKey(...args)
          },
        })
        await assert.rejects(wrongUnwrapper(info.recipients, wrongController.signal), (err) => err === wrongReason)

        // Restore unwrapKey for Case 3.
        if (unwrapDesc) {
          Object.defineProperty(globalThis.crypto.subtle, 'unwrapKey', unwrapDesc)
        } else {
          delete (globalThis.crypto.subtle as { unwrapKey?: unknown }).unwrapKey
        }

        // Case 3: abort right after exportKey resolves (microtask between aesKwUnwrap and unwrapper)
        // zeroes the exported CEK buffer and rejects with exact signal.reason.
        const postExportController = new AbortController()
        const postExportReason = new Error('aborted after exportKey')
        let exportedBuf: ArrayBuffer | undefined
        Object.defineProperty(globalThis.crypto.subtle, 'exportKey', {
          configurable: true,
          value: async (...args: Parameters<SubtleCrypto['exportKey']>) => {
            const buf = (await originalExportKey(...args)) as ArrayBuffer
            exportedBuf = buf
            // Schedule abort on the microtask right after aesKwUnwrap checks signal.aborted.
            queueMicrotask(() => {
              queueMicrotask(() => {
                postExportController.abort(postExportReason)
              })
            })
            return buf
          },
        })
        await assert.rejects(
          unwrapperA(info.recipients, postExportController.signal),
          (err) => err === postExportReason
        )
        assert.ok(exportedBuf !== undefined)
        assert.deepStrictEqual(new Uint8Array(exportedBuf), new Uint8Array(KEY_SIZE))
      } finally {
        if (unwrapDesc) {
          Object.defineProperty(globalThis.crypto.subtle, 'unwrapKey', unwrapDesc)
        } else {
          delete (globalThis.crypto.subtle as { unwrapKey?: unknown }).unwrapKey
        }
        if (exportDesc) {
          Object.defineProperty(globalThis.crypto.subtle, 'exportKey', exportDesc)
        } else {
          delete (globalThis.crypto.subtle as { exportKey?: unknown }).exportKey
        }
      }
    })

    ;(typeof document === 'undefined' ? it.skip : it)(
      'accepts cross-realm AbortSignal from a same-origin iframe across all entry points',
      async () => {
        const plaintext = deterministicPlaintext(200)
        const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
        const unwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

        const iframe = document.createElement('iframe')
        document.body.appendChild(iframe)
        try {
          const iframeWindow = iframe.contentWindow as (Window & { AbortController: typeof AbortController }) | null
          assert.ok(iframeWindow !== null)
          const IframeAbortController = iframeWindow.AbortController
          const live = new IframeAbortController()
          assert.strictEqual(live.signal instanceof AbortSignal, false)

          const parsed = await parse(encoded, { signal: live.signal })
          assert.strictEqual(parsed.scheme, 'chunked')
          assert.deepStrictEqual(
            await pipeBytes(decrypt(new Uint8Array(FIXED_CEK), { signal: live.signal }), encoded),
            plaintext
          )
          assert.deepStrictEqual(await pipeBytes(decryptWith(unwrapper, { signal: live.signal }), encoded), plaintext)
          const r1 = await decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: live.signal })
          assert.deepStrictEqual(concatBytes(...(await readAllChunks(r1.stream))), plaintext)
          const r2 = await decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: live.signal })
          assert.deepStrictEqual(concatBytes(...(await readAllChunks(r2.stream))), plaintext)

          // Verify cross-realm abort(null) propagates exact null reason.
          const aborted = new IframeAbortController()
          aborted.abort(null)
          await assert.rejects(parse(encoded, { signal: aborted.signal }), (err) => err === null)
          await assert.rejects(
            decryptRange(encoded, new Uint8Array(FIXED_CEK), { offset: 0 }, { signal: aborted.signal }),
            (err) => err === null
          )
          await assert.rejects(
            decryptRangeWith(encoded, unwrapper, { offset: 0 }, { signal: aborted.signal }),
            (err) => err === null
          )
          await assert.rejects(
            decrypt(new Uint8Array(FIXED_CEK), { signal: aborted.signal }).readable.getReader().read(),
            (err) => err === null
          )
          await assert.rejects(
            decryptWith(unwrapper, { signal: aborted.signal }).readable.getReader().read(),
            (err) => err === null
          )
        } finally {
          iframe.remove()
        }
      }
    )
  })
})

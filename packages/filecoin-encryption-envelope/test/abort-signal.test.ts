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
  InvalidRangeError,
  KeyResolutionError,
  MalformedEnvelopeError,
  NoUsableRecipientError,
  RecipientUnwrapError,
} from '../src/errors.ts'
import { decryptRange, decryptRangeWith, type RangeDecryptOptions } from '../src/range/decrypt.ts'
import { parse } from '../src/range/inspect.ts'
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

/**
 * Wrap an AbortController's signal so tests can count active `'abort'`
 * listeners and prove none leak after operations settle.
 */
function trackedAbortController(): {
  controller: AbortController
  signal: AbortSignal
  activeAbortListeners: () => number
} {
  const controller = new AbortController()
  const { signal } = controller
  const originalAdd = signal.addEventListener.bind(signal)
  const originalRemove = signal.removeEventListener.bind(signal)
  const active = new Set<EventListenerOrEventListenerObject>()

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

      for (const badSignal of [null, 'abort', 123, {}, { aborted: false }] as unknown[]) {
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
      assert.strictEqual(seenSignal, signal)

      const reason = new Error('abort during lazy ciphertext open')
      controller.abort(reason)
      await assert.rejects(pendingRead, (err) => err === reason)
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
        assert.strictEqual(seenSignal, signal)

        const secondRead = reader.read()
        await chunk1Started.promise

        const reason = new Error(`abort active range stream (${mode})`)
        controller.abort(reason)
        await assert.rejects(secondRead, (err) => err === reason)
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

    it('aborts decryptWith while Unwrapper is pending, forwards signal, unblocks write, and discards late key without import', async () => {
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
        assert.strictEqual(seenSignal, signal)

        const reason = new Error('abort while Unwrapper pending')
        controller.abort(reason)

        await assert.rejects(pendingRead, (err) => err === reason)
        await assert.rejects(pendingWrite, (err) => err === reason)
        assert.strictEqual(activeAbortListeners(), 0)

        // Unwrapper ignores signal and resolves late: key must not be imported.
        unwrapperGate.resolve(new Uint8Array(FIXED_CEK))
        await flushTasks()
        assert.strictEqual(getImportCalls(), 0)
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
    it('omits trailing undefined signal for openRange/unwrapper and always passes an AbortSignal to KeyResolver', async () => {
      const plaintext = deterministicPlaintext(200)
      const encoded = await encryptChunked(plaintext, { recipients: [recipient(KEK_A, KID_A)] })
      const realUnwrapper = await createA256KWUnwrapper([{ kek: KEK_A, kid: KID_A }])

      let openRangeArgCount = -1
      const source: RandomAccessSource = {
        size: encoded.length,
        async openRange(...args) {
          openRangeArgCount = args.length
          return sourceOf([encoded.subarray(args[0], args[0] + args[1])])
        },
      }
      const rangeRes = await decryptRange(source, new Uint8Array(FIXED_CEK), { offset: 0 })
      assert.deepStrictEqual(concatBytes(...(await readAllChunks(rangeRes.stream))), plaintext)
      assert.strictEqual(openRangeArgCount, 2)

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
      const unwrapper: Unwrapper = async (...args) => {
        unwrapperArgCount = args.length
        return realUnwrapper(args[0])
      }
      assert.deepStrictEqual(await pipeBytes(decryptWith(unwrapper), encoded), plaintext)
      assert.strictEqual(unwrapperArgCount, 1)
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
})

/**
 * Streaming encryption and decryption for FEE scheme 2
 * (chunked AES-256-GCM STREAM).
 *
 * Encryption emits a FEE envelope followed by authenticated ciphertext chunks.
 * Decryption consumes that format and releases each plaintext chunk only after
 * its authentication tag has been verified.
 */
import {
  assertValidChunkSize,
  assertWithinObjectLimit,
  chunkLayout,
  ciphertextLengthForPlaintext,
} from './chunk-layout.ts'
import {
  ALG_CHUNKED_AES_256_GCM_STREAM,
  BASE_NONCE_SIZE,
  DEFAULT_CHUNK_SIZE,
  MAX_ENCODED_OBJECT_SIZE,
  TAG_SIZE,
} from './constants.ts'
import type { DecodedEnvelope } from './cose/decode.ts'
import { encStructure } from './cose/enc-structure.ts'
import { assemblePreparedEnvelope, type PreparedEnvelope, type RecipientInput } from './cose/encode.ts'
import { createEnvelopeScanner } from './cose/envelope-scanner.ts'
import type { AppMetadata } from './cose/headers.ts'
import { describeCborType, encodeProtectedHeader } from './cose/headers.ts'
import {
  ExcessCiphertextError,
  InvalidCiphertextLengthError,
  KeyResolutionError,
  MalformedEnvelopeError,
  TruncatedCiphertextError,
  UnsupportedSchemeError,
} from './errors.ts'
import { assertOptionalAbortSignal, observeAbort, throwIfAborted } from './internal/abort.ts'
import { type ChunkFramer, createChunkFramer } from './internal/chunk-framer.ts'
import { assertAes256Key, assertArrayBufferBacked } from './internal/keys.ts'
import { aesGcmDecrypt, aesGcmEncrypt, importAesGcmKey, randomBytes } from './internal/web-crypto.ts'
import { deriveChunkNonce } from './nonce.ts'
import { type EnvelopeInfo, toEnvelopeInfo } from './range/inspect.ts'
import { createRecipientRecords, prepareRecipientInputs } from './recipients/prepare.ts'
import { recoverCekKey } from './recipients/recover.ts'
import type { Recipient, Unwrapper } from './recipients/types.ts'

/** Options for one chunked AES-256-GCM STREAM encryption using a direct CEK. */
export interface ChunkedEncryptOptions {
  /** Exactly 32 bytes and not all-zero. The caller owns its lifecycle and reuse policy. */
  cek: Uint8Array

  /** Plaintext bytes per chunk. Defaults to `DEFAULT_CHUNK_SIZE`. */
  chunkSize?: number

  contentType?: string | number

  /** Authenticated application metadata carried without interpretation. */
  appMetadata?: AppMetadata

  /**
   * Exact plaintext length, if known up front.
   *
   * Stored in the authenticated `plaintext_length` header. Exceeding it fails
   * the write; closing before reaching it fails the close. In either case, no
   * final chunk is emitted and earlier output must be discarded. Omit if the
   * length is not guaranteed.
   */
  contentLength?: number

  /**
   * Recipients for CEK wrapping. When present, produces `COSE_Encrypt` (tag 96);
   * when omitted, produces `COSE_Encrypt0` (tag 16). An empty array is invalid.
   */
  recipients?: readonly Recipient[]
}

/**
 * Creates a streaming encryptor using scheme 2
 * (chunked AES-256-GCM STREAM) with a direct CEK.
 *
 * The writable side accepts plaintext blocks. The readable side emits the
 * FEE envelope first, followed by one encrypted chunk at a time.
 *
 * Validation that does not require cryptographic work is performed
 * synchronously. CEK import, recipient key wrapping, and any size checks that
 * depend on the final envelope are deferred until the readable side is first
 * pulled, but complete before any output is emitted.
 *
 * Input buffers provided through `options` are borrowed and may be read until
 * the readable side closes or errors, so they must not be modified or cleared
 * during that time. Input blocks may be reused once their corresponding
 * `write()` resolves.
 *
 * The base nonce is generated internally. The final encrypted chunk is emitted
 * only after the writable side closes. If the stream fails, any output already
 * consumed is incomplete and must be discarded.
 */
export function encrypt(options: ChunkedEncryptOptions): ReadableWritablePair<Uint8Array, Uint8Array> {
  if (options === null || typeof options !== 'object') {
    throw new MalformedEnvelopeError(
      `Invalid chunked encryption options: expected an object, got ${describeCborType(options)}.`
    )
  }

  // Read each field once so getters cannot return different values during
  // validation and encoding.
  const {
    cek,
    chunkSize = DEFAULT_CHUNK_SIZE,
    contentType,
    appMetadata,
    contentLength,
    recipients: recipientInputs,
  } = options
  assertAes256Key(cek, 'CEK')
  const recipients = prepareRecipientInputs(recipientInputs)
  assertValidChunkSize(chunkSize)

  // Validate the option directly to preserve its length-specific errors.
  // `encodeProtectedHeader` validates it again as a header value below.
  const expectedCiphertextLength =
    contentLength === undefined ? undefined : ciphertextLengthForPlaintext(contentLength, chunkSize)

  const baseNonce = randomBytes(BASE_NONCE_SIZE)

  // Encode now so content type and metadata are validated synchronously,
  // before any cryptographic work.
  const protectedBytes = encodeProtectedHeader({
    alg: ALG_CHUNKED_AES_256_GCM_STREAM,
    iv: baseNonce,
    chunkSize,
    contentType,
    appMetadata,
    plaintextLength: contentLength,
  })

  // Assemble the envelope and, when the length is declared, check the whole
  // object against the 64 GiB limit before any output.
  function assembleChecked(records?: RecipientInput[]): PreparedEnvelope {
    const envelope = assemblePreparedEnvelope(protectedBytes, records)
    if (expectedCiphertextLength !== undefined) {
      assertWithinObjectLimit(envelope.bytes.length, expectedCiphertextLength)
    }
    return envelope
  }

  // Without recipients the envelope needs no key, so build it now. With
  // recipients it waits for the first read, once the CEK can be wrapped.
  const directEnvelope = recipients === undefined ? assembleChecked() : undefined

  const framer = createChunkFramer(chunkSize, contentLength)
  let keyed: { cekKey: CryptoKey; additionalData: Uint8Array<ArrayBuffer> } | undefined
  let chunkIndex = 0
  let emittedBytes = 0

  const readable = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (keyed === undefined) {
            // First read: import the CEK (extractable only when wrapKey needs
            // it), wrap it for each recipient, and emit the envelope. Failed
            // input is checked before the import and before each recipient,
            // so a cancel stops the work after at most one recipient's KEK
            // import and wrap.
            framer.throwIfFailed()
            const cekKey = await importAesGcmKey(cek, 'encrypt', recipients !== undefined)
            const records =
              recipients === undefined
                ? undefined
                : await createRecipientRecords(cekKey, recipients, framer.throwIfFailed)
            const envelope = directEnvelope ?? assembleChecked(records)

            // Do not emit the envelope if input has already failed.
            framer.throwIfFailed()
            keyed = { cekKey, additionalData: encStructure(envelope.tag, envelope.protectedBytes) }
            controller.enqueue(envelope.bytes)
            emittedBytes = envelope.bytes.length
            return
          }

          const { cekKey, additionalData } = keyed
          const { bytes, isLast } = await framer.next()
          assertWithinObjectLimit(emittedBytes, bytes.length + TAG_SIZE)
          const nonce = deriveChunkNonce(baseNonce, chunkIndex, isLast)
          const ciphertext = await aesGcmEncrypt(cekKey, nonce, additionalData, bytes)
          controller.enqueue(ciphertext)
          emittedBytes += ciphertext.length
          chunkIndex++
          if (isLast) {
            controller.close()
          }
        } catch (cause) {
          // Propagate output failures to the writable side so pending writes
          // reject and an upstream `pipeThrough` source stops.
          framer.cancel(cause)
          throw cause
        }
      },
      cancel(reason) {
        framer.cancel(reason)
      },
    },
    { highWaterMark: 0 }
  )

  return { writable: framer.writable, readable }
}

/** What the input side hands the output side once the envelope completes. */
interface OpenedEnvelope {
  decoded: DecodedEnvelope
  framer: ChunkFramer
  chunkSize: number
}

function assertValidEncodedBlock(value: unknown): asserts value is Uint8Array<ArrayBuffer> {
  if (!(value instanceof Uint8Array)) {
    throw new MalformedEnvelopeError(
      `Invalid encoded object block: expected a Uint8Array, got ${describeCborType(value)}.`
    )
  }
  assertArrayBufferBacked(value, 'encoded object block', (message) => new MalformedEnvelopeError(message))
}

/** Options for {@link decrypt} and {@link decryptWith}. */
export interface DecryptOptions {
  /**
   * Optional cancellation signal. Aborting it errors both sides of the
   * returned pair with the exact `signal.reason`, unblocking pending writes
   * and reads, and aborts the `AbortSignal` passed to a `KeyResolver` or
   * `Unwrapper`.
   */
  signal?: AbortSignal
}

function readDecryptOptions(options: DecryptOptions | undefined): AbortSignal | undefined {
  if (options === undefined) return undefined
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new MalformedEnvelopeError(
      `Invalid decryption options: expected an object, got ${describeCborType(options)}.`
    )
  }
  const { signal } = options
  assertOptionalAbortSignal(signal)
  return signal
}

/**
 * Create a streaming decryption pipeline for an encoded FEE object.
 *
 * The writable side decodes the envelope and frames the remaining ciphertext
 * into chunks. The readable side resolves the CEK through `getCekKey`, then
 * authenticates each chunk before releasing plaintext. Errors on either side
 * propagate across the pair so pending reads or writes do not remain blocked.
 */
function createDecryptStream(
  getCekKey: (decoded: DecodedEnvelope, resolverSignal: AbortSignal) => Promise<CryptoKey>,
  signal?: AbortSignal
): ReadableWritablePair<Uint8Array, Uint8Array> {
  const scanner = createEnvelopeScanner()
  const resolverAbortController = new AbortController()

  let receivedTotal = 0
  // Only known once the envelope completes and declares plaintext_length.
  let expectedLength: { total: number; plaintext: number; ciphertext: number; envelope: number } | undefined
  // Set once the envelope completes: the framer for the ciphertext after it.
  let input: { framer: ChunkFramer; writer: WritableStreamDefaultWriter<Uint8Array> } | undefined
  let outerController: WritableStreamDefaultController | undefined
  let readableController: ReadableStreamDefaultController<Uint8Array> | undefined

  let failed = false
  let failReason: unknown
  let readableErrored = false

  let resolveHandoff: ((opened: OpenedEnvelope) => void) | undefined
  let rejectHandoff: ((reason: unknown) => void) | undefined
  const handoff = new Promise<OpenedEnvelope>((resolve, reject) => {
    resolveHandoff = resolve
    rejectHandoff = reject
  })
  handoff.catch(() => {
    // A stream nobody reads from must not surface an unhandled rejection.
  })
  let handoffSettled = false

  // Rejects on the first failure, so a read waiting on caller code (an
  // unwrapper that never settles) still ends when the stream fails.
  let rejectFailure: ((reason: unknown) => void) | undefined
  const failure = new Promise<never>((_resolve, reject) => {
    rejectFailure = reject
  })
  failure.catch(() => {
    // Only raced against key recovery; an unread stream must not surface this.
  })

  // Held strongly by both streams via `cleanupSignal` and only weakly by the
  // abort observer, so dropping both streams lets GC collect them and remove
  // the abort listener even when `signal` is long-lived.
  const abortTarget = {
    cleanup: undefined as (() => void) | undefined,
    handleAbort(reason: unknown): void {
      fail(reason)
    },
  }

  function cleanupSignal(): void {
    abortTarget.cleanup?.()
    abortTarget.cleanup = undefined
  }

  function abortResolverSignal(reason: unknown): void {
    if (!resolverAbortController.signal.aborted) {
      resolverAbortController.abort(reason)
    }
  }

  function errorReadable(reason: unknown): void {
    if (!readableErrored) {
      readableErrored = true
      readableController?.error(reason)
    }
  }

  /**
   * Commit the first failure reason and cancel internal state before any
   * external abort listeners (which may call back into the streams) run.
   */
  function failInputState(reason: unknown): void {
    if (!failed) {
      failed = true
      failReason = reason
    }
    cleanupSignal()
    if (!handoffSettled) {
      handoffSettled = true
      rejectHandoff?.(failReason)
    }
    rejectFailure?.(failReason)
    input?.framer.cancel(failReason)
  }

  /**
   * Used when the writable side is already failing on its own (the abort
   * signal, or a write()/close() throw, which auto-errors the stream it
   * throws from) -- must NOT also call `outerController.error()` here, or
   * it reenters that same stream's own abort machinery mid-abort. Still errors
   * the readable BEFORE notifying the resolver signal so re-entrant cleanup
   * calling `reader.cancel()` cannot turn a failed read into a clean EOF.
   */
  function failInput(reason: unknown): void {
    failInputState(reason)
    errorReadable(failReason)
    abortResolverSignal(failReason)
  }

  function assertWithinDeclaredLength(): void {
    if (expectedLength !== undefined && receivedTotal > expectedLength.total) {
      throw new ExcessCiphertextError(
        `Invalid encoded object: received ${receivedTotal} bytes, but the declared plaintext_length implies a total of at most ${expectedLength.total} bytes.`
      )
    }
  }

  /**
   * Propagate a failure originating on the read side or from `options.signal`
   * through both sides of the pair before notifying the resolver signal.
   */
  function fail(reason: unknown): void {
    failInputState(reason)
    // A no-op on an already errored or closed stream, per the Streams spec.
    outerController?.error(failReason)
    errorReadable(failReason)
    abortResolverSignal(failReason)
  }

  const writable = new WritableStream<Uint8Array>({
    start(controller) {
      outerController = controller
      // Same reasoning as the framer's own listener: abort() itself waits
      // for an in-flight write, which only settles once the reader pulls.
      controller.signal.addEventListener('abort', () => failInput(controller.signal.reason))
    },
    async write(block) {
      // Wrapped so any failure here -- not just a framer/output failure --
      // also rejects a read still waiting on the envelope handoff, instead
      // of leaving it pending forever.
      try {
        if (failed) {
          throw failReason
        }
        assertValidEncodedBlock(block)
        receivedTotal += block.length
        assertWithinDeclaredLength()
        if (receivedTotal > MAX_ENCODED_OBJECT_SIZE) {
          throw new InvalidCiphertextLengthError(
            `Invalid encoded object: received ${receivedTotal} bytes, exceeding the ${MAX_ENCODED_OBJECT_SIZE}-byte limit.`
          )
        }

        if (input === undefined) {
          // Still scanning for the envelope. `scanner.push` copies whatever
          // it needs synchronously, so a block is fully released the moment
          // this returns -- nothing to await unless the envelope just
          // completed with ciphertext already attached (`rest`, below).
          const result = scanner.push(block)
          if (result === undefined) return

          const { decoded, rest } = result
          if (decoded.protectedHeader.alg !== ALG_CHUNKED_AES_256_GCM_STREAM) {
            throw new UnsupportedSchemeError(
              `Unsupported content algorithm ${decoded.protectedHeader.alg}: chunked decryption requires alg ${ALG_CHUNKED_AES_256_GCM_STREAM}.`
            )
          }
          // The decoder requires chunk_size for the chunked alg.
          const chunkSize = decoded.protectedHeader.chunkSize
          if (chunkSize === undefined) {
            throw new Error('unreachable: the chunked alg always carries chunk_size')
          }
          const { plaintextLength } = decoded.protectedHeader
          if (plaintextLength !== undefined) {
            const expectedCiphertextLength = ciphertextLengthForPlaintext(plaintextLength, chunkSize)
            const total = decoded.envelopeLength + expectedCiphertextLength
            if (total > MAX_ENCODED_OBJECT_SIZE) {
              throw new InvalidCiphertextLengthError(
                `Invalid encoded object: the declared plaintext_length implies ${total} bytes, exceeding the ${MAX_ENCODED_OBJECT_SIZE}-byte limit.`
              )
            }
            expectedLength = {
              total,
              plaintext: plaintextLength,
              ciphertext: expectedCiphertextLength,
              envelope: decoded.envelopeLength,
            }
            assertWithinDeclaredLength()
          }
          if (failed) {
            throw failReason
          }

          const framer = createChunkFramer(chunkSize + TAG_SIZE)
          input = { framer, writer: framer.writable.getWriter() }
          handoffSettled = true
          resolveHandoff?.({ decoded, framer, chunkSize })

          if (rest.length > 0) {
            await input.writer.write(rest)
          }
          return
        }

        await input.writer.write(block)
      } catch (cause) {
        // The throw below auto-errors this writable; failInput just needs
        // to reject a still-pending envelope handoff and stop the framer.
        failInput(cause)
        throw cause
      }
    },
    async close() {
      if (failed) {
        throw failReason
      }
      if (input === undefined) {
        // Always throws: input would already be set otherwise. Routed
        // through `failInput` too, so a read still waiting on the envelope
        // handoff rejects instead of hanging forever.
        try {
          scanner.finish()
        } catch (cause) {
          failInput(cause)
          throw cause
        }
        return
      }
      // Compare against the declared ciphertext length at EOF before closing
      // the framer so a known-short stream fails immediately (aborting any
      // pending KeyResolver or Unwrapper) and reports TruncatedCiphertextError
      // even when truncated mid-tag, at zero bytes, or with a bare tag.
      if (expectedLength !== undefined && receivedTotal < expectedLength.total) {
        const receivedCiphertext = receivedTotal - expectedLength.envelope
        const cause = new TruncatedCiphertextError(
          `Invalid encoded object: received ${receivedCiphertext} ciphertext bytes, but the declared plaintext_length (${expectedLength.plaintext}) implies ${expectedLength.ciphertext} bytes.`
        )
        failInput(cause)
        throw cause
      }
      await input.writer.close()
    },
  })

  let keyed:
    | {
        framer: ChunkFramer
        cekKey: CryptoKey
        additionalData: Uint8Array<ArrayBuffer>
        baseNonce: Uint8Array
        chunkSize: number
      }
    | undefined
  let chunkIndex = 0
  let receivedCiphertext = 0

  const readable = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        readableController = controller
        if (signal !== undefined) {
          const { cleanup } = observeAbort(signal, abortTarget)
          abortTarget.cleanup = cleanup
        }
      },
      async pull(controller) {
        try {
          if (failed) {
            throw failReason
          }
          if (keyed === undefined) {
            const { decoded, framer, chunkSize } = await handoff
            // Do not start key work for input that has already failed.
            if (failed) {
              throw failReason
            }
            framer.throwIfFailed()
            // Caller code can take forever; a stream failure still ends this read.
            // `failure` is first so a re-entrant abort inside `getCekKey` still
            // preserves the original stream error.
            const cekKey = await Promise.race([failure, getCekKey(decoded, resolverAbortController.signal)])
            if (failed) {
              throw failReason
            }
            keyed = {
              framer,
              cekKey,
              additionalData: encStructure(decoded.tag, decoded.protectedHeader.bytes),
              // Copied: retained for every chunk over the life of the stream.
              baseNonce: new Uint8Array(decoded.protectedHeader.iv),
              chunkSize,
            }
            // Fall through into the chunk step below, in the same pull.
          }

          const { framer, cekKey, additionalData, baseNonce, chunkSize } = keyed
          const { bytes, isLast } = await framer.next()
          if (failed) {
            throw failReason
          }
          receivedCiphertext += bytes.length
          if (isLast) {
            // Validates the total shape (a bare tag, a short remainder, and
            // so on) before anything about this last chunk is trusted.
            chunkLayout(receivedCiphertext, chunkSize)
          }

          // The header never picks the final chunk; only running out of
          // input (the framer's own `isLast`) does.
          const nonce = deriveChunkNonce(baseNonce, chunkIndex, isLast)
          const plaintext = await aesGcmDecrypt(cekKey, nonce, additionalData, bytes)
          if (failed) {
            throw failReason
          }
          if (plaintext.length > 0) {
            controller.enqueue(plaintext)
          }
          chunkIndex++
          if (isLast) {
            cleanupSignal()
            controller.close()
          }
        } catch (cause) {
          // Propagate to both sides: errors the readable and writable, rejects
          // any pending write, and notifies the resolver/unwrapper signal.
          fail(cause)
        }
      },
      cancel(reason) {
        // Readable is already cancelling; do not call `readableController.error()`.
        readableErrored = true
        fail(reason)
      },
    },
    { highWaterMark: 0 }
  )

  return { writable, readable }
}

/**
 * Derives or fetches the CEK for a chunked object, given its `EnvelopeInfo`
 * and an `AbortSignal`.
 *
 * Called at most once, after the envelope decodes and before any ciphertext is
 * decrypted. `signal` aborts if the stream is cancelled, aborted (including
 * via `options.signal`), or fails, and stays un-aborted on successful
 * completion.
 *
 * Ownership: FEE borrows the returned key bytes only long enough to import
 * them into a non-extractable `CryptoKey` and never zeroes or mutates the
 * caller's buffer. The caller owns the returned bytes and may zero them once
 * the stream settles. If `signal.aborted` becomes `true` before resolution
 * completes, FEE skips validation and import for any late return and never
 * zeroes it — a resolver that produces key bytes after abort should zero them
 * itself instead of returning them.
 */
export type KeyResolver = (info: EnvelopeInfo, signal: AbortSignal) => Promise<Uint8Array> | Uint8Array

/**
 * Creates a streaming decryptor for a scheme-2 object using either a direct
 * CEK or a `KeyResolver`.
 *
 * The writable side accepts the encoded object. The readable side emits each
 * plaintext chunk only after its authentication tag has been verified.
 *
 * A `KeyResolver` is called at most once, after the envelope is decoded and
 * before any ciphertext is decrypted. It receives the same `EnvelopeInfo`
 * reported by `parse` and an `AbortSignal` that aborts if the stream is
 * cancelled, aborted (including via `options.signal`), or fails (but not on
 * successful EOF). The resolver is not called if the stream fails or
 * `options.signal` aborts before that point, or if the readable side is never
 * consumed.
 *
 * `EnvelopeInfo` is derived from unauthenticated envelope data, so a resolver
 * must treat it as untrusted input when deciding which key to derive or fetch.
 * Plaintext remains protected by the AEAD authentication performed afterward.
 *
 * FEE borrows the key bytes (whether passed directly or returned by a
 * `KeyResolver`) only long enough to import them into a non-extractable
 * `CryptoKey` and never zeroes the caller's buffer. Callers own the returned
 * bytes and may zero them once the stream settles. If the stream aborts while
 * the resolver is pending, FEE skips validation and import for any late
 * return; a resolver producing key bytes after `signal.aborted` should zero
 * its own bytes instead of returning them.
 *
 * Resolver failures are wrapped in `KeyResolutionError` unless the stream
 * aborted; an invalid resolved key is rejected as an invalid CEK. When
 * `options.signal` aborts, both sides of the returned pair error with the exact
 * `signal.reason`, pending writes are unblocked, and any late key result is
 * discarded without validating or importing it.
 *
 * Input blocks may be reused once their corresponding `write()` resolves.
 * If decryption later fails, any plaintext already emitted belongs to an
 * incomplete object and must be discarded.
 */
export function decrypt(
  key: Uint8Array | KeyResolver,
  options?: DecryptOptions
): ReadableWritablePair<Uint8Array, Uint8Array> {
  if (typeof key === 'function') {
    const signal = readDecryptOptions(options)
    return createDecryptStream(async (decoded, resolverSignal) => {
      throwIfAborted(resolverSignal)
      // Built outside the try: only the resolver's own failures are KeyResolutionError.
      const info = toEnvelopeInfo(decoded)
      let resolved: Uint8Array
      try {
        resolved = await key(info, resolverSignal)
      } catch (cause) {
        if (resolverSignal.aborted) {
          throw resolverSignal.reason
        }
        throw new KeyResolutionError('Key resolution failed.', { cause })
      }
      if (resolverSignal.aborted) {
        throw resolverSignal.reason
      }
      assertAes256Key(resolved, 'resolved CEK')
      return importAesGcmKey(resolved, 'decrypt', false)
    }, signal)
  }
  assertAes256Key(key, 'CEK')
  const signal = readDecryptOptions(options)
  return createDecryptStream(async () => importAesGcmKey(key, 'decrypt', false), signal)
}

/**
 * Decrypt a scheme-2 object using a CEK recovered by `unwrapper`.
 *
 * For tag 96, the unwrapper is called once with isolated copies of all
 * recipients in wire order and an `AbortSignal` that aborts if the stream is
 * cancelled, aborted (including via `options.signal`), or fails (but not on
 * successful EOF). A tag-16 object has no recipients and fails without calling
 * it. The returned CEK is validated before any chunk is decrypted. When
 * `options.signal` aborts, both sides of the returned pair error with the exact
 * `signal.reason`, pending writes are unblocked, and any late key result is
 * discarded without importing it. As with `decrypt`, discard plaintext already
 * read if the stream fails.
 */
export function decryptWith(
  unwrapper: Unwrapper,
  options?: DecryptOptions
): ReadableWritablePair<Uint8Array, Uint8Array> {
  if (typeof unwrapper !== 'function') {
    throw new MalformedEnvelopeError(`Invalid unwrapper: expected a function, got ${describeCborType(unwrapper)}.`)
  }
  const signal = readDecryptOptions(options)
  return createDecryptStream(
    async (decoded, resolverSignal) => recoverCekKey(decoded, unwrapper, resolverSignal),
    signal
  )
}

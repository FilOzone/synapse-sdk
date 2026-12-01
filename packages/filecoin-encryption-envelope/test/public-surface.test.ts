import assert from 'assert'
import {
  DEFAULT_CHUNK_SIZE,
  KEY_SIZE,
  MAX_AES_GCM_PLAINTEXT_SIZE,
  MAX_CHUNK_SIZE,
  MAX_ENCODED_OBJECT_SIZE,
  MIN_CHUNK_SIZE,
  TAG_SIZE,
} from '../src/constants.ts'
import { ALG_A256KW, ENVELOPE_TYPE, MAX_ENVELOPE_SIZE } from '../src/cose/constants.ts'
import { EnvelopeError } from '../src/errors.ts'
// `../src/index.ts` (the root barrel) is the file under test here; every
// other test file in this package imports source files directly instead.
import * as fee from '../src/index.ts'
import { concatBytes } from './cose-fixtures.ts'

const EXPECTED_PUBLIC_CONSTANTS: Record<string, unknown> = {
  ALG_A256KW,
  DEFAULT_CHUNK_SIZE,
  ENVELOPE_TYPE,
  KEY_SIZE,
  MAX_AES_GCM_PLAINTEXT_SIZE,
  MAX_CHUNK_SIZE,
  MAX_ENCODED_OBJECT_SIZE,
  MAX_ENVELOPE_SIZE,
  MIN_CHUNK_SIZE,
  TAG_SIZE,
}

describe('public surface (src/index.ts)', () => {
  it('exposes exactly the allowlisted root runtime exports', () => {
    assert.deepStrictEqual(Object.keys(fee).sort(), [
      'aesGcm',
      'ciphertextLengthForPlaintext',
      'constants',
      'cose',
      'decrypt',
      'decryptRange',
      'decryptRangeWith',
      'decryptWith',
      'encrypt',
      'errors',
      'parse',
      'recipients',
    ])
  })

  it('parses and decrypts a range through the package root only, with a CEK and with a recipient', async () => {
    const cek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => index + 1)
    const kek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => 0x80 + index)
    const plaintext = Uint8Array.from({ length: MIN_CHUNK_SIZE * 2 + 100 }, (_, index) => index & 0xff)
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(plaintext)
        controller.close()
      },
    })
    const encoded: Uint8Array[] = []
    for await (const chunk of source.pipeThrough(
      fee.encrypt({ cek, chunkSize: MIN_CHUNK_SIZE, recipients: [{ alg: ALG_A256KW, kek }] })
    )) {
      encoded.push(chunk)
    }
    const object = concatBytes(...encoded)

    const parseOptions: fee.ParseOptions = { signal: new AbortController().signal }
    const info = await fee.parse(object, parseOptions)
    assert.strictEqual(info.scheme, 'chunked')
    if (info.scheme !== 'chunked') return
    const range = { offset: MIN_CHUNK_SIZE - 10, length: 20 } // crosses the first chunk boundary
    const expected = plaintext.subarray(range.offset, range.offset + range.length)

    const directOptions: fee.RangeDecryptOptions = { params: info.params, signal: new AbortController().signal }
    const direct = await fee.decryptRange(object, cek, range, directOptions)
    const directBytes: Uint8Array[] = []
    for await (const chunk of direct.stream) directBytes.push(chunk)
    assert.deepStrictEqual(concatBytes(...directBytes), expected)

    const unwrapper = await fee.recipients.createA256KWUnwrapper([{ kek }])
    const viaRecipient = await fee.decryptRangeWith(object, unwrapper, range, { signal: new AbortController().signal })
    const recipientBytes: Uint8Array[] = []
    for await (const chunk of viaRecipient.stream) recipientBytes.push(chunk)
    assert.deepStrictEqual(concatBytes(...recipientBytes), expected)
  })

  it('encrypt works through the package root with pipeThrough', async () => {
    const cek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => index + 1)
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'))
        controller.close()
      },
    })
    const chunks: Uint8Array[] = []
    for await (const chunk of source.pipeThrough(fee.encrypt({ cek, chunkSize: MIN_CHUNK_SIZE }))) {
      chunks.push(chunk)
    }
    // Envelope, then one final chunk: 5 plaintext bytes plus the 16-byte tag.
    assert.strictEqual(chunks.length, 2)
    assert.strictEqual(fee.cose.decodeEnvelope(chunks[0]).tag, 16)
    assert.strictEqual(chunks[1].length, 5 + 16)
  })

  it('round-trips through the package root only: encrypt then decrypt with a direct CEK', async () => {
    const cek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => index + 1)
    const plaintext = new TextEncoder().encode('hello, root barrel')
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(plaintext)
        controller.close()
      },
    })
    const options: fee.DecryptOptions = { signal: new AbortController().signal }
    const chunks: Uint8Array[] = []
    for await (const chunk of source
      .pipeThrough(fee.encrypt({ cek, chunkSize: MIN_CHUNK_SIZE }))
      .pipeThrough(fee.decrypt(cek, options))) {
      chunks.push(chunk)
    }
    assert.deepStrictEqual(concatBytes(...chunks), plaintext)
  })

  it('round-trips through the package root only: encrypt then decryptWith an A256KW recipient', async () => {
    const cek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => index + 1)
    const kek = Uint8Array.from({ length: KEY_SIZE }, (_, index) => 0x80 + index)
    const plaintext = new TextEncoder().encode('hello, root barrel')
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(plaintext)
        controller.close()
      },
    })
    const unwrapper = await fee.recipients.createA256KWUnwrapper([{ kek }])
    const options: fee.DecryptOptions = { signal: new AbortController().signal }
    const chunks: Uint8Array[] = []
    for await (const chunk of source
      .pipeThrough(fee.encrypt({ cek, chunkSize: MIN_CHUNK_SIZE, recipients: [{ alg: ALG_A256KW, kek }] }))
      .pipeThrough(fee.decryptWith(unwrapper, options))) {
      chunks.push(chunk)
    }
    assert.deepStrictEqual(concatBytes(...chunks), plaintext)
  })

  it('aesGcm exposes exactly decrypt, decryptWith, and encrypt', () => {
    assert.deepStrictEqual(Object.keys(fee.aesGcm).sort(), ['decrypt', 'decryptWith', 'encrypt'])
  })

  it('cose is decode-only: exposes exactly decodeEnvelope', () => {
    assert.deepStrictEqual(Object.keys(fee.cose).sort(), ['decodeEnvelope'])
  })

  it('recipients exposes exactly createA256KWUnwrapper', () => {
    assert.deepStrictEqual(Object.keys(fee.recipients), ['createA256KWUnwrapper'])
  })

  it('constants exposes exactly the curated public list, matching the owning modules', () => {
    assert.deepStrictEqual(Object.keys(fee.constants).sort(), Object.keys(EXPECTED_PUBLIC_CONSTANTS).sort())
    for (const [name, value] of Object.entries(EXPECTED_PUBLIC_CONSTANTS)) {
      assert.strictEqual((fee.constants as Record<string, unknown>)[name], value, name)
    }
  })

  it('errors exposes exactly the current error classes, each an EnvelopeError, and no hasErrorName helper', () => {
    const errors = fee.errors as unknown as Record<string, unknown>
    assert.deepStrictEqual(Object.keys(errors).sort(), [
      'AuthenticationError',
      'ChunkCountExceededError',
      'CriticalHeaderError',
      'CryptoOperationError',
      'EnvelopeError',
      'ExcessCiphertextError',
      'InvalidChunkSizeError',
      'InvalidCiphertextLengthError',
      'InvalidKeyError',
      'InvalidNonceError',
      'InvalidPlaintextError',
      'InvalidPlaintextLengthError',
      'InvalidRangeError',
      'InvalidSourceLengthError',
      'KeyResolutionError',
      'MalformedEnvelopeError',
      'NoUsableRecipientError',
      'RecipientAttemptLimitError',
      'RecipientUnwrapError',
      'TruncatedCiphertextError',
      'UnsupportedSchemeError',
    ])
    assert.strictEqual('hasErrorName' in errors, false)

    for (const [name, value] of Object.entries(errors)) {
      assert.strictEqual(typeof value, 'function', name)
      const ctor = value as new (...args: never[]) => unknown
      assert.ok(ctor === EnvelopeError || ctor.prototype instanceof EnvelopeError, `${name} must extend EnvelopeError`)
    }

    const truncated = new fee.errors.TruncatedCiphertextError('short')
    assert.ok(truncated instanceof fee.errors.TruncatedCiphertextError)
    assert.ok(truncated instanceof fee.errors.InvalidCiphertextLengthError)
    assert.strictEqual(truncated instanceof fee.errors.ExcessCiphertextError, false)
    assert.strictEqual(truncated.name, 'TruncatedCiphertextError')

    const excess = new fee.errors.ExcessCiphertextError('long')
    assert.ok(excess instanceof fee.errors.ExcessCiphertextError)
    assert.ok(excess instanceof fee.errors.InvalidCiphertextLengthError)
    assert.strictEqual(excess instanceof fee.errors.TruncatedCiphertextError, false)
    assert.strictEqual(excess.name, 'ExcessCiphertextError')
  })

  describe('size preflight helpers (root public API)', () => {
    function maxPlaintextForCiphertextBudget(budget: number, chunkSize: number): number {
      const stride = chunkSize + fee.constants.TAG_SIZE
      const fullChunks = Math.floor(budget / stride)
      const remainder = budget % stride
      assert.ok(remainder > fee.constants.TAG_SIZE, 'test requires a partial final chunk so +1 byte stays in the chunk')
      return fullChunks * chunkSize + (remainder - fee.constants.TAG_SIZE)
    }

    it('computes detached ciphertext length for empty input and chunk boundaries', () => {
      const chunkSize = fee.constants.DEFAULT_CHUNK_SIZE
      const tagSize = fee.constants.TAG_SIZE

      // Empty plaintext still produces one final chunk carrying only its tag.
      assert.strictEqual(fee.ciphertextLengthForPlaintext(0, chunkSize), tagSize)
      assert.strictEqual(fee.ciphertextLengthForPlaintext(0, fee.constants.MIN_CHUNK_SIZE), tagSize)

      // Chunk boundaries: one tag per chunk, no trailing empty chunk at exact multiples.
      assert.strictEqual(fee.ciphertextLengthForPlaintext(1, chunkSize), 1 + tagSize)
      assert.strictEqual(fee.ciphertextLengthForPlaintext(chunkSize - 1, chunkSize), chunkSize - 1 + tagSize)
      assert.strictEqual(fee.ciphertextLengthForPlaintext(chunkSize, chunkSize), chunkSize + tagSize)
      assert.strictEqual(fee.ciphertextLengthForPlaintext(chunkSize + 1, chunkSize), chunkSize + 1 + 2 * tagSize)
      assert.strictEqual(fee.ciphertextLengthForPlaintext(chunkSize * 2, chunkSize), chunkSize * 2 + 2 * tagSize)
      assert.strictEqual(
        fee.ciphertextLengthForPlaintext(chunkSize * 2 + 1, chunkSize),
        chunkSize * 2 + 1 + 3 * tagSize
      )
    })

    it('accepts detached ciphertext at MAX_ENCODED_OBJECT_SIZE and throws 1 byte over', () => {
      const chunkSize = fee.constants.DEFAULT_CHUNK_SIZE
      const maxPlaintext = maxPlaintextForCiphertextBudget(fee.constants.MAX_ENCODED_OBJECT_SIZE, chunkSize)

      assert.strictEqual(
        fee.ciphertextLengthForPlaintext(maxPlaintext, chunkSize),
        fee.constants.MAX_ENCODED_OBJECT_SIZE
      )
      assert.throws(
        () => fee.ciphertextLengthForPlaintext(maxPlaintext + 1, chunkSize),
        fee.errors.InvalidPlaintextLengthError
      )
    })

    it('checks full-object totals with MAX_ENVELOPE_SIZE and exact envelope lengths at and 1 byte over MAX_ENCODED_OBJECT_SIZE', () => {
      const chunkSize = fee.constants.DEFAULT_CHUNK_SIZE

      for (const envelopeLength of [fee.constants.MAX_ENVELOPE_SIZE, 100]) {
        const budget = fee.constants.MAX_ENCODED_OBJECT_SIZE - envelopeLength
        const maxPlaintext = maxPlaintextForCiphertextBudget(budget, chunkSize)

        const totalAtLimit = envelopeLength + fee.ciphertextLengthForPlaintext(maxPlaintext, chunkSize)
        assert.strictEqual(totalAtLimit, fee.constants.MAX_ENCODED_OBJECT_SIZE)
        assert.strictEqual(totalAtLimit <= fee.constants.MAX_ENCODED_OBJECT_SIZE, true)

        const totalOneOver = envelopeLength + fee.ciphertextLengthForPlaintext(maxPlaintext + 1, chunkSize)
        assert.strictEqual(totalOneOver, fee.constants.MAX_ENCODED_OBJECT_SIZE + 1)
        assert.strictEqual(totalOneOver <= fee.constants.MAX_ENCODED_OBJECT_SIZE, false)
      }
    })
  })
})

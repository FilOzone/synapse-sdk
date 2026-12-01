/**
 * Encrypt, decrypt, and inspect Filecoin Encryption Envelope objects.
 *
 * Implements the draft format under review in
 * {@link https://github.com/filecoin-project/FIPs/pull/1294 | the FEE specification proposal}.
 *
 * @example
 * ```ts
 * import * as fee from 'filecoin-encryption-envelope'
 *
 * source.pipeThrough(fee.encrypt({ cek }))  // chunked stream, the default
 * encrypted.pipeThrough(fee.decrypt(cek))    // and back
 * await fee.decryptRange(object, cek, { offset: 1024, length: 4096 })  // one byte range
 * fee.aesGcm.encrypt(plaintext, { cek })     // whole-object, opt-in
 * fee.constants.ALG_A256KW
 * ```
 *
 * @module filecoin-encryption-envelope
 */
export * as aesGcm from './aes-gcm.ts'
export {
  type ChunkedEncryptOptions,
  type DecryptOptions,
  decrypt,
  decryptWith,
  encrypt,
  type KeyResolver,
} from './aes-gcm-stream.ts'
export { ciphertextLengthForPlaintext } from './chunk-layout.ts'
export type { AppMetadata, CborValue } from './cose/headers.ts'
export * as cose from './cose/index.ts'
export * as errors from './errors.ts'
export * as constants from './public-constants.ts'
export {
  type ByteRange,
  type ChunkedEnvelopeParams,
  decryptRange,
  decryptRangeWith,
  type EnvelopeInfo,
  type ParseOptions,
  parse,
  type RandomAccessSource,
  type RangeDecryptOptions,
  type RangeResult,
} from './range/index.ts'
export * as recipients from './recipients/index.ts'

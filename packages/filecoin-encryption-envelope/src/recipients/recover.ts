import { TAG_ENCRYPT0 } from '../cose/constants.ts'
import type { DecodedEnvelope } from '../cose/decode.ts'
import { NoUsableRecipientError, RecipientUnwrapError } from '../errors.ts'
import { throwIfAborted } from '../internal/abort.ts'
import { assertAes256Key } from '../internal/keys.ts'
import { importAesGcmKey } from '../internal/web-crypto.ts'
import { toRecipientInfo } from './info.ts'
import type { Unwrapper } from './types.ts'

/**
 * Tracks built-in unwrappers created by this package so `recoverCekKey` can
 * zero their temporary unwrapped CEK buffers after import or discard without
 * ever mutating buffers returned by custom caller-supplied unwrappers.
 */
const builtInUnwrappers = new WeakSet<Unwrapper>()

/** Mark `unwrapper` as returning package-owned CEK bytes. */
export function markBuiltInUnwrapper(unwrapper: Unwrapper): Unwrapper {
  builtInUnwrappers.add(unwrapper)
  return unwrapper
}

/**
 * Recover and validate a CEK from a decoded envelope's recipients.
 *
 * For tag 96, calls `unwrapper` once with isolated copies of every recipient
 * in wire order (forwarding `signal` when provided). A tag-16 envelope or an
 * unmatched recipient list fails with `NoUsableRecipientError`; an unwrapper
 * failure becomes `RecipientUnwrapError` unless `signal` aborted, in which
 * case the exact `signal.reason` propagates. The returned key must be a
 * nonzero 32-byte CEK.
 */
async function recoverCek(
  decoded: DecodedEnvelope,
  unwrapper: Unwrapper,
  ownedByPackage: boolean,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  throwIfAborted(signal)
  if (decoded.tag === TAG_ENCRYPT0) {
    throw new NoUsableRecipientError(
      'No usable recipient: this envelope is COSE_Encrypt0 and carries no recipients; supply the CEK directly instead.'
    )
  }

  const infos = decoded.recipients.map(toRecipientInfo)
  let cek: Uint8Array | undefined
  try {
    cek = signal === undefined ? await unwrapper(infos) : await unwrapper(infos, signal)
  } catch (cause) {
    if (signal?.aborted) {
      throw signal.reason
    }
    throw new RecipientUnwrapError('Recipient key recovery failed.', { cause })
  }
  if (signal?.aborted) {
    if (ownedByPackage && cek instanceof Uint8Array) {
      cek.fill(0)
    }
    throw signal.reason
  }
  if (cek === undefined) {
    throw new NoUsableRecipientError(
      `No usable recipient: none of the ${infos.length} recipients offered a usable key.`
    )
  }
  try {
    assertAes256Key(cek, 'recovered CEK')
  } catch (cause) {
    if (ownedByPackage && cek instanceof Uint8Array) {
      cek.fill(0)
    }
    throw cause
  }
  return cek
}

/**
 * Recover, validate, and import the CEK as a non-extractable AES-GCM
 * `CryptoKey`. When `unwrapper` is a built-in package unwrapper, zeroes the
 * temporary raw CEK buffer once import completes or fails; custom unwrappers
 * retain ownership of their returned buffer.
 */
export async function recoverCekKey(
  decoded: DecodedEnvelope,
  unwrapper: Unwrapper,
  signal?: AbortSignal
): Promise<CryptoKey> {
  const ownedByPackage = builtInUnwrappers.has(unwrapper)
  const cek = await recoverCek(decoded, unwrapper, ownedByPackage, signal)
  try {
    throwIfAborted(signal)
    return await importAesGcmKey(cek, 'decrypt', false)
  } finally {
    if (ownedByPackage) {
      cek.fill(0)
    }
  }
}

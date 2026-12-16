/**
 * Sharing: wrap a node key to a recipient's public key.
 *
 * ECDH-ES over secp256k1 plus AES-256-GCM, so a recipient uses the key they
 * already have — a session key, or any service holding a local key — and
 * nothing new has to be published, registered or stored.
 *
 * A grant proves nothing about who made it. Anyone can address one to anyone,
 * with any key inside; what the recipient learns on a successful unwrap is
 * only that the descriptor was not altered in transit. Check a key before
 * writing with it: a group key against the dataset's `foc/kc` with
 * `matchesCommitment`, and a group's key by opening a known piece.
 *
 * @module
 */
import { mapHashToField } from '@noble/curves/abstract/modular.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { decode, encode } from 'cborg'
import type { Address, Hex } from 'viem'
import { bytesToHex, hexToBytes, isAddress } from 'viem'
import {
  assertFormatVersion,
  assertKeyBytes,
  bytesEqual,
  canonicalNode,
  groupKeyId,
  isUint8Array,
  localBytes,
  text,
} from './derive.ts'
import { KeysmithError, sanitizeCborCause } from './errors.ts'
import type { Grant, GrantDescriptor } from './types.ts'

/**
 * A decoded grant. Text-keyed fields such as `pieceCid` are informational and unauthenticated, so
 * treat them as untrusted. Only `pieceCid` is typed: there is deliberately no index signature, so
 * a misspelled field is a compile error rather than a silent `undefined`.
 * Any other informational key is present at runtime; narrow it from `Reflect.get(grant, key)`.
 */
export type DecodedGrant = Grant & { pieceCid?: unknown }

const ECDH_INFO = utf8ToBytes('foc/acl/ecdh/v2')
const WRAP_INFO = utf8ToBytes('foc/acl/wrap/v2')
const ALG = 'ECDH-ES+A256GCM/secp256k1'
const KEY_LENGTH = 32

/** CBOR map keys of an encoded grant. Text keys are informational. */
const FIELD = { v: 0, node: 1, owner: 2, groupKeyId: 3, epk: 4, iv: 5, ct: 6 } as const

/** Grants may arrive from anywhere, so enforce only canonical, unambiguous CBOR. */
const STRICT = {
  strict: true,
  useMaps: true,
  rejectDuplicateMapKeys: true,
  allowIndefinite: false,
  allowUndefined: false,
  allowBigInt: false,
} as const

/**
 * The key-agreement key derived from a signing key, so that one credential
 * never serves two algorithms. HKDF stretches the signing key to 48 bytes,
 * and hash-to-scalar (FIPS 186-5 §A.2.1) reduces that to a uniform scalar.
 * Deterministic, so the public half can be published once and stays valid.
 *
 * @throws If it is not a valid secp256k1 private key — an address or a public
 * key passed by mistake would otherwise hash to a key nobody holds.
 */
function ecdhSecretKey(privateKey: Hex): Uint8Array {
  if (typeof privateKey !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new KeysmithError('malformed', 'Expected a 32-byte secp256k1 private key')
  }
  const raw = hexToBytes(privateKey)
  let seed: Uint8Array | undefined
  try {
    if (!secp256k1.utils.isValidSecretKey(raw)) {
      throw new KeysmithError('malformed', 'Expected a 32-byte secp256k1 private key')
    }
    seed = hkdf(sha256, raw, undefined, ECDH_INFO, 48)
    return mapHashToField(seed, secp256k1.Point.CURVE().n)
  } finally {
    raw.fill(0)
    seed?.fill(0)
  }
}

/**
 * The public key a sender wraps to, for the holder of a secp256k1 private key.
 *
 * This is the derived key-agreement key, not the signing key's own public
 * point: publish this, not the address key.
 */
export function publicKeyOf(privateKey: Hex): Hex {
  const sk = ecdhSecretKey(privateKey)
  try {
    return bytesToHex(secp256k1.getPublicKey(sk, false))
  } finally {
    sk.fill(0)
  }
}

/**
 * Wrap a node key — a group key, a group's key, or one piece's key — to a recipient.
 *
 * The descriptor is authenticated, so a grant cannot be relabelled as one
 * naming a different group key, group or piece. The result is inert without the
 * recipient's private key, so it can be delivered or stored anywhere.
 *
 * The grant carries the descriptor in canonical form, whoever built it, and
 * nothing else: add informational fields to the returned grant if needed.
 */
export async function wrapTo(recipientPublicKey: Hex, key: Uint8Array, input: GrantDescriptor): Promise<Grant> {
  const descriptor = canonical(input)
  // Snapshot the 32-byte key into a private, non-shared ArrayBuffer before any await, then
  // re-verify the owned copy inside try so a growable SharedArrayBuffer cannot grow past 32 bytes.
  assertKeyBytes(key, 'node key')
  const keyCopy = new Uint8Array(key)
  let seed: Uint8Array<ArrayBuffer> | undefined
  let ephemeral: Uint8Array | undefined
  let kek: Uint8Array | undefined
  let kekBuf: ArrayBuffer | undefined
  try {
    assertKeyBytes(keyCopy, 'node key')
    // Accept either encoding (33-byte compressed or 65-byte uncompressed), but derive from one, or the two sides would disagree.
    if (typeof recipientPublicKey !== 'string' || !/^0x([0-9a-fA-F]{66}|[0-9a-fA-F]{130})$/.test(recipientPublicKey)) {
      throw new KeysmithError('malformed', 'Invalid recipient public key: expected a 33- or 65-byte secp256k1 point')
    }
    let pkR: Uint8Array
    try {
      pkR = secp256k1.Point.fromBytes(hexToBytes(recipientPublicKey)).toBytes(false)
    } catch (cause) {
      throw new KeysmithError('malformed', 'Invalid recipient public key: point is not on curve', { cause })
    }
    seed = new Uint8Array(secp256k1.lengths.seed ?? 48)
    crypto.getRandomValues(seed)
    ephemeral = secp256k1.utils.randomSecretKey(seed)
    seed.fill(0)
    const epk = secp256k1.getPublicKey(ephemeral, false)
    kek = deriveWrapKek(ephemeral, pkR, epk, pkR)
    const iv = new Uint8Array(12)
    crypto.getRandomValues(iv)
    kekBuf = buffer(kek)
    const aesKey = await crypto.subtle.importKey('raw', kekBuf, 'AES-GCM', false, ['encrypt'])
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: buffer(iv), additionalData: aad(descriptor) },
      aesKey,
      keyCopy.buffer
    )
    return {
      ...descriptor,
      alg: ALG,
      epk: bytesToHex(epk),
      iv: bytesToHex(iv),
      ct: bytesToHex(new Uint8Array(ct)),
    }
  } finally {
    seed?.fill(0)
    ephemeral?.fill(0)
    kek?.fill(0)
    if (kekBuf) new Uint8Array(kekBuf).fill(0)
    keyCopy.fill(0)
  }
}

/**
 * Open a grant with the recipient's private key: the grant as delivered, in
 * bytes, or as decoded by {@link decodeGrant}.
 *
 * @throws If the grant was not addressed to this key, its descriptor was
 * altered, or it is not a grant this version understands.
 */
export async function unwrapWith(privateKey: Hex, input: Grant | Uint8Array): Promise<Uint8Array> {
  const grant = isUint8Array(input) ? decodeGrant(input) : input
  if (grant == null || typeof grant !== 'object') {
    throw new KeysmithError('malformed', `A grant must be an object, got ${grant === null ? 'null' : typeof grant}`, {
      value: grant,
    })
  }
  const { alg, epk, iv, ct, ...rest } = grant
  const descriptor = canonical(rest)
  if (alg !== ALG) {
    throw new KeysmithError('malformed', 'Unsupported grant algorithm', { value: alg })
  }
  // Exactly the sizes wrapTo writes: an uncompressed point, a GCM nonce, a node key and its tag.
  const epkBytes = grantBytes(epk, 'epk', 65)
  const ivBytes = grantBytes(iv, 'iv', 12)
  const ctBytes = grantBytes(ct, 'ct', KEY_LENGTH + 16)
  const sk = ecdhSecretKey(privateKey)
  let kek: Uint8Array | undefined
  let kekBuf: ArrayBuffer | undefined
  try {
    const pkR = secp256k1.getPublicKey(sk, false)
    try {
      kek = deriveWrapKek(sk, epkBytes, epkBytes, pkR)
    } catch (cause) {
      throw new KeysmithError('malformed', "A grant's epk is not on curve", { cause, value: epk })
    }
    kekBuf = buffer(kek)
    const aesKey = await crypto.subtle.importKey('raw', kekBuf, 'AES-GCM', false, ['decrypt'])
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: buffer(ivBytes), additionalData: aad(descriptor) },
          aesKey,
          buffer(ctBytes)
        )
      )
    } catch (cause) {
      throw new KeysmithError(
        'unwrap-failed',
        'This grant does not open with this key: it is addressed to another key, or was altered',
        { cause }
      )
    }
  } finally {
    sk.fill(0)
    kek?.fill(0)
    if (kekBuf) new Uint8Array(kekBuf).fill(0)
  }
}

/**
 * Pack the grant to deliver or store it
 *
 * ```text
 * { 0: v, 1: node, 2: owner (20 bytes), 3: groupKeyId (16 bytes),
 *   4: epk (65 bytes), 5: iv (12 bytes), 6: ct (48 bytes), * text: informational }
 * ```
 *
 * Fields with text keys carry anything informational added to the grant, such as
 * a piece's CID. These informational keys are not authenticated.
 */
export function encodeGrant<G extends Grant>(grant: G): Uint8Array {
  if (grant == null || typeof grant !== 'object') {
    throw new KeysmithError('malformed', `A grant must be an object, got ${grant === null ? 'null' : typeof grant}`, {
      value: grant,
    })
  }
  const { v, node, owner, groupKeyId, alg, epk, iv, ct, ...info } = grant
  const descriptor = canonical({ v, node, owner, groupKeyId })
  if (alg !== ALG) {
    throw new KeysmithError('malformed', 'Unsupported grant algorithm', { value: alg })
  }
  const fields = new Map<number | string, unknown>([
    [FIELD.v, descriptor.v],
    [FIELD.node, descriptor.node],
    [FIELD.owner, hexToBytes(descriptor.owner)],
    [FIELD.groupKeyId, hexToBytes(descriptor.groupKeyId)],
    [FIELD.epk, grantBytes(epk, 'epk', 65)],
    [FIELD.iv, grantBytes(iv, 'iv', 12)],
    [FIELD.ct, grantBytes(ct, 'ct', KEY_LENGTH + 16)],
  ])
  for (const [key, value] of Object.entries(info)) {
    if (value !== undefined) fields.set(key, value)
  }
  try {
    return encode(fields)
  } catch (cause) {
    throw new KeysmithError('malformed', 'Grant contains a value that cannot be encoded as CBOR', { cause })
  }
}

/**
 * Read a grant delivered as bytes, without opening it: to see what it names
 * before unwrapping, or to pass to {@link holdingOf}.
 *
 * @throws If the bytes are not one canonical CBOR map holding a version 2
 * grant, with every field the right type and size, a canonical node, and no unknown numbered field.
 */
export function decodeGrant(bytes: Uint8Array): DecodedGrant {
  const input = localBytes(bytes)
  let map: unknown
  try {
    map = decode(input, STRICT)
  } catch (cause) {
    throw new KeysmithError('malformed', 'Not a grant: the bytes are not canonical CBOR', {
      cause: sanitizeCborCause(cause),
    })
  }
  // Exactly what encodeGrant writes: the decoded map must encode back to the same bytes. This refuses a
  // float `v` or reordered keys, which would otherwise decode, as `decodeArray` does for presentations.
  if (!bytesEqual(encode(map), input)) {
    throw new KeysmithError('malformed', 'Not a grant: the bytes are not canonical CBOR')
  }
  if (!(map instanceof Map)) {
    throw new KeysmithError('malformed', 'Not a grant: expected a CBOR map')
  }
  const info: Record<string, unknown> = Object.create(null)
  for (const [key, value] of map) {
    if (typeof key === 'string') {
      info[key] = value
    } else if (!Object.values(FIELD).includes(key)) {
      throw new KeysmithError('malformed', 'Not a grant this version understands: unknown field', { value: key })
    }
  }
  assertFormatVersion(map.get(FIELD.v), 'grant')
  const node = text(map.get(FIELD.node), 'A grant node')
  let isCanonical = false
  let canonicalCause: unknown
  try {
    isCanonical = canonicalNode(node) === node
  } catch (cause) {
    // A group outside the charset or limits keeps its own code, so a caller can say what is wrong
    if (cause instanceof KeysmithError && cause.code === 'bad-group') throw cause
    canonicalCause = cause
  }
  if (!isCanonical) {
    throw new KeysmithError('malformed', 'Not a grant: its node is not canonical', {
      value: node,
      ...(canonicalCause === undefined ? {} : { cause: canonicalCause }),
    })
  }
  const field = (key: number, name: string, length: number): Hex => {
    const value = map.get(key)
    if (!(value instanceof Uint8Array) || value.length !== length) {
      throw new KeysmithError('malformed', `A grant's ${name} must be ${length} bytes`, { value })
    }
    return bytesToHex(value)
  }
  return {
    ...info,
    v: 2,
    node,
    owner: field(FIELD.owner, 'owner', 20),
    groupKeyId: field(FIELD.groupKeyId, 'groupKeyId', 16),
    alg: ALG,
    epk: field(FIELD.epk, 'epk', 65),
    iv: field(FIELD.iv, 'iv', 12),
    ct: field(FIELD.ct, 'ct', KEY_LENGTH + 16),
  }
}

/** A fixed-length hex field of a grant, as bytes. */
function grantBytes(value: unknown, field: string, length: number): Uint8Array {
  const hex = text(value, `A grant's ${field}`)
  if (!/^0x[0-9a-fA-F]*$/.test(hex) || hex.length !== 2 + 2 * length) {
    throw new KeysmithError('malformed', `A grant's ${field} must be ${length} bytes of hex`, { value })
  }
  return hexToBytes(hex as Hex)
}

/** Derive key encryption key from HKDF(shared ‖ epk ‖ pkR), zeroing the shared point and IKM. */
function deriveWrapKek(privateKey: Uint8Array, publicKey: Uint8Array, epk: Uint8Array, pkR: Uint8Array): Uint8Array {
  const point = secp256k1.getSharedSecret(privateKey, publicKey, true)
  const shared = point.subarray(1)
  const ikm = new Uint8Array(shared.length + epk.length + pkR.length)
  try {
    ikm.set(shared, 0)
    ikm.set(epk, shared.length)
    ikm.set(pkR, shared.length + epk.length)
    return hkdf(sha256, ikm, undefined, WRAP_INFO, 32)
  } finally {
    point.fill(0)
    ikm.fill(0)
  }
}

/**
 * Canonicalize a grant descriptor to ensure it authenticates on the other end.
 *
 * @throws If it is not a version this code understands, or a field is malformed.
 */
function canonical(d: GrantDescriptor): GrantDescriptor {
  if (typeof d !== 'object' || d === null) {
    throw new KeysmithError('malformed', 'A grant descriptor must be an object')
  }
  assertFormatVersion(d.v, 'grant')
  if (typeof d.owner !== 'string' || !isAddress(d.owner, { strict: false })) {
    throw new KeysmithError('malformed', "A grant's owner must be an address")
  }
  const owner = d.owner.toLowerCase()
  return {
    v: 2,
    node: canonicalNode(d.node),
    owner: owner as Address,
    groupKeyId: groupKeyId(d.groupKeyId),
  }
}

/**
 * The authenticated fields of a canonical descriptor, in a fixed order:
 * `[v, node, owner, groupKeyId]` as deterministic CBOR (RFC 8949 §4.2.1), with
 * the owner and group key as bytes, so every implementation produces the same
 * bytes. Exactly these four are covered; anything else carried alongside a
 * grant is informational and unauthenticated.
 */
const aad = (d: GrantDescriptor): ArrayBuffer =>
  buffer(encode([d.v, d.node, hexToBytes(d.owner), hexToBytes(d.groupKeyId)]))

/** Helper: WebCrypto takes a non-shared ArrayBuffer; noble and viem return views. */
const buffer = (view: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return copy.buffer
}

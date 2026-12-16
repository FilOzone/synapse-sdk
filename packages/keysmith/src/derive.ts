/**
 * Derivation: one wallet signature per group key, then HKDF all the way down.
 *
 * ```text
 * sig         = signTypedData(GroupKey{owner, groupKeyId})    owner signs for the group key id
 * groupKey    = HKDF(r‖s, "foc/acl/group-key/v2")            the root
 *               (salt = Argon2id(password, hash(sig message)) if a password is given)
 * keyForGroup = HKDF(groupKey, "foc/acl/group/v2"‖group)     a group's key, one step per path segment
 * pieceKey    = HKDF(node, "foc/acl/piece/v2"‖salt)          node: whichever key above the piece is held
 * ```
 *
 * The quoted strings are wire values: they are signed or hashed, so changing one changes every key.
 *
 * @module
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import type { Address, Hex } from 'viem'
import { bytesToHex, hashTypedData, hexToBytes, isAddress, recoverAddress } from 'viem'
import { format1Error, KeysmithError } from './errors.ts'
import type {
  DerivedGroupKey,
  DeriveGroupKeyOptions,
  GrantDescriptor,
  GrantNode,
  GroupKeyMessage,
  GroupKeyRef,
  Holding,
  PieceMetadata,
  PieceMetadataV2,
  PieceMetadataView,
  TypedDataSigner,
  WriteTarget,
} from './types.ts'

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
/** Half the secp256k1 group order; an `s` above this is the malleable form. */
const HALF_N = N / 2n

/**
 * Sparse EIP-712 message block to be signed by the root wallet.
 * Note: Deliberately carries neither `chainId` nor `verifyingContract`
 * as out primary concern is long-term access to the stored pieces,
 * no matter what chain or contract they were initially associated with.
 *
 * **Never add a field here, and never zero-fill one.** The separator is
 * hashed over the fields that are present, so `{name, version}` and
 * `{name, version, chainId: 0, verifyingContract: 0x00…}` are different
 * domains, different signatures, and different keys. Any change orphans
 * every key ever derived, with no migration path.
 */
export const DOMAIN = { name: 'Filecoin Encryption', version: '2' } as const

/**
 * Parameters of the typed data signature that roots a group key.
 * `GroupKey` and `groupKeyId` are wire names: do not rename.
 */
export const GROUP_KEY_TYPES = {
  GroupKey: [
    { name: 'owner', type: 'address' },
    { name: 'groupKeyId', type: 'bytes16' },
  ],
} as const

const INFO = {
  groupKey: 'foc/acl/group-key/v2',
  group: 'foc/acl/group/v2',
  piece: 'foc/acl/piece/v2',
  commitment: 'foc/kc/v2',
} as const

/**
 * The one check for a format version field (grant `v`, link and presentation versions, `foc/v`):
 * exactly the number 2. `1` or `"1"` is keysmith 0.1.0's and gets {@link format1Error}; anything else is unsupported.
 * `absent` also passes `undefined`, `string` also passes `"2"`: for input that is not typed CBOR we wrote.
 *
 * @param what The noun for the message, e.g. `grant`: "a grant with v 1", "Unsupported grant version".
 * @throws If `v` is not accepted.
 */
export function assertFormatVersion(
  v: unknown,
  what: string,
  { absent = false, string = false, linkIndex }: { absent?: boolean; string?: boolean; linkIndex?: number } = {}
): void {
  const opts = linkIndex === undefined ? { value: v } : { value: v, linkIndex }
  if (v === 1 || v === '1') throw format1Error(`a ${what} with v 1`, opts)
  if (v === 2 || (absent && v === undefined) || (string && v === '2')) return
  throw new KeysmithError('malformed', `Unsupported ${what} version`, opts)
}

/** The FWSS data-set metadata key the commitment is written to. */
export const COMMITMENT_KEY = 'foc/kc'

const derive = (ikm: Uint8Array, info: string, length = 32, salt?: Uint8Array): Uint8Array =>
  hkdf(sha256, ikm, salt, utf8ToBytes(info), length)

/** Realm-safe Uint8Array check (works across iframes and Node vm contexts, and for Buffer). */
export function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]'
}

/** Rewrap a cross-realm Uint8Array as a local Uint8Array view without copying, for libraries using instanceof. */
export function localBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (isUint8Array(value)) {
    const view = value as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  return value as Uint8Array
}

/** Byte-for-byte equality check for two Uint8Arrays. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** Require a live 32-byte Uint8Array key (rejects detached/empty views and non-byte inputs). */
export function assertKeyBytes(key: unknown, what = 'node key'): Uint8Array {
  if (!isUint8Array(key) || key.length !== 32) {
    throw new KeysmithError(
      'malformed',
      `Expected a 32-byte ${what}, got ${isUint8Array(key) ? `${key.length} bytes` : key === null ? 'null' : typeof key}`
    )
  }
  return key
}

/**
 * Argon2id cost for a group key password: RFC 9106's second recommended
 * option (64 MiB, 3 passes), with one lane since JS runs single-threaded.
 * The commitment is public, so a phished signature lets an attacker test
 * guesses offline; this is what makes each one expensive.
 *
 * **Never change these**, the version included: any change orphans every
 * password-protected group key.
 */
const PASSWORD_KDF = { t: 3, m: 65536, p: 1, dkLen: 32, version: 0x13 } as const

/**
 * A password in the form it is stretched from: UTF-8 of its Unicode NFC form.
 *
 * @throws If it is empty or not well-formed Unicode.
 */
function passwordBytes(password: unknown): Uint8Array {
  if (typeof password !== 'string') {
    throw new KeysmithError(
      'malformed',
      `A password must be a string, got ${password === null ? 'null' : typeof password}`
    )
  }
  if (/\p{Cs}/u.test(password) || password.length === 0) {
    throw new KeysmithError('malformed', 'A password must be non-empty, well-formed Unicode (no lone surrogates)')
  }
  return utf8ToBytes(password.normalize('NFC'))
}

/**
 * The HKDF salt for a password-protected group key: Argon2id over the
 * password, salted with the signed message's hash, so it is unique to the
 * owner and group key id and nothing can be precomputed across them.
 */
const passwordSalt = (password: Uint8Array, messageHash: Hex): Promise<Uint8Array> =>
  argon2idAsync(password, hexToBytes(messageHash), PASSWORD_KDF)

function randomHex(length: number): Hex {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytesToHex(bytes)
}

/** A fresh per-piece salt. Public: it only has to travel with the piece. */
export const newSalt = (): Hex => randomHex(16)

/**
 * A fresh group key id: 16 random bytes. Public, not a key.
 * Must be unique to a wallet, so that a grant for one group key cannot be
 * relabelled as another.
 */
export const newGroupKeyId = (): Hex => randomHex(16)

/**
 * Canonical form of a group key id: 16 bytes of hex, lowercase, prefixed with `0x`.
 *
 * @throws If it is not 16 bytes of hex.
 */
export function groupKeyId(id: string): Hex {
  const lower = text(id, 'A group key id').toLowerCase()
  if (!/^0x[0-9a-f]{32}$/.test(lower)) {
    throw new KeysmithError('malformed', 'A group key id is 16 bytes of hex', { value: id })
  }
  return lower as Hex
}

export function groupKeyMessage(ref: GroupKeyRef): GroupKeyMessage {
  if (typeof ref.owner !== 'string' || !isAddress(ref.owner)) {
    throw new KeysmithError('malformed', 'owner must be an address')
  }
  return { owner: ref.owner, groupKeyId: groupKeyId(ref.groupKeyId) }
}

/**
 * Sign for one group key and derive its key.
 *
 * The signature is the root secret, and it never leaves this function: the
 * caller gets the group key and the public commitment, and has nothing
 * else to guard.
 *
 * For a new group key this signs twice and compares, which catches a
 * non-deterministic signer before any data depends on it, at the cost of a second
 * wallet prompt. For an existing one, pass the commitment its dataset records
 * (`foc/kc`): it signs once, and the commitment catches the same faults. See
 * {@link DeriveGroupKeyOptions}.
 *
 * With `options.password`, the key also depends on that password, so a
 * phished signature alone no longer yields it. Lose the password and the
 * group key is lost: nothing else can recover it. Only a recorded commitment
 * can tell a wrong password from a right one, so reopen a protected group key
 * with both `password` and `commitment`, and have the user confirm the
 * password when creating one: a typo there silently roots the group key under
 * the typo.
 *
 * Only the owner's own wallet can sign: a key signed by any other wallet,
 * a session key included, is not the key the owner's wallet derives, and
 * nothing downstream could tell. Delegates receive a grant instead.
 *
 * The result carries the group key descriptor, so an owner writes the same way
 * a delegate does — `writeTarget(descriptor, groupKey, group)` — with the group key
 * taken from what was actually signed.
 *
 * @throws Before any signing, if `options.password` is empty or not well-formed
 * Unicode, or `options.commitment` is not a commitment in format v2. After signing,
 * if the signer is not deterministic, is not the owner, does not produce an ECDSA
 * signature, or derives a key that does not match `options.commitment` (with a
 * password, most often a wrong password).
 */
export async function deriveGroupKey(
  signer: TypedDataSigner,
  ref: GroupKeyRef,
  options: DeriveGroupKeyOptions = {}
): Promise<DerivedGroupKey> {
  const message = groupKeyMessage(ref)
  // Refuse bad options before the wallet prompts, not after
  const password = options.password == null ? undefined : passwordBytes(options.password)
  let groupKey: Uint8Array
  try {
    if (options.commitment != null) commitmentFormat(options.commitment)
    const args = { domain: DOMAIN, types: GROUP_KEY_TYPES, primaryType: 'GroupKey' as const, message }
    const first = await signer.signTypedData(args)
    if (options.verifySigner ?? options.commitment == null) {
      const second = await signer.signTypedData(args)
      if (first !== second) {
        throw new KeysmithError(
          'non-deterministic-signer',
          'Signer is not deterministic (RFC 6979 expected), so it cannot root a group key. ' +
            'Signing the same message twice produced different signatures.'
        )
      }
    }
    const rs = lowSrs(first)
    let salt: Uint8Array | undefined
    try {
      const hash = hashTypedData(args)
      await assertSignedBy(message.owner, hash, rs)
      salt = password == null ? undefined : await passwordSalt(password, hash)
      groupKey = derive(rs, INFO.groupKey, 32, salt)
    } finally {
      rs.fill(0)
      salt?.fill(0)
    }
  } finally {
    password?.fill(0)
  }
  try {
    if (options.commitment != null && !matchesCommitment(groupKey, options.commitment)) {
      const cause =
        options.password == null
          ? 'the group key may need a password'
          : 'the password is wrong, or this group key has none'
      throw new KeysmithError(
        'commitment-mismatch',
        `This key does not match the recorded commitment: ${cause}; ` +
          'or the signer is not deterministic, or the commitment belongs to another group key.'
      )
    }
    return { groupKey, commitment: commitment(groupKey), descriptor: grantDescriptor(ref, 'groupKey') }
  } catch (error) {
    groupKey.fill(0)
    throw error
  }
}

/**
 * `v` is dropped, and `s` normalised, before anything is derived, so recovery
 * tries both parities: the owner's address must be one of the two candidates.
 */
async function assertSignedBy(owner: Address, hash: Hex, rs: Uint8Array): Promise<void> {
  const r = bytesToHex(rs.subarray(0, 32))
  const s = bytesToHex(rs.subarray(32, 64))
  let recovered = false
  let lastCause: unknown
  for (const yParity of [0, 1]) {
    try {
      if ((await recoverAddress({ hash, signature: { r, s, yParity } })).toLowerCase() === owner.toLowerCase()) {
        return
      }
      recovered = true
    } catch (cause) {
      lastCause = cause
    }
  }
  if (!recovered) {
    throw new KeysmithError('invalid-signature', 'Could not recover a signer from this ECDSA signature', {
      cause: lastCause,
    })
  }
  throw new KeysmithError(
    'wrong-signer',
    "This signature is not from the group key owner. Only the owner's wallet can sign for its group key; " +
      'a delegate, such as a session key, receives a grant instead.'
  )
}

/**
 * A non-secret commitment to the group key, for FWSS data-set metadata:
 * `v2.<32 hex digits>`, where `v2` is the format of the value.
 */
export const commitment = (groupKey: Uint8Array): string =>
  `v2.${bytesToHex(derive(assertKeyBytes(groupKey, 'group key'), INFO.commitment, 16)).slice(2)}`

function commitmentFormat(recorded: string): string {
  // Not a version field but a `v<n>.` prefix, so it keeps its own check
  if (typeof recorded === 'string' && /^v1\./.test(recorded)) throw format1Error('a v1 commitment', { value: recorded })
  if (typeof recorded !== 'string' || !/^v2\.[0-9a-f]{32}$/.test(recorded)) {
    throw new KeysmithError('malformed', 'Not a group key commitment in format v2', { value: recorded })
  }
  return recorded
}

/**
 * Verifies that `groupKey` is the key you expect: the right root wallet and the right
 * group key. Check this before using any key received in a grant.
 *
 * @throws If the recorded value is not a commitment in this format.
 */
export function matchesCommitment(groupKey: Uint8Array, recorded: string): boolean {
  return commitment(groupKey) === commitmentFormat(recorded)
}

/**
 * Canonicalize signature:`r‖s` with `s` normalised to the low half, and `v` dropped.
 *
 * Only a plain secp256k1 ECDSA signature is accepted. A contract account or
 * smart wallet answers `signTypedData` with an ABI-encoded blob whose leading
 * bytes are structure rather than secret; deriving from those would mint a
 * key an attacker could enumerate, so anything that is not 64 or 65 bytes with
 * `r, s ∈ [1, n−1]` is refused.
 */
export function lowSrs(signature: Hex): Uint8Array {
  if (typeof signature !== 'string' || !/^0x([0-9a-fA-F]{2})+$/.test(signature)) {
    throw new KeysmithError(
      'invalid-signature',
      'Expected a 64- or 65-byte ECDSA signature in hex. ' +
        'Contract accounts and smart wallets return other encodings and cannot root a group key.'
    )
  }
  const raw = hexToBytes(signature)
  let lowSBytes: Uint8Array | undefined
  try {
    if (raw.length !== 64 && raw.length !== 65) {
      throw new KeysmithError(
        'invalid-signature',
        `Expected a 64- or 65-byte ECDSA signature, got ${raw.length} bytes. ` +
          'Contract accounts and smart wallets return other encodings and cannot root a group key.'
      )
    }
    const r = BigInt(bytesToHex(raw.subarray(0, 32)))
    const s = BigInt(bytesToHex(raw.subarray(32, 64)))
    if (r < 1n || r >= N || s < 1n || s >= N) {
      throw new KeysmithError(
        'invalid-signature',
        'Signature r and s must lie in [1, n−1]; this is not a secp256k1 ECDSA signature.'
      )
    }
    const lowS = s > HALF_N ? N - s : s
    lowSBytes = hexToBytes(`0x${lowS.toString(16).padStart(64, '0')}`)
    const out = new Uint8Array(64)
    out.set(raw.subarray(0, 32), 0)
    out.set(lowSBytes, 32)
    return out
  } finally {
    raw.fill(0)
    lowSBytes?.fill(0)
  }
}

/**
 * The key for a group. Groups form a tree, and a group's key is derived
 * from its parent's, so holding a group also opens every group beneath it.
 */
export const keyForGroup = (groupKey: Uint8Array, group: string): Uint8Array =>
  walk(assertKeyBytes(groupKey, 'group key'), groupPath(group).split('/'))

function walk(key: Uint8Array, names: string[]): Uint8Array {
  let current = key
  for (const name of names) {
    let next: Uint8Array
    try {
      next = derive(current, `${INFO.group}${name}`)
    } finally {
      if (current !== key) current.fill(0)
    }
    current = next
  }
  return current
}

/** A group name: 1–32 of `a-z`, `0-9`, `.`, `_` and `-`, starting with a letter or digit. */
const GROUP_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/

/** The most names a group path may have. Its own limit: a delegation need not add one. */
export const MAX_GROUP_DEPTH = 8

/** The longest a group path may be, in bytes, counting each `/` and not a `group:` prefix. */
export const MAX_GROUP_PATH_LENGTH = 128

/**
 * Check a group name, which is derived from as it is written: 1–32 of `a-z`, `0-9`, `.`, `_` and `-`,
 * starting with a letter or digit. Anything else is refused, not fixed up, so no one derives a key from
 * a name that only looks like the one they meant. Group names are public: they travel in grant nodes
 * and in a piece's `foc/group` label.
 *
 * @throws If the name is not in that form.
 */
export function groupName(name: string): string {
  if (!GROUP_NAME.test(text(name, 'A group name'))) {
    throw new KeysmithError(
      'bad-group',
      'A group name is 1 to 32 of a-z, 0-9, ".", "_" and "-", starting with a letter or digit',
      { value: name }
    )
  }
  return name
}

/**
 * Check a group path: 1 to {@link MAX_GROUP_DEPTH} group names joined by `/`, top group first, and at most
 * {@link MAX_GROUP_PATH_LENGTH} bytes in all.
 *
 * @throws If the path is too long, too deep, or any name in it is not a group name.
 */
export function groupPath(path: string): string {
  if (text(path, 'A group path').length > MAX_GROUP_PATH_LENGTH) {
    throw new KeysmithError('bad-group', `A group path is at most ${MAX_GROUP_PATH_LENGTH} bytes`, { value: path })
  }
  const names = path.split('/')
  if (names.length > MAX_GROUP_DEPTH) {
    throw new KeysmithError('bad-group', `A group path has at most ${MAX_GROUP_DEPTH} names`, { value: path })
  }
  return names.map(groupName).join('/')
}

/** What a grant node means. Path and salt are canonical. */
export type NodeKind = { kind: 'groupKey' } | { kind: 'group'; path: string } | { kind: 'piece'; salt: Hex }

/**
 * Parse a grant node: `'groupKey'`, `'group:<path>'` or `'piece:<salt>'`. Every decision about a node
 * goes through this, never a string compare.
 *
 * @throws If the node is not one of those, or its path or salt is malformed.
 */
export function nodeKind(node: string): NodeKind {
  if (text(node, 'A grant node') === 'groupKey') return { kind: 'groupKey' }
  if (node.startsWith('group:')) return { kind: 'group', path: groupPath(node.slice('group:'.length)) }
  if (node.startsWith('piece:')) {
    const salt = saltOf(node.slice('piece:'.length))
    if (salt.length !== 2 + 2 * 16) {
      throw new KeysmithError('malformed', 'A piece node names a 16-byte salt', { value: node })
    }
    return { kind: 'piece', salt }
  }
  throw new KeysmithError('malformed', 'Unrecognised grant node', { value: node })
}

/**
 * A grant node with path and salt canonical. The node is signed or bound into the wrap's AAD,
 * so it is written only in this form.
 */
export function canonicalNode(node: string): GrantNode {
  const k = nodeKind(node)
  if (k.kind === 'groupKey') return 'groupKey'
  if (k.kind === 'group') return `group:${k.path}`
  return `piece:${k.salt}`
}

/**
 * The metadata to record on a data set for this group key: its id under `foc/gkid` and the group key
 * `commitment` (from {@link commitment}) under `foc/kc`, so the chain alone can list a wallet's group keys.
 *
 * Synapse reuses a data set only on an exact metadata match. To keep adding to an existing data set,
 * pass that data set's metadata as it is, rather than rebuilding it here.
 *
 * @throws If the id is not 16 bytes of hex, or `groupKeyCommitment` is not a commitment in format v2.
 */
export function dataSetMetadata(ref: GroupKeyRef, groupKeyCommitment: string): Record<string, string> {
  return { 'foc/gkid': groupKeyId(ref.groupKeyId), [COMMITMENT_KEY]: commitmentFormat(groupKeyCommitment) }
}

/**
 * The group key id a data set's metadata records under `foc/gkid`, canonical, or `undefined` if it records none.
 * A data set without `foc/gkid`, including one written by keysmith 0.1.0 (`foc/ks`), returns `undefined`, so a
 * lookup across a wallet's data sets skips it. `undefined` does not mean "not encrypted": a data set recording
 * `foc/ks`, or a `v1.` `foc/kc`, is a keysmith 0.1.0 encrypted data set, and an app should not add new data to it.
 *
 * @throws If the metadata is not an object, or `foc/gkid` is malformed or not a string.
 */
export function groupKeyIdOf(metadata: Readonly<Record<string, string>>): Hex | undefined {
  if (metadata == null || typeof metadata !== 'object') {
    throw new KeysmithError(
      'malformed',
      `Data set metadata must be an object, got ${metadata === null ? 'null' : typeof metadata}`,
      { value: metadata }
    )
  }
  const id = own(metadata, 'foc/gkid')
  return id === undefined ? undefined : groupKeyId(id as string)
}

/**
 * The grant node for one piece, from its envelope metadata: `piece:<salt>`.
 *
 * A piece grant is bound to the salt, not the CID: the salt is what the key is
 * derived from, it has one canonical spelling, and `keyForEnvelope` checks it
 * against the envelope at no cost. Carry the piece's CID beside the grant to
 * tell the recipient where to fetch it.
 */
export const pieceNode = (metadata: Pick<PieceMetadata, 'foc/salt'>): GrantNode =>
  `piece:${pieceSalt(own(metadata, 'foc/salt'))}`

/**
 * The wallet a piece is gated to, as the labels spell it. Absent or falsy means not gated.
 *
 * @throws If `foc/own` is truthy but not an address: refused rather than read as not gated.
 */
export function gatedOwner(value: unknown): Address | undefined {
  if (!value) return undefined
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) {
    throw new KeysmithError('malformed', 'foc/own must be an address', { value })
  }
  return value
}

/**
 * The canonical group path a piece's labels name under `foc/group`, if any.
 *
 * @throws If the path is malformed.
 */
export function groupLabelOf(m: Readonly<Record<string, unknown>>): string | undefined {
  const group = own(m, 'foc/group')
  if (group == null) return undefined
  return groupPath(group as string)
}

/**
 * The format check for a piece's labels, and the group key id they name under `foc/gkid`, canonical.
 * Both readers go through here: {@link readPieceMetadata} (envelope) and the claim side.
 *
 * `lenient` is the one deliberate difference. Envelope labels are typed CBOR that keysmith wrote, so `foc/v` is
 * exactly 2. A provider on the claim side may pass labels parsed from Go or JSON, so `foc/v` may also be absent or "2".
 *
 * @throws If the labels are from keysmith 0.1.0 (`foc/v` 1, or `foc/ks` without `foc/gkid`), `foc/v` is not
 * accepted, or the id is malformed.
 */
export function labelsGroupKeyId(m: Readonly<Record<string, unknown>>, { lenient }: { lenient: boolean }): Hex {
  const gkid = own(m, 'foc/gkid')
  if (gkid === undefined && own(m, 'foc/ks') !== undefined) throw format1Error('a piece with foc/ks labels')
  assertFormatVersion(own(m, 'foc/v'), 'piece label', lenient ? { absent: true, string: true } : {})
  return groupKeyId(gkid as string)
}

/**
 * Read a piece's envelope metadata (`foc/v` 2: `foc/gkid`, `foc/group`) into one canonical shape.
 *
 * Takes the metadata as FEE returns it (`info.appMetadata`), unvalidated.
 *
 * @throws If `foc/v` is not 2 (an envelope from keysmith 0.1.0 is `foc/v` 1, or `foc/ks`), or a field is malformed.
 */
export function readPieceMetadata(
  envelopeMetadata: PieceMetadataV2 | Readonly<Record<string, unknown>> | undefined
): PieceMetadataView {
  if (envelopeMetadata == null || typeof envelopeMetadata !== 'object') {
    throw new KeysmithError(
      'malformed',
      `A piece's envelope metadata must be an object, got ${envelopeMetadata === null ? 'null' : typeof envelopeMetadata}`,
      { value: envelopeMetadata }
    )
  }
  const m = envelopeMetadata as Readonly<Record<string, unknown>>
  // Format changes break key derivation, so guard first
  const id = labelsGroupKeyId(m, { lenient: false })
  const group = groupLabelOf(m)
  const owner = gatedOwner(own(m, 'foc/own'))
  return {
    ...(owner === undefined ? {} : { owner }),
    groupKeyId: id,
    ...(group === undefined ? {} : { group }),
    salt: pieceSalt(own(m, 'foc/salt')),
  }
}

/**
 * A label read as an own property only: an inherited one, from a prototype or a polluted
 * `Object.prototype`, is not a label.
 */
export const own = (m: object, key: string): unknown => (Object.hasOwn(m, key) ? Reflect.get(m, key) : undefined)

/** A salt in the form it is derived from and compared in: hex bytes, lowercase. */
function saltOf(salt: unknown): Hex {
  const lower = text(salt, 'A piece salt').toLowerCase()
  if (!/^0x([0-9a-f]{2})+$/.test(lower)) {
    throw new KeysmithError('malformed', 'A piece salt is hex bytes', { value: salt })
  }
  return lower as Hex
}

/**
 * A piece's salt as every reader takes it, envelope and claims alike: exactly 16 bytes of hex,
 * canonical. Anything else is refused.
 *
 * @throws If it is not a string of 16 bytes of hex.
 */
export function pieceSalt(salt: unknown): Hex {
  const canonical = saltOf(salt)
  if (canonical.length !== 2 + 2 * 16) {
    throw new KeysmithError(
      'malformed',
      `A piece salt is 16 random bytes, from newSalt(); got ${(canonical.length - 2) / 2}`,
      {
        value: salt,
      }
    )
  }
  return canonical
}

/** The key for one piece. Never reused: FEE requires a fresh key per object. */
export const pieceKey = (node: Uint8Array, salt: Hex): Uint8Array =>
  derive(assertKeyBytes(node, 'node key'), `${INFO.piece}${saltOf(salt)}`)

/**
 * Untrusted input arrives as parsed JSON, so check a field is a string before
 * treating it as one, and say which field it was.
 */
export function text(value: unknown, what: string): string {
  if (typeof value !== 'string') {
    throw new KeysmithError('malformed', `${what} must be a string, got ${value === null ? 'null' : typeof value}`, {
      value,
    })
  }
  return value
}

/**
 * Piece FEE envelope metadata entries. Read them back with {@link readPieceMetadata}.
 *
 * A piece grant covers whatever piece carries its salt, so a salt must be unique to one piece:
 * always take it from {@link newSalt}, and never reuse one.
 *
 * Everything a reader needs travels with the piece, so a copy opens wherever
 * replication or repair puts it.
 */
export function pieceMetadata(ref: GroupKeyRef, options: { salt: Hex; group?: string }): PieceMetadata {
  if (
    ref == null ||
    typeof ref !== 'object' ||
    typeof ref.owner !== 'string' ||
    !isAddress(ref.owner, { strict: false })
  ) {
    throw new KeysmithError('malformed', 'owner must be an address')
  }
  // A stale `scope` would be dropped silently, leaving a piece nobody can open.
  if (options == null || typeof options !== 'object') {
    throw new KeysmithError('malformed', 'pieceMetadata options must be an object')
  }
  if ('scope' in options) throw new KeysmithError('malformed', 'pieceMetadata takes `group`, not `scope`')
  const salt = pieceSalt(options.salt)
  return {
    'foc/v': 2,
    'foc/own': ref.owner.toLowerCase() as Address,
    'foc/gkid': groupKeyId(ref.groupKeyId),
    ...(options.group == null ? {} : { 'foc/group': groupPath(options.group) }),
    'foc/salt': salt,
  }
}

/**
 * The descriptor naming what a grant unlocks, ready for `wrapTo()`.
 *
 * Build descriptors with `grantDescriptor()` rather than filling the
 * structure by hand: the descriptor is authenticated as the grant's AAD and
 * compared byte for byte, so the owner is lowercased and the group key is
 * spelled exactly as the envelope spells it.
 */
export function grantDescriptor(ref: GroupKeyRef, node: GrantNode): GrantDescriptor {
  if (
    ref == null ||
    typeof ref !== 'object' ||
    typeof ref.owner !== 'string' ||
    !isAddress(ref.owner, { strict: false })
  ) {
    throw new KeysmithError('malformed', 'owner must be an address')
  }
  return {
    v: 2,
    node: canonicalNode(node),
    owner: ref.owner.toLowerCase() as Address,
    groupKeyId: groupKeyId(ref.groupKeyId),
  }
}

/**
 * Derive a piece's key from whichever node the caller holds.
 *
 * A group key holder walks the piece's whole group path. A group holder walks
 * the rest of the path below its own group — which works only if its group is the
 * piece's group or an ancestor of it. A piece holder already has the key, and
 * gets it back only for the piece whose salt it names.
 *
 * Takes the metadata as FEE returns it (`info.appMetadata`),
 * unvalidated, and checks every field before using it (see {@link readPieceMetadata}).
 *
 * Pass the grant that delivered the key as `holding` where you have it: then the
 * piece's owner and group key are checked against the grant too, so a key from the
 * wrong group key fails here with a clear reason rather than later inside FEE. A descriptor's `v` follows
 * {@link holdingOf}: absent, or exactly 2.
 *
 * @throws If the piece is not format 2, belongs to another owner or group key
 * than the grant, the held group does not contain the piece's group, or the held
 * piece is a different piece.
 */
export function keyForEnvelope(
  node: Uint8Array,
  envelopeMetadata: PieceMetadataV2 | Readonly<Record<string, unknown>> | undefined,
  holder: Holding | GrantDescriptor = 'groupKey'
): Uint8Array {
  const key = assertKeyBytes(node, 'node key')
  // Checks every field before it is used
  const piece = readPieceMetadata(envelopeMetadata)

  // Given the grant itself, check the piece is in the grant's group key before deriving anything
  let holding: Holding
  if (holder === 'groupKey') {
    holding = 'groupKey'
  } else if (typeof holder !== 'object' || holder === null) {
    throw new KeysmithError('malformed', 'holder must be "groupKey", a holding object, or a grant descriptor')
  } else if ('node' in holder) {
    holding = holdingOf(holder)
    if (groupKeyId(holder.groupKeyId) !== piece.groupKeyId) {
      throw new KeysmithError('not-covered', 'This key is for another group key than the piece.', {
        value: piece.groupKeyId,
      })
    }
    if (typeof holder.owner !== 'string' || !isAddress(holder.owner, { strict: false })) {
      throw new KeysmithError('malformed', 'owner must be an address')
    }
    if (piece.owner != null && piece.owner.toLowerCase() !== holder.owner.toLowerCase()) {
      throw new KeysmithError('not-covered', 'This key is from another owner than the piece.', { value: piece.owner })
    }
  } else if ('piece' in holder || 'group' in holder) {
    holding = holder
  } else {
    throw new KeysmithError('malformed', 'holder must be "groupKey", a holding object, or a grant descriptor')
  }

  // If a direct piece grant, verify this is for the correct piece before deriving
  if (holding !== 'groupKey' && 'piece' in holding) {
    if (saltOf(holding.piece) !== piece.salt) {
      throw new KeysmithError(
        'piece-mismatch',
        'This piece key belongs to another piece: the envelope names a different salt.',
        { value: piece.salt }
      )
    }
    return new Uint8Array(key)
  }

  // Verify the held group contains the piece's group before deriving
  const group = piece.group
  const target = group == null ? [] : group.split('/')
  const held = holding === 'groupKey' ? [] : groupPath(holding.group).split('/')
  if (held.length > target.length || held.some((name, i) => name !== target[i])) {
    throw new KeysmithError(
      'not-covered',
      "The held group does not contain this piece's group; a group opens itself and the groups beneath it.",
      { value: group }
    )
  }

  // Go!
  const groupKey = walk(key, target.slice(held.length))
  try {
    return pieceKey(groupKey, piece.salt)
  } finally {
    if (groupKey !== key) groupKey.fill(0)
  }
}

/**
 * A FEE key resolver for pieces this node reaches: pass it to `fee.decrypt()`,
 * which calls it with the envelope's metadata before decrypting a byte.
 *
 * ```ts
 * await encrypted.pipeThrough(fee.decrypt(Keysmith.keyResolver(groupKey))).pipeTo(sink)
 * ```
 *
 * The metadata is not yet authenticated when FEE calls this; it is checked as
 * strictly as any other envelope, and a tampered label derives a key that the
 * content tags then reject.
 */
export const keyResolver =
  (node: Uint8Array, holding: Holding | GrantDescriptor = 'groupKey') =>
  (info: { appMetadata?: Readonly<Record<string, unknown>> }): Uint8Array =>
    keyForEnvelope(node, info.appMetadata, holding)

/**
 * Which node a grant carries, ready to pass to {@link keyForEnvelope}.
 *
 * A group key, a group's key and a piece key are all 32 bytes of HKDF output, so
 * nothing distinguishes them once unwrapped — but the grant that delivered the
 * key does, so keep the whole grant, not just the key.
 *
 * Takes a full grant or just `{ node }`. For an in-memory descriptor, `v` may be absent but, if present, must be
 * exactly 2 (see {@link assertFormatVersion}). Only decoded bytes (`decodeGrant`, `unwrapWith`) require `v: 2`.
 *
 * @throws If `v` is present and not 2 (`v` 1 is keysmith 0.1.0's), or the node is not one this version understands.
 */
export function holdingOf(grant: Pick<GrantDescriptor, 'node'> & { v?: unknown }): Holding {
  if (typeof grant !== 'object' || grant === null) {
    throw new KeysmithError('malformed', 'A grant descriptor must be an object')
  }
  assertFormatVersion(grant.v, 'grant', { absent: true })
  const k = nodeKind(grant.node)
  if (k.kind === 'groupKey') return 'groupKey'
  return k.kind === 'piece' ? { piece: k.salt } : { group: k.path }
}

/**
 * Everything a delegate needs to write a piece, taken from the grant that
 * delegated it: the group key to record, the group to label it with,
 * and the key to derive its piece key from.
 *
 * The grant decides what is allowed. A group key grant may write under any group
 * or none; a group grant only under its own group or a group beneath it, and
 * defaults to its own group. A piece grant cannot write at all: its key belongs
 * to one existing piece, and FEE needs a fresh key for every object. Anything
 * else is refused here, before a piece is encrypted under a key its intended
 * readers could never derive.
 *
 * @throws If the grant's `v` is present and not 2 (as {@link holdingOf}), the grant is a piece grant, the group lies outside the grant's subtree, or the key is not 32 bytes.
 */
export function writeTarget(grant: GrantDescriptor, nodeKey: Uint8Array, group?: string): WriteTarget {
  const key = assertKeyBytes(nodeKey, 'node key')
  const holding = holdingOf(grant)
  if (holding !== 'groupKey' && 'piece' in holding) {
    throw new KeysmithError(
      'not-covered',
      'A piece grant opens one existing piece and cannot write: FEE needs a fresh key for every object.'
    )
  }
  const held = holding === 'groupKey' ? [] : holding.group.split('/')
  const path = group == null ? held : groupPath(group).split('/')
  if (held.length > path.length || held.some((name, i) => name !== path[i])) {
    throw new KeysmithError(
      'not-covered',
      'This grant does not cover the target group; it cannot write outside its subtree.',
      { value: group }
    )
  }
  return {
    ref: { owner: grant.owner, groupKeyId: groupKeyId(grant.groupKeyId) },
    ...(path.length === 0 ? {} : { group: path.join('/') }),
    key: path.length === held.length ? new Uint8Array(key) : walk(key, path.slice(held.length)),
  }
}

import assert from 'assert'
import { decode, encode } from 'cborg'
import type { Address, Hex } from 'viem'
import { bytesToHex, hexToBytes } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  authorizationHeader,
  type ClaimChain,
  type ClaimSigner,
  decodeDelivery,
  decodePresentation,
  delegateClaim,
  encodeDelivery,
  encodePresentation,
  inspectDelivery,
  keyCommitmentOf,
  MAX_REQUEST_LIFETIME,
  openDelivery,
  type PieceLabels,
  pickGrant,
  READ_GRANT_TYPES,
  reaches,
  rootClaim,
  scopeAuthorizationHeader,
  signRequest,
  signScopeRequest,
  type VerifiedClaim,
  verifyChain,
  verifyPresentation,
} from '../src/claims.ts'
import {
  commitment,
  DOMAIN,
  deriveGroupKey,
  grantDescriptor,
  keyForEnvelope,
  keyForGroup,
  newSalt,
  readPieceMetadata,
} from '../src/derive.ts'
import { KeysmithError } from '../src/errors.ts'
import { decodeGrant, encodeGrant, publicKeyOf, wrapTo } from '../src/wrap.ts'

const owner = privateKeyToAccount(generatePrivateKey())
const aKey = generatePrivateKey()
const bKey = generatePrivateKey()
const a = privateKeyToAccount(aKey)
const b = privateKeyToAccount(bKey)
const stranger = privateKeyToAccount(generatePrivateKey())
const keyId = '0x00112233445566778899aabbccddeeff' as Hex
const chainId = 314159n
const ref = { owner: owner.address, groupKeyId: keyId }
const now = 1_800_000_000
const expires = now + 7 * 86400

const keys = async () => deriveGroupKey(owner, ref)
const labels = (group?: string, salt: Hex = newSalt()): PieceLabels => ({
  'foc/own': owner.address.toLowerCase(),
  'foc/gkid': keyId,
  ...(group ? { 'foc/group': group } : {}),
  'foc/salt': salt,
})
const without = (o: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key)) as PieceLabels
const PIECE = hexToBytes('0x0155912024a8a2a4d3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3a4a3')

/** The root for `a`, signed by the owner. */
async function root(node: string, maxDepth: number) {
  const { groupKey, commitment: kc } = await keys()
  const { chain, nodeKey } = await rootClaim(owner, {
    ...ref,
    chainId,
    groupKey,
    node,
    bearer: a.address,
    maxDepth,
    expires,
  })
  return { chain, groupKey, kc, key: nodeKey }
}

describe('claims', () => {
  it('verifies a root signed by the owner until it expires, and refuses one signed by anyone else', async () => {
    const { chain, groupKey, kc, key } = await root('groupKey', 1)
    assert.deepEqual(key, groupKey)
    assert.equal(`v2.${chain.groupKeyCommitment.slice(2)}`, kc)
    const claim = await verifyChain(chain, { now })
    assert.equal(claim.bearer, a.address)
    assert.equal(claim.node, 'groupKey')
    assert.equal(claim.expires, expires)
    await assert.rejects(verifyChain(chain, { now: expires + 3600 }), /expired/)
    await assert.rejects(verifyChain({ ...chain, expires: expires + 86400 }, { now }), /not signed by the owner/)

    const input = { ...ref, chainId, groupKey, node: 'groupKey', bearer: a.address, maxDepth: 1, expires }
    await assert.rejects(rootClaim(stranger, input), /must be signed by/)
    const forged = await rootClaim(stranger, { ...input, owner: stranger.address })
    await assert.rejects(verifyChain({ ...forged.chain, owner: owner.address }, { now }), /not signed by the owner/)
    await assert.rejects(rootClaim(owner, { ...input, expires: undefined as never }), /expires must be unix seconds/)
  })

  it('derives the root key from the group key, for a group and for one piece', async () => {
    const { groupKey } = await keys()
    const base = { ...ref, chainId, groupKey, bearer: a.address, maxDepth: 0, expires }
    const grouped = await rootClaim(owner, { ...base, node: 'group:team' })
    assert.deepEqual(grouped.nodeKey, keyForGroup(groupKey, 'team'))

    const piece = labels('team', newSalt())
    const one = await rootClaim(owner, { ...base, node: `piece:${piece['foc/salt']}`, piece })
    assert.deepEqual(one.nodeKey, keyForEnvelope(groupKey, { 'foc/v': 2, ...piece }))
    await assert.rejects(
      rootClaim(owner, { ...base, node: `piece:${piece['foc/salt']}` }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'needs-piece-labels' &&
        /needs the piece's labels/.test(err.message) &&
        !err.message.includes(piece['foc/salt']) &&
        err.value === `piece:${piece['foc/salt']}`
    )
    const otherPiece = labels('team')
    await assert.rejects(
      rootClaim(owner, { ...base, node: `piece:${piece['foc/salt']}`, piece: otherPiece }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'piece-mismatch' &&
        !err.message.includes(piece['foc/salt']) &&
        err.value === otherPiece['foc/salt']
    )
  })

  it('delegates narrower links with keys derived from the parent, and refuses wider, deeper or forged ones', async () => {
    const { chain, groupKey, key: team } = await root('group:team', 1)
    const alice = { node: 'group:team/alice', maxDepth: 0 }
    const { chain: two, nodeKey } = await delegateClaim(a, chain, { ...alice, parentKey: team, bearer: b.address })
    assert.deepEqual(nodeKey, keyForGroup(groupKey, 'team/alice'))
    const claim = await verifyChain(two, { now })
    assert.equal(claim.node, 'group:team/alice')
    assert.equal(claim.expires, expires)

    // A key that is not the parent's cannot be delegated from: the honest path cannot mint a wrong key.
    const random = crypto.getRandomValues(new Uint8Array(32))
    await assert.rejects(
      delegateClaim(a, chain, { ...alice, parentKey: random, bearer: b.address }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'commitment-mismatch' &&
        err.linkIndex === 0 &&
        err.value === undefined &&
        /parentKey is not the key link 0 commits to/.test(err.message)
    )
    await assert.rejects(
      delegateClaim(a, chain, { node: 'group:other', parentKey: team, bearer: b.address, maxDepth: 0 }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 1 &&
        err.value === 'group:other' &&
        /widens link 0's node/.test(err.message) &&
        !err.message.includes('group:other') &&
        !err.message.includes('group:team')
    )
    await assert.rejects(
      delegateClaim(b, two, { ...alice, parentKey: nodeKey, bearer: stranger.address }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 2 &&
        /exceeds link 1's maxDepth/.test(err.message)
    )
    const forged = await delegateClaim(stranger, chain, { ...alice, parentKey: team, bearer: b.address })
    await assert.rejects(
      verifyChain(forged.chain, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'wrong-signer' &&
        err.linkIndex === 1 &&
        /not signed by link 0's bearer/.test(err.message)
    )
    const deepened = { ...two, links: [two.links[0], { ...two.links[1], maxDepth: 3 }] } as typeof two
    await assert.rejects(
      verifyChain(deepened, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'wrong-signer' &&
        err.linkIndex === 1 &&
        /not signed by link 0's bearer/.test(err.message)
    )
    await assert.rejects(
      verifyChain(two, { now: expires + 3600 }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'expired' && /expired/.test(err.message)
    )

    // A piece link: the key is the piece's own, derived through the parent's group.
    const piece = labels('team/notes', newSalt())
    const one = await delegateClaim(a, chain, {
      node: `piece:${piece['foc/salt']}`,
      parentKey: team,
      bearer: b.address,
      maxDepth: 0,
      piece,
    })
    assert.deepEqual(one.nodeKey, keyForEnvelope(groupKey, { 'foc/v': 2, ...piece }))
  })

  it('opens a delivery, checking bearer, node and the key against its commitment', async () => {
    const { chain, groupKey, kc, key: aliceKey } = await root('group:team/alice', 0)
    const grant = await wrapTo(publicKeyOf(aKey), aliceKey, grantDescriptor(ref, 'group:team/alice'))
    const delivery = encodeDelivery(chain, grant)
    const opened = await openDelivery(aKey, delivery, { now })
    assert.deepEqual(opened.key, aliceKey)
    assert.equal(`v2.${opened.claim.groupKeyCommitment.slice(2)}`, kc)
    assert.equal(commitment(opened.key).slice(3), opened.claim.keyCommitment.slice(2))

    await assert.rejects(openDelivery(bKey, delivery, { now }), /another bearer/)
    const swapped = await wrapTo(
      publicKeyOf(aKey),
      keyForGroup(groupKey, 'team/bob'),
      grantDescriptor(ref, 'group:team/alice')
    )
    await assert.rejects(openDelivery(aKey, encodeDelivery(chain, swapped), { now }), /does not match the commitment/)
    const otherNode = await wrapTo(publicKeyOf(aKey), aliceKey, grantDescriptor(ref, 'group:team'))
    assert.throws(() => encodeDelivery(chain, otherNode), /another node/)
    // Built elsewhere, without encodeDelivery's check: the bearer still refuses it.
    const [, links] = decode(delivery, { useMaps: true }) as [number, unknown]
    await assert.rejects(openDelivery(aKey, encode([2, links, encodeGrant(otherNode)]), { now }), /another node/)
    assert.equal(opened.expired, false)
  })

  it('refuses a delivery whose inner grant is not canonical CBOR', async () => {
    const { chain, key } = await root('group:team', 0)
    const grant = encodeGrant(await wrapTo(publicKeyOf(aKey), key, grantDescriptor(ref, 'group:team')))
    const [, links] = decode(encodeDelivery(chain, decodeGrant(grant)), { useMaps: true }) as [number, unknown]
    const wrap = (inner: Uint8Array) => encode([2, links, inner])
    // `v` 2 as a double: the outer delivery is canonical, only the grant inside is not
    const double = new Uint8Array([0xa7, 0x00, 0xfb, 0x40, 0, 0, 0, 0, 0, 0, 0, ...grant.subarray(3)])
    assert.deepStrictEqual([...grant.subarray(0, 3)], [0xa7, 0x00, 0x02])
    assert.throws(() => decodeDelivery(wrap(double)), /Not a grant: the bytes are not canonical CBOR/)
    await assert.rejects(openDelivery(aKey, wrap(double), { now }), /Not a grant: the bytes are not canonical CBOR/)
    await assert.rejects(
      inspectDelivery(a.address, wrap(double), { now }),
      /Not a grant: the bytes are not canonical CBOR/
    )
    const fields = [...(decode(grant, { useMaps: true }) as Map<number, unknown>)].reverse()
    const reordered = new Uint8Array([0xa7, ...fields.flatMap(([k, v]) => [...encode(k), ...encode(v)])])
    assert.throws(() => decodeDelivery(wrap(reordered)), /Not a grant: the bytes are not canonical CBOR/)
    assert.equal((await openDelivery(aKey, wrap(grant), { now })).claim.node, 'group:team')
  })

  it('opens an expired delivery for its key, but refuses to use its claim', async () => {
    const { chain, key: team } = await root('group:team', 1)
    const delivery = encodeDelivery(chain, await wrapTo(publicKeyOf(aKey), team, grantDescriptor(ref, 'group:team')))
    const later = expires + 3600

    // A key does not expire: the bearer can still decrypt with it.
    const opened = await openDelivery(aKey, delivery, { now: later })
    assert.equal(opened.expired, true)
    assert.deepEqual(opened.key, team)

    // The claim does: anything that would present or pass it on refuses, before a provider has to.
    await assert.rejects(
      signRequest(a, chain, { pieceCid: PIECE, expires: later + 120, now: later }),
      /The claim expired at .*: get a new grant to fetch from a gating provider/
    )
    await assert.rejects(
      delegateClaim(a, chain, { node: 'group:team/x', parentKey: team, bearer: b.address, maxDepth: 0, now: later }),
      /get a new grant to delegate/
    )
    await assert.rejects(verifyChain(chain, { now: later }), /expired/)
    const { groupKey } = await keys()
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node: 'groupKey',
        bearer: a.address,
        maxDepth: 0,
        expires,
        now: later,
      }),
      /get a new grant to issue a root/
    )
  })

  it('verifies a presentation the way a gating provider would', async () => {
    const { chain, key: team } = await root('group:team', 1)
    const { chain: two } = await delegateClaim(a, chain, {
      node: 'group:team/alice',
      parentKey: team,
      bearer: b.address,
      maxDepth: 0,
    })
    const present = async (signer = b, at = now + 120, signedAt = now) =>
      encodePresentation(two, await signRequest(signer, two, { pieceCid: PIECE, expires: at, now: signedAt }))
    const check = (bytes: Uint8Array, piece: PieceLabels, at = now, network = chainId) =>
      verifyPresentation(bytes, { pieceCid: PIECE, piece, chainId: network, now: at })

    assert.equal((await check(await present(), labels('team/alice'))).bearer, b.address)
    assert.equal((await check(await present(), labels('team/alice/notes'))).node, 'group:team/alice')
    await assert.rejects(check(await present(), labels('team/bob')), /does not reach this piece/)
    await assert.rejects(check(await present(), labels()), /does not reach this piece/)
    await assert.rejects(check(await present(a), labels('team/alice')), /not signed by the final bearer/)
    await assert.rejects(check(await present(b, now - 3600, now - 3700), labels('team/alice')), /expired/)
    await assert.rejects(check(await present(b, now + 3600, now + 3500), labels('team/alice')), /too long/)
    await assert.rejects(check(await present(), labels('team/alice'), now, 314n), /another network/)
    const otherPiece = PIECE.slice()
    otherPiece[otherPiece.length - 1] ^= 1
    const elsewhere = encodePresentation(
      two,
      await signRequest(b, two, { pieceCid: otherPiece, expires: now + 120, now })
    )
    await assert.rejects(check(elsewhere, labels('team/alice')), /another piece/)
    await assert.rejects(
      check(await present(), { ...labels('team/alice'), 'foc/own': stranger.address }),
      /another owner/
    )
    const ungated: PieceLabels = { 'foc/gkid': keyId, 'foc/salt': newSalt() }
    assert.ok(await check(await present(), ungated))
  })

  it('signs only a request expiry the gate accepts', async () => {
    const { chain } = await root('groupKey', 0)
    const sign = (at: number) => signRequest(a, chain, { pieceCid: PIECE, expires: at, now })
    const longest = now + MAX_REQUEST_LIFETIME + 60
    assert.ok(await sign(longest))
    await assert.rejects(sign(longest + 1), /must expire within 300 seconds/)
    assert.ok(await sign(now - 60))
    await assert.rejects(sign(now - 61), /not in the past/)
  })

  it('round-trips CBOR, and refuses links that repeat root fields, carry unknown ones or lack a signature', async () => {
    const { chain, groupKey } = await root('groupKey', 1)
    const { chain: two } = await delegateClaim(a, chain, {
      node: 'group:x',
      parentKey: groupKey,
      bearer: b.address,
      maxDepth: 0,
    })
    const grant = await wrapTo(publicKeyOf(bKey), keyForGroup(groupKey, 'x'), grantDescriptor(ref, 'group:x'))
    assert.deepEqual(decodeDelivery(encodeDelivery(two, grant)).chain, two)
    const request = await signRequest(b, two, { pieceCid: PIECE, expires: now + 120, now })
    assert.deepEqual(decodePresentation(encodePresentation(two, request)), { chain: two, request })

    const [, links, grantBytes] = decode(encodeDelivery(two, grant), { useMaps: true }) as [
      number,
      Map<number, unknown>[],
      Uint8Array,
    ]
    const [l0, l1] = links as [Map<number, unknown>, Map<number, unknown>]
    const redo = (r: Map<number, unknown>, l: Map<number, unknown>) => encode([2, [r, l], grantBytes])
    const without = (m: Map<number, unknown>, k: number) => new Map([...m].filter(([key]) => key !== k))
    assert.throws(() => decodeDelivery(redo(l0, new Map(l1).set(2, hexToBytes(owner.address)))), /root-only field/)
    assert.throws(() => decodeDelivery(redo(l0, new Map(l1).set(11, expires))), /root-only field/)
    assert.throws(
      () => decodeDelivery(redo(l0, new Map(l1).set(12, 1))),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.linkIndex === 1 &&
        err.value === 12 &&
        /unknown field/.test(err.message) &&
        !err.message.includes('12')
    )
    assert.throws(() => decodeDelivery(redo(without(l0, 8), l1)), /signature must be 65 bytes/)
    assert.throws(() => decodeDelivery(redo(without(l0, 11), l1)), /root expiry/)
    assert.throws(
      () => decodeDelivery(encode([3, links, grantBytes])),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === 3 &&
        /Unsupported delivery version/.test(err.message) &&
        !err.message.includes('3')
    )
    const old = (err: unknown) =>
      err instanceof KeysmithError &&
      err.code === 'format-1' &&
      /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message)
    assert.throws(() => decodeDelivery(encode([1, links, grantBytes])), old, 'a version 1 delivery')
    assert.throws(() => decodeDelivery(redo(new Map(l0).set(0, 1), l1)), old, 'a version 1 link')
    assert.throws(
      () => decodeDelivery(redo(l0, new Map(l1).set(0, 3))),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.linkIndex === 1 &&
        err.value === 3 &&
        /Unsupported claim link 1 version/.test(err.message) &&
        !err.message.includes('3')
    )
    assert.throws(
      () => decodePresentation(encode([1, [l0, l1], new Map([[0, PIECE]])])),
      old,
      'a version 1 presentation'
    )
    assert.throws(
      () => decodePresentation(encode([3, [l0, l1], new Map([[0, PIECE]])])),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === 3 &&
        /Unsupported presentation version/.test(err.message) &&
        !err.message.includes('3')
    )
  })

  it('builds the Authorization header a gating provider verifies', async () => {
    const { chain } = await root('groupKey', 0)
    const header = await authorizationHeader(a, chain, { pieceCid: PIECE, now })
    const [scheme, token = ''] = header.split(' ')
    assert.equal(scheme, 'FOC-Grant')
    assert.match(token, /^[A-Za-z0-9_-]+$/) // base64url, unpadded
    // Pieces of other lengths give payloads that base64 would pad
    for (const cut of [1, 2]) {
      const other = await authorizationHeader(a, chain, { pieceCid: PIECE.subarray(cut), now })
      assert.match(other, /^FOC-Grant [A-Za-z0-9_-]+$/)
    }
    const bytes = Uint8Array.from(atob(token.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    assert.equal(decodePresentation(bytes).request.expires, now + MAX_REQUEST_LIFETIME - 60)
    const claim = await verifyPresentation(bytes, { pieceCid: PIECE, piece: labels(), chainId, now })
    assert.equal(claim.bearer, a.address)

    // Refused before signing, as signRequest refuses: too long, or an expired chain
    await assert.rejects(authorizationHeader(a, chain, { pieceCid: PIECE, now, expiresIn: 3600 }), /must expire within/)
    assert.ok(await authorizationHeader(a, chain, { pieceCid: PIECE, now, expiresIn: MAX_REQUEST_LIFETIME + 60 }))
    await assert.rejects(
      authorizationHeader(a, chain, { pieceCid: PIECE, now, expiresIn: MAX_REQUEST_LIFETIME + 61 }),
      /must expire within/
    )
    await assert.rejects(authorizationHeader(a, chain, { pieceCid: PIECE, now, expiresIn: 1.5 }), /whole Unix seconds/)
    await assert.rejects(authorizationHeader(a, chain, { pieceCid: PIECE, now: now + 0.5 }), /whole Unix seconds/)
    await assert.rejects(
      authorizationHeader(a, chain, { pieceCid: PIECE, now: expires + 1 }),
      /get a new grant to fetch from a gating provider/
    )
  })

  it('signs one header without a piece for every piece the chain reaches', async () => {
    const { chain } = await root('groupKey', 0)
    const header = await scopeAuthorizationHeader(a, chain, { now })
    const bytes = Uint8Array.from(atob(header.slice('FOC-Grant '.length).replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0)
    )
    assert.equal(decodePresentation(bytes).request.pieceCid, undefined)
    for (const pieceCid of [PIECE, PIECE.subarray(1)]) {
      assert.equal((await verifyPresentation(bytes, { pieceCid, piece: labels(), chainId, now })).bearer, a.address)
    }
    await assert.rejects(authorizationHeader(a, chain, { pieceCid: new Uint8Array(), now }), /non-empty bytes/)
    await assert.rejects(authorizationHeader(a, chain, { now } as never), /needs a piece CID/)
    await assert.rejects(signRequest(a, chain, { expires: now + 120, now } as never), /needs a piece CID/)

    // It holds for the grant it was signed for only, even under another grant with the same final bearer
    const { chain: narrow } = await root('group:team', 0)
    const scoped = await signScopeRequest(a, narrow, { expires: now + 120, now })
    assert.equal(scoped.pieceCid, undefined)
    // A per-piece request keeps a required pieceCid in its type
    const named: Uint8Array = (await signRequest(a, narrow, { pieceCid: PIECE, expires: now + 120, now })).pieceCid
    assert.deepEqual(named, PIECE)
    await verifyPresentation(encodePresentation(narrow, scoped), {
      pieceCid: PIECE,
      piece: labels('team'),
      chainId,
      now,
    })
    await assert.rejects(
      verifyPresentation(encodePresentation(chain, scoped), { pieceCid: PIECE, piece: labels('other'), chainId, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'wrong-signer'
    )
  })

  it('picks the narrowest live grant that reaches a piece or group', () => {
    const held = (node: string, more: Partial<VerifiedClaim> = {}) => ({
      claim: {
        owner: owner.address,
        groupKeyId: keyId,
        chainId,
        expires,
        node,
        bearer: a.address,
        ...more,
      } as VerifiedClaim,
    })
    const salt = newSalt()
    const whole = held('groupKey')
    const team = held('group:team')
    const alice = held('group:team/alice')
    const alice2 = held('group:team/alice', { expires: expires + 1 })
    const piece = held(`piece:${salt}`)
    const grants = [whole, team, alice, piece, alice2]
    const pick = (target: Parameters<typeof pickGrant>[1], from = grants, at = now) =>
      pickGrant(from, target, { chainId, now: at })

    assert.equal(pick({ piece: labels('team/alice/notes', salt) }), piece)
    assert.equal(pick({ piece: labels('team/alice/notes') }), alice2) // deepest group; on a tie, the later expiry
    assert.equal(pick({ piece: labels('team/bob') }), team)
    assert.equal(pick({ piece: labels() }), whole) // no foc/group: only the group key reaches it
    assert.equal(pick({ ...ref, group: 'team/alice/notes' }), alice2)
    assert.throws(() => pick({ ...ref, group: 'team/caf\u00e9' }), { code: 'bad-group' }) // refused, not fixed up
    assert.equal(pick({ ...ref, group: 'team' }, [alice, piece]), undefined) // nothing wide enough: ask for one
    // Depth wins over expiry: a deeper grant expiring sooner still beats a shallower one
    const soon = held('group:team/alice', { expires: expires - 100 })
    assert.equal(pick({ piece: labels('team/alice/notes') }, [team, soon]), soon)
    assert.equal(pick({ ...ref, group: 'team/alice' }, [whole, team, soon]), soon)

    // Skipped: expired, another network, another group key, another owner
    assert.equal(pick({ piece: labels('team/x') }, [team], expires), undefined)
    assert.equal(pick({ piece: labels('team/x') }, [held('group:team', { chainId: 314n })]), undefined)
    const elsewhere = held('group:team', { groupKeyId: '0xffeeddccbbaa99887766554433221100' })
    assert.equal(pick({ piece: labels('team/x') }, [elsewhere]), undefined)
    assert.equal(pick({ piece: labels('team/x') }, [held('group:team', { owner: stranger.address })]), undefined)
    assert.equal(pick({ ...ref, group: 'team/x' }, [held('group:team', { owner: stranger.address })]), undefined)

    // A bad target fails the same way whatever is held
    for (const from of [[whole], [whole, team], []]) {
      assert.throws(() => pick({ ...ref, group: '' }, from))
      assert.throws(() => pick({ ...ref, group: 'team/' }, from))
      assert.throws(() => pick({ ...ref, owner: '0xnope' as Address, group: 'team' }, from))
    }

    // A stale `scope` would read as "no group" and could pick a grant that is too broad
    for (const from of [[whole], []]) {
      assert.throws(() => pick({ ...ref, scope: 'team' } as never, from), /takes `group`, not `scope`/)
    }
  })

  it('skips a held grant whose node does not parse, rather than throwing', () => {
    const held = (node: string) => ({
      claim: { owner: owner.address, groupKeyId: keyId, chainId, expires, node, bearer: a.address } as VerifiedClaim,
    })
    const team = held('group:team')
    for (const bad of ['keyspace', 'scope:team', 'piece:0xab', '']) {
      const stale = held(bad)
      for (const target of [{ piece: labels('team/x') }, { ...ref, group: 'team/x' }]) {
        assert.equal(pickGrant([stale, team], target, { chainId, now }), team, `${bad} before`)
        assert.equal(pickGrant([team, stale], target, { chainId, now }), team, `${bad} after`)
        assert.equal(pickGrant([stale], target, { chainId, now }), undefined, `${bad} alone`)
      }
    }
  })

  it('normalizes a signer that returns v = 0/1 or a high s to the one accepted form', async () => {
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
    const loose = {
      signTypedData: async (args: Parameters<typeof owner.signTypedData>[0]) => {
        const sig = hexToBytes(await owner.signTypedData(args))
        const s = BigInt(bytesToHex(sig.subarray(32, 64)))
        const high = (n - s).toString(16).padStart(64, '0')
        return `${bytesToHex(sig.subarray(0, 32))}${high}${sig[64] === 27 ? '01' : '00'}` as Hex
      },
    }
    const { groupKey } = await keys()
    const { chain: fromLoose } = await rootClaim(loose, {
      ...ref,
      chainId,
      groupKey,
      node: 'groupKey',
      bearer: a.address,
      maxDepth: 0,
      expires,
    })
    assert.deepEqual(
      decodeDelivery(
        encodeDelivery(fromLoose, await wrapTo(publicKeyOf(aKey), groupKey, grantDescriptor(ref, 'groupKey')))
      ).chain,
      fromLoose
    )
    assert.ok(await verifyChain(fromLoose, { now }))
  })

  it("carries a piece root's locator, unsigned, through a delivery", async () => {
    const { groupKey } = await keys()
    const piece = labels('team', newSalt())
    const node = `piece:${piece['foc/salt']}` as const
    const { chain, nodeKey } = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node,
      bearer: a.address,
      maxDepth: 0,
      expires,
      piece,
      pieceCid: PIECE,
    })
    assert.deepEqual(chain.links[0]?.pieceCid, PIECE)
    const delivery = encodeDelivery(chain, await wrapTo(publicKeyOf(aKey), nodeKey, grantDescriptor(ref, node)))
    assert.deepEqual(decodeDelivery(delivery).chain, chain)
    assert.deepEqual((await openDelivery(aKey, delivery, { now })).key, nodeKey)
  })

  it('writes a caller-supplied node in canonical form, and refuses a group out of policy', async () => {
    const team = await root('group:team/finance', 1)
    assert.equal((await verifyChain(team.chain, { now })).node, 'group:team/finance')
    assert.deepEqual(team.key, keyForGroup(team.groupKey, 'team/finance'))
    await assert.rejects(root('group:team/cafe\u0301', 1), { code: 'bad-group' })
    await assert.rejects(root('group:Team', 1), { code: 'bad-group' })
    assert.equal((await root('groupKey', 0)).chain.links[0]?.node, 'groupKey')
    await assert.rejects(root('keyspace', 0), /Unrecognised grant node/)
  })

  it('decides what a node reaches from the group label', () => {
    const piece = labels('team/alice')
    for (const node of ['groupKey', 'group:team', 'group:team/alice']) assert.ok(reaches(node, piece), node)
    assert.ok(!reaches('group:team/bob', piece))
    assert.ok(!reaches('group:team/bob', labels()))
    assert.ok(reaches(`piece:${piece['foc/salt']}`, piece))
  })

  it('verifies a presentation, refusing pieces outside the claim node without echoing group names', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const check = (piece: PieceLabels) => verifyPresentation(bytes, { pieceCid: PIECE, piece, chainId, now })
    assert.equal((await check(labels('team/x'))).node, 'group:team')
    await assert.rejects(
      check(labels('other')),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /does not reach this piece/.test(err.message) &&
        !err.message.includes('other') &&
        !err.message.includes('team') &&
        err.value === 'other'
    )
    await assert.rejects(
      check(labels()),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /does not reach this piece/.test(err.message) &&
        err.value === undefined
    )
  })

  it('accepts foc/v absent, 2 or "2", and refuses 0.1.0 labels and any other foc/v', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const check = (piece: unknown) =>
      verifyPresentation(bytes, { pieceCid: PIECE, piece: piece as PieceLabels, chainId, now })
    // A provider may pass it as a string (from Go or JSON), or not at all
    for (const v of ['2', 2, undefined]) {
      assert.equal((await check({ ...labels('team/x'), 'foc/v': v })).node, 'group:team', `foc/v ${v}`)
    }
    for (const v of [3, '3', 0, 'x', null, 2.5]) {
      const bad = { ...labels('team/x'), 'foc/v': v }
      await assert.rejects(
        check(bad),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          /Unsupported piece label version/.test(err.message) &&
          err.value === v &&
          !err.message.includes(JSON.stringify(v))
      )
    }
    const old = /keysmith 0\.1\.0 \(format 1\) data is not supported/
    const held = [
      { claim: { node: 'group:team', owner: owner.address, groupKeyId: keyId, chainId, expires, bearer: a.address } },
    ] as { claim: VerifiedClaim }[]
    const format1 = (v?: 1 | '1') => {
      const { 'foc/gkid': id, 'foc/group': group, ...rest } = labels('team/x')
      return { ...rest, 'foc/ks': id, 'foc/scope': group, ...(v === undefined ? {} : { 'foc/v': v }) }
    }
    for (const piece of [format1(1), format1('1'), format1(), { ...labels('team/x'), 'foc/v': 1 }]) {
      await assert.rejects(check(piece), old)
      assert.throws(() => pickGrant(held, { piece: piece as PieceLabels }, { chainId, now }), old)
    }
  })

  it('claim-side labels accept foc/v absent or "2" where the envelope side is strict, on purpose: providers may parse labels from Go/JSON', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    for (const v of [undefined, '2']) {
      const piece = { ...labels('team/x'), 'foc/v': v } as PieceLabels
      assert.equal((await verifyPresentation(bytes, { pieceCid: PIECE, piece, chainId, now })).node, 'group:team')
      assert.throws(() => readPieceMetadata(piece as never), /Unsupported piece label version/, `envelope foc/v ${v}`)
    }
  })

  it('names keysmith 0.1.0 for foc/ks labels without foc/v or foc/gkid, on both sides', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const old = /keysmith 0\.1\.0 \(format 1\) data is not supported: a piece with foc\/ks labels/
    const ks = { 'foc/own': owner.address.toLowerCase(), 'foc/ks': keyId, 'foc/salt': newSalt() } // gated, or the labels are not read
    assert.throws(() => readPieceMetadata(ks), old)
    assert.throws(() => keyForEnvelope(new Uint8Array(32), ks), old)
    await assert.rejects(verifyPresentation(bytes, { pieceCid: PIECE, piece: ks as never, chainId, now }), old)
  })

  it('reads the group key id from foc/gkid', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const other = '0xffeeddccbbaa99887766554433221100' as Hex
    const piece = labels('team/x')
    assert.equal((await verifyPresentation(bytes, { pieceCid: PIECE, piece, chainId, now })).node, 'group:team')
    const wrong = { ...piece, 'foc/gkid': other }
    await assert.rejects(
      verifyPresentation(bytes, { pieceCid: PIECE, piece: wrong, chainId, now }),
      /belongs to another owner or group key/
    )
  })

  it('refuses a present foc/own that is not an address, and treats a falsy one as not gated', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const piece = labels('secret')
    const held = [
      {
        claim: {
          node: 'group:team',
          owner: owner.address,
          groupKeyId: keyId,
          chainId,
          expires,
          bearer: a.address,
        } as VerifiedClaim,
      },
    ]
    for (const bad of [1, true, ['x'], {}, 'nope']) {
      const bent = { ...piece, 'foc/own': bad } as never
      await assert.rejects(
        verifyPresentation(bytes, { pieceCid: PIECE, piece: bent, chainId, now }),
        /foc\/own must be an address/
      )
      assert.throws(() => pickGrant(held, { piece: bent }, { chainId, now }), /foc\/own must be an address/)
      assert.throws(() => readPieceMetadata({ ...piece, 'foc/v': 2, 'foc/own': bad }), /foc\/own must be an address/)
    }
    for (const falsy of [undefined, null, '']) {
      const ungated = { ...piece, 'foc/own': falsy } as never
      assert.equal(
        (await verifyPresentation(bytes, { pieceCid: PIECE, piece: ungated, chainId, now })).node,
        'group:team'
      )
      assert.equal(readPieceMetadata({ ...piece, 'foc/v': 2, 'foc/own': falsy }).owner, undefined)
    }
    assert.equal(
      (await verifyPresentation(bytes, { pieceCid: PIECE, piece: {} as never, chainId, now })).node,
      'group:team'
    )
    const rest = { 'foc/gkid': keyId, 'foc/salt': 'x' } as never
    assert.equal((await verifyPresentation(bytes, { pieceCid: PIECE, piece: rest, chainId, now })).node, 'group:team')
  })

  it('reads only the label a decision needs, so a bad label throws only where it is used', async () => {
    const { chain: whole } = await root('groupKey', 0)
    const { chain: team } = await root('group:team', 0)
    const present = async (chain: typeof whole) =>
      encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const [wholeBytes, teamBytes] = [await present(whole), await present(team)]
    const grant = (node: string) => [
      {
        claim: { owner: owner.address, groupKeyId: keyId, chainId, expires, node, bearer: a.address } as VerifiedClaim,
      },
    ]
    const salt = newSalt()
    const base = {
      'foc/own': owner.address.toLowerCase(),
      'foc/gkid': keyId,
      'foc/group': 'team/alice',
      'foc/salt': salt,
    }
    const outcome = async (f: () => unknown) => {
      try {
        return String(await f())
      } catch {
        return 'throw'
      }
    }
    // [labels, reaches: group key, group, piece; presented to a group key root, a group root; picked for: group, piece]
    const T = 'throw'
    const rows: [string, Record<string, unknown>, string[]][] = [
      ['good', {}, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['no foc/gkid', { 'foc/gkid': undefined }, ['true', 'true', 'true', T, T, T, T]],
      ['bad foc/gkid', { 'foc/gkid': '0xzz' }, ['true', 'true', 'true', T, T, T, T]],
      ['bad salt', { 'foc/salt': 'zz' }, ['true', 'true', T, T, T, T, T]],
      ['no salt', { 'foc/salt': undefined }, ['true', 'true', T, T, T, T, T]],
      ['bad group', { 'foc/group': ' x' }, ['true', T, 'true', T, T, T, T]],
      ['group not a string', { 'foc/group': 1 }, ['true', T, 'true', T, T, T, T]],
      ['no owner', { 'foc/own': undefined }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['empty owner', { 'foc/own': '' }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['null owner', { 'foc/own': null }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['owner not an address', { 'foc/own': 'nope' }, ['true', 'true', 'true', T, T, T, T]],
      ['owner a number', { 'foc/own': 1 }, ['true', 'true', 'true', T, T, T, T]],
      ['foc/v 1', { 'foc/v': 1 }, ['true', 'true', 'true', T, T, T, T]],
      ['foc/v 1 as a string', { 'foc/v': '1' }, ['true', 'true', 'true', T, T, T, T]],
      ['foc/v absent', { 'foc/v': undefined }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['foc/v 2', { 'foc/v': 2 }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['foc/v 2 as a string', { 'foc/v': '2' }, ['true', 'true', 'true', 'served', 'served', 'found', 'found']],
      ['foc/v 3', { 'foc/v': 3 }, ['true', 'true', 'true', T, T, T, T]],
      ['foc/v 3 as a string', { 'foc/v': '3' }, ['true', 'true', 'true', T, T, T, T]],
      ['foc/v null', { 'foc/v': null }, ['true', 'true', 'true', T, T, T, T]],
    ]
    for (const [name, change, want] of rows) {
      const piece = { ...base, ...change } as PieceLabels
      const present1 = (bytes: Uint8Array) => async () =>
        (await verifyPresentation(bytes, { pieceCid: PIECE, piece, chainId, now })) && 'served'
      const pick = (node: string) => async () =>
        pickGrant(grant(node), { piece }, { chainId, now, owner: owner.address }) ? 'found' : 'undefined'
      const got = [
        await outcome(() => reaches('groupKey', piece)),
        await outcome(() => reaches('group:team', piece)),
        await outcome(() => reaches(`piece:${salt}`, piece)),
        await outcome(present1(wholeBytes)),
        await outcome(present1(teamBytes)),
        await outcome(pick('group:team')),
        await outcome(pick(`piece:${salt}`)),
      ]
      assert.deepStrictEqual(got, want, name)
    }
  })

  it('refuses malformed group labels', async () => {
    const salt = newSalt()
    const base = { 'foc/v': 2, 'foc/own': owner.address, 'foc/gkid': keyId, 'foc/salt': salt }
    assert.throws(() => readPieceMetadata({ ...base, 'foc/group': ' x' }), /A group name/)
    assert.throws(() => readPieceMetadata({ ...base, 'foc/group': 1 }), /A group path must be a string/)

    // verifyPresentation and openDelivery refuse a present out-of-policy foc/group for every claim kind
    const { groupKey } = await keys()
    const pieceMeta = labels('team/notes', salt)
    const pieceNode = `piece:${salt}` as const
    const make = async (node: 'groupKey' | 'group:team' | typeof pieceNode, piece?: PieceLabels) => {
      const { chain, nodeKey } = await rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node,
        bearer: a.address,
        maxDepth: 0,
        expires,
        ...(piece ? { piece } : {}),
        now,
      })
      const grant = await wrapTo(publicKeyOf(aKey), nodeKey, grantDescriptor(ref, node))
      const delivery = encodeDelivery(chain, grant)
      const presentation = encodePresentation(
        chain,
        await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now })
      )
      return { delivery, presentation }
    }
    const whole = await make('groupKey')
    const group = await make('group:team')
    const single = await make(pieceNode, pieceMeta)

    for (const [kind, item] of [
      ['groupKey', whole],
      ['group:', group],
      ['piece:', single],
    ] as const) {
      for (const badGroup of ['Finance', 'team/caf\u00e9', ' x']) {
        const bad = { ...pieceMeta, 'foc/group': badGroup } as PieceLabels
        await assert.rejects(
          verifyPresentation(item.presentation, { pieceCid: PIECE, piece: bad, chainId, now }),
          (err: unknown) => err instanceof KeysmithError && err.code === 'bad-group',
          `verifyPresentation (${kind}) with ${badGroup}`
        )
        await assert.rejects(
          openDelivery(aKey, item.delivery, { now, piece: bad }),
          (err: unknown) => err instanceof KeysmithError && err.code === 'bad-group',
          `openDelivery (${kind}) with ${badGroup}`
        )
      }
    }

    // Absent foc/group is still valid for groupKey and piece: claims
    const noGroup = labels(undefined, salt)
    assert.equal(
      (await verifyPresentation(whole.presentation, { pieceCid: PIECE, piece: noGroup, chainId, now })).node,
      'groupKey'
    )
    assert.equal((await openDelivery(aKey, whole.delivery, { now, piece: noGroup })).claim.node, 'groupKey')
    assert.equal(
      (await verifyPresentation(single.presentation, { pieceCid: PIECE, piece: noGroup, chainId, now })).node,
      pieceNode
    )
    assert.equal((await openDelivery(aKey, single.delivery, { now, piece: noGroup })).claim.node, pieceNode)

    // Ungated presentations stay unchanged: other labels are not read when foc/own is absent or falsy
    for (const falsy of [undefined, '']) {
      const ungated = { ...pieceMeta, 'foc/own': falsy, 'foc/group': 'Finance' } as PieceLabels
      assert.equal(
        (await verifyPresentation(whole.presentation, { pieceCid: PIECE, piece: ungated, chainId, now })).node,
        'groupKey'
      )
      assert.equal(
        (await verifyPresentation(single.presentation, { pieceCid: PIECE, piece: ungated, chainId, now })).node,
        pieceNode
      )
    }
  })

  it('picks only the expected owner: a grant rooted by another wallet under the same group key id is never picked', () => {
    const salt = newSalt()
    const held = (node: string, who: Address) => ({
      claim: { owner: who, groupKeyId: keyId, chainId, expires, node, bearer: a.address } as VerifiedClaim,
    })
    const mine = held('group:team', owner.address)
    // The attacker's grant is public-id compatible and narrower, so it wins unless the owner is pinned
    const theirs = held(`piece:${salt}`, stranger.address)
    const pick = (target: Parameters<typeof pickGrant>[1], options: { owner?: Address } = {}) =>
      pickGrant([theirs, mine], target, { chainId, now, ...options })
    const ungated = { ...labels('team', salt), 'foc/own': '' }

    assert.equal(pick({ piece: ungated }, { owner: owner.address }), mine)
    assert.equal(pick({ piece: ungated }, { owner: owner.address.toLowerCase() as Address }), mine)
    assert.equal(pick({ piece: ungated }, { owner: stranger.address }), theirs, 'the caller decides who it trusts')
    assert.throws(() => pick({ piece: ungated }), /needs the expected owner for a piece without foc\/own/)
    assert.throws(() => pick({ piece: without(ungated, 'foc/own') }), /needs the expected owner/)
    assert.throws(() => pick({ piece: ungated }, { owner: '' as Address }), /options\.owner must be an address/)
    assert.throws(() => pick({ piece: ungated }, { owner: '0xnope' as Address }), /options\.owner must be an address/)

    // A gated piece names its owner, so no option is needed, and a contradicting one is refused
    assert.equal(pick({ piece: labels('team', salt) }), mine)
    assert.equal(pick({ piece: labels('team', salt) }, { owner: owner.address }), mine)
    assert.throws(() => pick({ piece: labels('team', salt) }, { owner: stranger.address }), /does not match the owner/)

    // A group target must name a real owner: '' or nothing would match any owner's grants
    for (const bad of ['', undefined, null, '0xnope']) {
      assert.throws(() => pick({ ...ref, owner: bad as never, group: 'team' }), /pickGrant needs the group key owner/)
    }
    assert.equal(pick({ ...ref, group: 'team' }), mine)
    assert.throws(() => pick({ ...ref, group: 'team' }, { owner: stranger.address }), /does not match the owner/)
  })

  it('reads a piece salt as exactly 16 bytes of hex, wherever claims read one', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const good = labels('team/x')
    const check = (piece: unknown) =>
      verifyPresentation(bytes, { pieceCid: PIECE, piece: piece as PieceLabels, chainId, now })
    assert.equal((await check(good)).node, 'group:team')
    for (const salt of ['0xab', `0x${'ab'.repeat(17)}`, 5, undefined]) {
      const piece = { ...good, 'foc/salt': salt } as PieceLabels
      await assert.rejects(check(piece), /piece salt/, `verifyPresentation ${salt}`)
      assert.throws(() => reaches(`piece:${newSalt()}`, piece), /piece salt/, `reaches ${salt}`)
      assert.throws(() => pickGrant([], { piece }, { chainId, now }), /piece salt/, `pickGrant ${salt}`)
      const { groupKey } = await keys()
      await assert.rejects(
        rootClaim(owner, {
          ...ref,
          chainId,
          groupKey,
          node: `piece:${newSalt()}`,
          bearer: a.address,
          maxDepth: 0,
          expires,
          piece,
        }),
        /piece salt/,
        `rootClaim ${salt}`
      )
    }
    // An ungated piece is not checked: nothing is gated, so nothing is read
    assert.equal((await check({ ...good, 'foc/own': '', 'foc/salt': '0xab' })).node, 'group:team')
  })

  it('reads labels as own properties only: an inherited label is not a label', async () => {
    const { chain } = await root('group:team', 0)
    const bytes = encodePresentation(chain, await signRequest(a, chain, { pieceCid: PIECE, expires: now + 100, now }))
    const check = (piece: unknown) =>
      verifyPresentation(bytes, { pieceCid: PIECE, piece: piece as PieceLabels, chainId, now })
    const noGroup = labels()
    const inheriting = (inherited: Record<string, unknown>, own: Record<string, unknown>) =>
      Object.assign(Object.create(inherited), own) as PieceLabels

    // An inherited group is ignored: the piece has no group, so a group grant does not reach it
    const viaProto = inheriting({ 'foc/group': 'team/x' }, noGroup)
    assert.equal(reaches('group:team', viaProto), false)
    await assert.rejects(
      check(viaProto),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'not-covered' && /does not reach this piece/.test(err.message)
    )
    // An inherited foc/gkid is no foc/gkid: refused
    const { 'foc/gkid': _gkid, ...rest } = labels('team/x')
    await assert.rejects(check(inheriting({ 'foc/gkid': keyId }, rest)), /group key id/)
    // An inherited foc/own does not gate, or ungate
    assert.equal(
      (await check(inheriting({ 'foc/own': stranger.address }, without(noGroup, 'foc/own')))).node,
      'group:team'
    )

    // The same through a polluted Object.prototype, cleaned up even if an assertion fails
    const polluted = Object.prototype as Record<string, unknown>
    try {
      polluted['foc/group'] = 'team/x'
      polluted['foc/own'] = stranger.address
      assert.equal(reaches('group:team', noGroup), false)
      await assert.rejects(
        check(noGroup),
        (err: unknown) =>
          err instanceof KeysmithError && err.code === 'not-covered' && /does not reach this piece/.test(err.message)
      )
      assert.equal((await check({ ...without(noGroup, 'foc/own') })).node, 'group:team')
    } finally {
      delete polluted['foc/group']
      delete polluted['foc/own']
    }

    // A null-prototype object, as FEE returns, still works
    const bare = Object.assign(Object.create(null), labels('team/x')) as PieceLabels
    assert.equal(reaches('group:team', bare), true)
    assert.equal((await check(bare)).node, 'group:team')
  })

  describe('KeysmithError codes, linkIndex, non-echoing messages, and signer error propagation', () => {
    it('distinguishes piece-mismatch from widens and needs-piece-labels with linkIndex on group-to-piece chains', async () => {
      const { chain: rootChain, key: teamKey } = await root('group:private-team', 1)
      const teamPiece = labels('private-team/notes', newSalt())
      const otherPiece = labels('private-team/notes', newSalt())
      const outsidePiece = labels('other-team/notes', newSalt())

      const { chain: pieceChain, nodeKey: pieceKey } = await delegateClaim(a, rootChain, {
        node: `piece:${teamPiece['foc/salt']}`,
        parentKey: teamKey,
        bearer: b.address,
        maxDepth: 0,
        piece: teamPiece,
      })
      const grant = await wrapTo(publicKeyOf(bKey), pieceKey, grantDescriptor(ref, `piece:${teamPiece['foc/salt']}`))
      const delivery = encodeDelivery(pieceChain, grant)

      // 1. Missing piece labels -> needs-piece-labels with linkIndex: 1
      await assert.rejects(
        verifyChain(pieceChain, { now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'needs-piece-labels' && err.linkIndex === 1
      )
      await assert.rejects(
        openDelivery(bKey, delivery, { now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'needs-piece-labels' && err.linkIndex === 1
      )

      // 2. Wrong piece labels (different salt) -> piece-mismatch (NOT widens), with linkIndex: 1, no salt echoed
      await assert.rejects(
        verifyChain(pieceChain, { now, piece: otherPiece }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'piece-mismatch' &&
          err.linkIndex === 1 &&
          err.value === otherPiece['foc/salt'] &&
          !err.message.includes(otherPiece['foc/salt']) &&
          !err.message.includes(teamPiece['foc/salt'])
      )
      await assert.rejects(
        openDelivery(bKey, delivery, { now, piece: otherPiece }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'piece-mismatch' &&
          err.linkIndex === 1 &&
          err.value === otherPiece['foc/salt']
      )

      // 3. Matching salt, but piece's group is outside parent group -> widens (NOT piece-mismatch), with linkIndex: 1
      const outsideMatchingSalt = { ...outsidePiece, 'foc/salt': teamPiece['foc/salt'] }
      await assert.rejects(
        verifyChain(pieceChain, { now, piece: outsideMatchingSalt }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'widens' &&
          err.linkIndex === 1 &&
          !err.message.includes('private-team') &&
          !err.message.includes('other-team')
      )

      // 4. Correct piece labels -> opens cleanly
      const opened = await openDelivery(bKey, delivery, { now, piece: teamPiece })
      assert.deepEqual(opened.key, pieceKey)
    })

    it('reports wrong-bearer, commitment-mismatch, expired, wrong-signer, piece-mismatch, and not-covered accurately', async () => {
      const { chain, groupKey, key: teamKey } = await root('group:team', 1)
      const grant = await wrapTo(publicKeyOf(aKey), teamKey, grantDescriptor(ref, 'group:team'))
      const delivery = encodeDelivery(chain, grant)

      await assert.rejects(
        openDelivery(bKey, delivery, { now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'wrong-bearer'
      )
      const swappedGrant = await wrapTo(
        publicKeyOf(aKey),
        keyForGroup(groupKey, 'other'),
        grantDescriptor(ref, 'group:team')
      )
      await assert.rejects(
        openDelivery(aKey, encodeDelivery(chain, swappedGrant), { now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'commitment-mismatch'
      )

      // Expired delivery opens with expired: true, while signRequest / delegateClaim / verifyChain throw 'expired'
      const later = expires + 3600
      const openedExpired = await openDelivery(aKey, delivery, { now: later })
      assert.equal(openedExpired.expired, true)
      await assert.rejects(
        signRequest(a, chain, { pieceCid: PIECE, expires: later + 120, now: later }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'expired'
      )
      await assert.rejects(
        delegateClaim(a, chain, {
          node: 'group:team/x',
          parentKey: teamKey,
          bearer: b.address,
          maxDepth: 0,
          now: later,
        }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'expired'
      )

      // Request window: past -> expired, too far in future -> malformed
      await assert.rejects(
        signRequest(a, chain, { pieceCid: PIECE, expires: now - 61, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'expired' && err.value === now - 61
      )
      await assert.rejects(
        signRequest(a, chain, { pieceCid: PIECE, expires: now + MAX_REQUEST_LIFETIME + 61, now }),
        (err: unknown) =>
          err instanceof KeysmithError && err.code === 'malformed' && err.value === now + MAX_REQUEST_LIFETIME + 61
      )

      // verifyPresentation codes: wrong network -> not-covered, wrong pieceCid -> piece-mismatch, wrong signer -> wrong-signer
      const req = await signRequest(a, chain, { pieceCid: PIECE, expires: now + 120, now })
      const pres = encodePresentation(chain, req)
      await assert.rejects(
        verifyPresentation(pres, { pieceCid: PIECE, piece: labels('team/x'), chainId: 314n, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
      )
      const otherCid = PIECE.slice()
      otherCid[otherCid.length - 1] ^= 1
      await assert.rejects(
        verifyPresentation(pres, { pieceCid: otherCid, piece: labels('team/x'), chainId, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'piece-mismatch'
      )
      const wrongSignerPres = encodePresentation(
        chain,
        await signRequest(b, chain, { pieceCid: PIECE, expires: now + 120, now })
      )
      await assert.rejects(
        verifyPresentation(wrongSignerPres, { pieceCid: PIECE, piece: labels('team/x'), chainId, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'wrong-signer'
      )
    })

    it('omits refused maxDepth and unixSeconds values from message while storing them on value', async () => {
      const { groupKey } = await keys()
      await assert.rejects(
        rootClaim(owner, {
          ...ref,
          chainId,
          groupKey,
          node: 'groupKey',
          bearer: a.address,
          maxDepth: 999,
          expires,
          now,
        }),
        (err: unknown) =>
          err instanceof KeysmithError && err.code === 'malformed' && err.value === 999 && !err.message.includes('999')
      )
      await assert.rejects(
        rootClaim(owner, {
          ...ref,
          chainId,
          groupKey,
          node: 'groupKey',
          bearer: a.address,
          maxDepth: 0,
          expires: -42,
          now,
        }),
        (err: unknown) =>
          err instanceof KeysmithError && err.code === 'malformed' && err.value === -42 && !err.message.includes('-42')
      )
    })

    it('propagates caller-provided signer errors unchanged (never wrapped in KeysmithError)', async () => {
      const { groupKey } = await keys()
      const { chain, key: teamKey } = await root('group:team', 1)
      const walletError = new Error('Wallet rejected by user')
      const rejecting = {
        signTypedData: async () => {
          throw walletError
        },
      }
      await assert.rejects(
        rootClaim(rejecting, {
          ...ref,
          chainId,
          groupKey,
          node: 'groupKey',
          bearer: a.address,
          maxDepth: 0,
          expires,
          now,
        }),
        (err: unknown) => err === walletError
      )
      await assert.rejects(
        delegateClaim(rejecting, chain, {
          node: 'group:team/x',
          parentKey: teamKey,
          bearer: b.address,
          maxDepth: 0,
          now,
        }),
        (err: unknown) => err === walletError
      )
      await assert.rejects(
        signRequest(rejecting, chain, { pieceCid: PIECE, expires: now + 120, now }),
        (err: unknown) => err === walletError
      )
      await assert.rejects(
        authorizationHeader(rejecting, chain, { pieceCid: PIECE, now }),
        (err: unknown) => err === walletError
      )
    })

    it('uses invalid-signature for bad signatures returned by a signer or embedded in CBOR', async () => {
      const { groupKey } = await keys()
      const { chain, key } = await root('group:team', 0)
      const badSigSigner = {
        signTypedData: async () => '0xdeadbeef' as Hex,
      }
      await assert.rejects(
        rootClaim(badSigSigner, {
          ...ref,
          chainId,
          groupKey,
          node: 'groupKey',
          bearer: a.address,
          maxDepth: 0,
          expires,
          now,
        }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'invalid-signature'
      )
      await assert.rejects(
        signRequest(badSigSigner, chain, { pieceCid: PIECE, expires: now + 120, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'invalid-signature'
      )

      // Wrong-length signatures embedded in CBOR classify as invalid-signature for both delivery and presentation.
      const shortSig = new Uint8Array(64)
      const grant = await wrapTo(publicKeyOf(aKey), key, grantDescriptor(ref, 'group:team'))
      const [dVer, dLinks, dGrant] = decode(encodeDelivery(chain, grant), { useMaps: true }) as [
        number,
        Map<number, unknown>[],
        Uint8Array,
      ]
      const badDeliveryLink = new Map(dLinks[0])
      badDeliveryLink.set(8, shortSig)
      assert.throws(
        () => decodeDelivery(encode([dVer, [badDeliveryLink], dGrant])),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'invalid-signature' &&
          err.linkIndex === 0 &&
          /signature must be 65 bytes/.test(err.message)
      )

      const req = await signRequest(a, chain, { pieceCid: PIECE, expires: now + 120, now })
      const [pVer, pLinks, pReq] = decode(encodePresentation(chain, req), { useMaps: true }) as [
        number,
        Map<number, unknown>[],
        Map<number, unknown>,
      ]
      const badPresLink = new Map(pLinks[0])
      badPresLink.set(8, shortSig)
      assert.throws(
        () => decodePresentation(encode([pVer, [badPresLink], pReq])),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'invalid-signature' &&
          err.linkIndex === 0 &&
          /signature must be 65 bytes/.test(err.message)
      )

      const badPresReq = new Map(pReq)
      badPresReq.set(2, shortSig)
      assert.throws(
        () => decodePresentation(encode([pVer, pLinks, badPresReq])),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'invalid-signature' &&
          err.linkIndex === undefined &&
          /signature must be 65 bytes/.test(err.message)
      )
    })

    it('preserves cause when wrapping CBOR decode errors', () => {
      assert.throws(
        () => decodeDelivery(new Uint8Array([0xff])),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.cause instanceof Error
      )
      assert.throws(
        () => decodePresentation(new Uint8Array([0xff])),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.cause instanceof Error
      )
    })
  })

  it('round-trips a delivery and a presentation at Number.MAX_SAFE_INTEGER chainId', async () => {
    const maxChainId = BigInt(Number.MAX_SAFE_INTEGER)
    const { groupKey } = await keys()
    const { chain, nodeKey } = await rootClaim(owner, {
      ...ref,
      chainId: maxChainId,
      groupKey,
      node: 'group:team',
      bearer: a.address,
      maxDepth: 0,
      expires,
      now,
    })
    const grant = await wrapTo(publicKeyOf(aKey), nodeKey, grantDescriptor(ref, 'group:team'))
    const delivery = encodeDelivery(chain, grant)
    assert.equal(decodeDelivery(delivery).chain.chainId, maxChainId)
    const opened = await openDelivery(aKey, delivery, { now })
    assert.equal(opened.claim.chainId, maxChainId)

    const request = await signRequest(a, chain, { pieceCid: PIECE, expires: now + 120, now })
    const presentation = encodePresentation(chain, request)
    assert.equal(decodePresentation(presentation).chain.chainId, maxChainId)
    const verified = await verifyPresentation(presentation, {
      pieceCid: PIECE,
      piece: labels('team/x'),
      chainId: maxChainId,
      now,
    })
    assert.equal(verified.chainId, maxChainId)
  })

  it('rejects out-of-range chainId values before deriving or signing, and in encoders', async () => {
    const maxChainId = BigInt(Number.MAX_SAFE_INTEGER)
    const { groupKey } = await keys()
    let signed = 0
    const spy = {
      signTypedData: async (args: Parameters<typeof owner.signTypedData>[0]) => {
        signed++
        return owner.signTypedData(args)
      },
    }
    const base = {
      ...ref,
      groupKey,
      node: 'groupKey',
      bearer: a.address,
      maxDepth: 0,
      expires,
      now,
    }
    const isBadChainId = (bad: bigint) => (err: unknown) =>
      err instanceof KeysmithError &&
      err.code === 'malformed' &&
      err.value === bad &&
      /chainId must be 0 to 9007199254740991/.test(err.message) &&
      !err.message.includes(String(bad))
    for (const bad of [-1n, maxChainId + 1n, maxChainId + 2n]) {
      await assert.rejects(rootClaim(spy, { ...base, chainId: bad }), isBadChainId(bad))
      // Checked before deriving the node key (missing piece labels would otherwise fail first)
      await assert.rejects(rootClaim(spy, { ...base, node: `piece:${newSalt()}`, chainId: bad }), isBadChainId(bad))
    }
    assert.equal(signed, 0)

    const { chain, key } = await root('group:team', 0)
    const grant = await wrapTo(publicKeyOf(aKey), key, grantDescriptor(ref, 'group:team'))
    const request = await signRequest(a, chain, { pieceCid: PIECE, expires: now + 120, now })
    for (const bad of [-1n, maxChainId + 1n, maxChainId + 2n]) {
      const modified = { ...chain, chainId: bad }
      assert.throws(() => encodeDelivery(modified, grant), isBadChainId(bad))
      assert.throws(() => encodePresentation(modified, request), isBadChainId(bad))
    }
  })

  describe('key buffer cleanup on failure', () => {
    type ZeroedRecord = { buffer: Uint8Array; before: Uint8Array }

    async function recordZeroed<T>(
      fn: () => Promise<T>
    ): Promise<{ value?: T; error?: unknown; zeroed: ZeroedRecord[] }> {
      const originalFill = Uint8Array.prototype.fill
      const zeroed: ZeroedRecord[] = []
      Uint8Array.prototype.fill = function (this: Uint8Array, value: number, start?: number, end?: number) {
        if (value === 0 && start === undefined && end === undefined) {
          zeroed.push({ buffer: this, before: this.slice() })
        }
        return originalFill.call(this, value, start, end)
      }
      try {
        return { value: await fn(), zeroed }
      } catch (error) {
        return { error, zeroed }
      } finally {
        Uint8Array.prototype.fill = originalFill
      }
    }

    const findZeroed = (zeroed: ZeroedRecord[], expected: Uint8Array) =>
      zeroed.find(
        (entry) => entry.before.length === expected.length && bytesToHex(entry.before) === bytesToHex(expected)
      )

    const rejectingSigner = (message: string) => ({
      signTypedData: async (): Promise<Hex> => {
        throw new Error(message)
      },
    })

    it('zeroes derived nodeKey in rootClaim on signing rejection, wrong signer, and depth/expiry failure', async () => {
      const { groupKey } = await keys()
      const originalGroupKey = groupKey.slice()
      const expectedTeamKey = keyForGroup(groupKey, 'team')
      const base = { ...ref, chainId, groupKey, node: 'group:team', bearer: a.address, maxDepth: 1, expires, now }

      // Rejected signing
      const rejected = await recordZeroed(() => rootClaim(rejectingSigner('user rejected'), base))
      assert.match(String(rejected.error), /user rejected/)
      const rejectedBuf = findZeroed(rejected.zeroed, expectedTeamKey)
      assert.ok(rejectedBuf, 'derived nodeKey must be zeroed on rejected signing')
      assert.deepStrictEqual(rejectedBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey, 'caller groupKey must stay untouched')

      // Wrong root signer
      const wrongSigner = await recordZeroed(() => rootClaim(stranger, base))
      assert.match(String(wrongSigner.error), /must be signed by/)
      const wrongSignerBuf = findZeroed(wrongSigner.zeroed, expectedTeamKey)
      assert.ok(wrongSignerBuf, 'derived nodeKey must be zeroed on wrong root signer')
      assert.deepStrictEqual(wrongSignerBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey)

      // Invalid maxDepth after derivation
      const badDepth = await recordZeroed(() => rootClaim(owner, { ...base, maxDepth: -1 }))
      assert.match(String(badDepth.error), /maxDepth must be 0 to 255/)
      const badDepthBuf = findZeroed(badDepth.zeroed, expectedTeamKey)
      assert.ok(badDepthBuf, 'derived nodeKey must be zeroed on depth failure')
      assert.deepStrictEqual(badDepthBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey)

      // Invalid / expired expiry after derivation
      const badExpires = await recordZeroed(() => rootClaim(owner, { ...base, expires: -1 }))
      assert.match(String(badExpires.error), /expires must be unix seconds/)
      const badExpiresBuf = findZeroed(badExpires.zeroed, expectedTeamKey)
      assert.ok(badExpiresBuf, 'derived nodeKey must be zeroed on invalid expiry')
      assert.deepStrictEqual(badExpiresBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey)

      const expired = await recordZeroed(() => rootClaim(owner, { ...base, now: expires + 1 }))
      assert.match(String(expired.error), /expired/)
      const expiredBuf = findZeroed(expired.zeroed, expectedTeamKey)
      assert.ok(expiredBuf, 'derived nodeKey must be zeroed on expired root')
      assert.deepStrictEqual(expiredBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey)

      // Root for groupKey itself: verify the owned copy is zeroed while caller groupKey stays intact
      const groupKeyFail = await recordZeroed(() =>
        rootClaim(rejectingSigner('wallet closed'), { ...base, groupKey, node: 'groupKey' })
      )
      assert.match(String(groupKeyFail.error), /wallet closed/)
      const zeroedCopy = findZeroed(groupKeyFail.zeroed, originalGroupKey)
      assert.ok(zeroedCopy, 'rootClaim should derive and zero an owned copy of groupKey')
      assert.notEqual(zeroedCopy.buffer, groupKey, 'zeroed copy must not alias caller groupKey')
      assert.deepStrictEqual(zeroedCopy.buffer, new Uint8Array(32), 'copied nodeKey must be zeroed on failure')
      assert.equal(bytesToHex(groupKey), bytesToHex(originalGroupKey), 'caller groupKey must remain intact')

      // Caller keys whose .slice() shares memory (like Node.js Buffer) must not be wiped on failure
      const makeSharedSliceKey = (src: Uint8Array): Uint8Array => {
        const BufferCtor = (globalThis as { Buffer?: { from: (b: Uint8Array) => Uint8Array } }).Buffer
        if (typeof BufferCtor?.from === 'function') return BufferCtor.from(src)
        class SharedSliceBytes extends Uint8Array {
          override slice(start?: number, end?: number): Uint8Array<ArrayBuffer> {
            return this.subarray(start, end)
          }
        }
        return new SharedSliceBytes(src)
      }
      const sharedRootKey = makeSharedSliceKey(originalGroupKey)
      await assert.rejects(
        rootClaim(rejectingSigner('wallet closed'), { ...base, groupKey: sharedRootKey, node: 'groupKey' }),
        /wallet closed/
      )
      assert.equal(bytesToHex(sharedRootKey), bytesToHex(originalGroupKey), 'shared-slice groupKey must stay intact')

      const { chain: teamChain, key: teamKey } = await root('group:team', 1)
      const sharedTeamKey = makeSharedSliceKey(teamKey)
      await assert.rejects(
        delegateClaim(rejectingSigner('rejected'), teamChain, {
          parentKey: sharedTeamKey,
          node: 'group:team',
          bearer: b.address,
          maxDepth: 0,
        }),
        /rejected/
      )
      assert.equal(bytesToHex(sharedTeamKey), bytesToHex(teamKey), 'shared-slice same-node parentKey must stay intact')

      const sharedPiece = labels('team/notes', newSalt())
      const sharedPieceNode = `piece:${sharedPiece['foc/salt']}` as const
      const { chain: pieceRootChain, nodeKey: pieceRootKey } = await rootClaim(owner, {
        ...base,
        node: sharedPieceNode,
        piece: sharedPiece,
        maxDepth: 1,
      })
      const sharedPieceKey = makeSharedSliceKey(pieceRootKey)
      await assert.rejects(
        delegateClaim(rejectingSigner('rejected'), pieceRootChain, {
          parentKey: sharedPieceKey,
          node: sharedPieceNode,
          bearer: b.address,
          maxDepth: 0,
          piece: sharedPiece,
        }),
        /rejected/
      )
      assert.equal(
        bytesToHex(sharedPieceKey),
        bytesToHex(pieceRootKey),
        'shared-slice piece-to-same-piece parentKey must stay intact'
      )

      // Piece root failure
      const piece = labels('team', newSalt())
      const expectedPieceKey = keyForEnvelope(groupKey, { 'foc/v': 2, ...piece })
      const pieceFailure = await recordZeroed(() =>
        rootClaim(rejectingSigner('denied'), { ...base, node: `piece:${piece['foc/salt']}`, piece })
      )
      assert.match(String(pieceFailure.error), /denied/)
      const pieceBuf = findZeroed(pieceFailure.zeroed, expectedPieceKey)
      assert.ok(pieceBuf, 'derived piece nodeKey must be zeroed on failure')
      assert.deepStrictEqual(pieceBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(groupKey, originalGroupKey)

      // Success path leaves both returned nodeKey and caller groupKey intact
      const ok = await recordZeroed(() => rootClaim(owner, base))
      assert.equal(ok.error, undefined)
      assert.ok(ok.value)
      assert.deepStrictEqual(ok.value.nodeKey, expectedTeamKey)
      assert.equal(findZeroed(ok.zeroed, expectedTeamKey), undefined, 'returned nodeKey must not be zeroed')
      assert.deepStrictEqual(groupKey, originalGroupKey)
    })

    it('zeroes derived nodeKey in delegateClaim on signing rejection while preserving parentKey', async () => {
      const { chain, groupKey, key: teamKey } = await root('group:team', 1)
      const originalTeamKey = teamKey.slice()
      const expectedAliceKey = keyForGroup(groupKey, 'team/alice')

      // Narrowed group delegation: signing rejected
      const rejected = await recordZeroed(() =>
        delegateClaim(rejectingSigner('delegate rejected'), chain, {
          parentKey: teamKey,
          node: 'group:team/alice',
          bearer: b.address,
          maxDepth: 0,
          now,
        })
      )
      assert.match(String(rejected.error), /delegate rejected/)
      const rejectedBuf = findZeroed(rejected.zeroed, expectedAliceKey)
      assert.ok(rejectedBuf, 'derived child nodeKey must be zeroed on rejected signing')
      assert.deepStrictEqual(rejectedBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(teamKey, originalTeamKey, 'caller parentKey must stay untouched')

      // Same-node delegation: verify owned copy is zeroed while caller parentKey stays intact
      const sameNodeRejected = await recordZeroed(() =>
        delegateClaim(rejectingSigner('same-node rejected'), chain, {
          parentKey: teamKey,
          node: 'group:team',
          bearer: b.address,
          maxDepth: 0,
          now,
        })
      )
      assert.match(String(sameNodeRejected.error), /same-node rejected/)
      const zeroedCopy = findZeroed(sameNodeRejected.zeroed, originalTeamKey)
      assert.ok(zeroedCopy, 'same-node delegateClaim should derive and zero an owned copy of parentKey')
      assert.notEqual(zeroedCopy.buffer, teamKey, 'zeroed copy must not alias caller parentKey')
      assert.deepStrictEqual(zeroedCopy.buffer, new Uint8Array(32), 'copied nodeKey must be zeroed on failure')
      assert.equal(bytesToHex(teamKey), bytesToHex(originalTeamKey), 'caller parentKey must remain intact')

      // Piece delegation: signing rejected
      const piece = labels('team/notes', newSalt())
      const expectedPieceKey = keyForEnvelope(groupKey, { 'foc/v': 2, ...piece })
      const pieceRejected = await recordZeroed(() =>
        delegateClaim(rejectingSigner('piece rejected'), chain, {
          parentKey: teamKey,
          node: `piece:${piece['foc/salt']}`,
          bearer: b.address,
          maxDepth: 0,
          piece,
          now,
        })
      )
      assert.match(String(pieceRejected.error), /piece rejected/)
      const pieceBuf = findZeroed(pieceRejected.zeroed, expectedPieceKey)
      assert.ok(pieceBuf, 'derived piece nodeKey must be zeroed on failure')
      assert.deepStrictEqual(pieceBuf.buffer, new Uint8Array(32))
      assert.deepStrictEqual(teamKey, originalTeamKey)

      // Success path leaves both returned nodeKey and caller parentKey intact
      const ok = await recordZeroed(() =>
        delegateClaim(a, chain, {
          parentKey: teamKey,
          node: 'group:team/alice',
          bearer: b.address,
          maxDepth: 0,
          now,
        })
      )
      assert.equal(ok.error, undefined)
      assert.ok(ok.value)
      assert.deepStrictEqual(ok.value.nodeKey, expectedAliceKey)
      assert.equal(findZeroed(ok.zeroed, expectedAliceKey), undefined, 'returned nodeKey must not be zeroed')
      assert.deepStrictEqual(teamKey, originalTeamKey)
    })

    it('zeroes unwrapped key in openDelivery on commitment mismatch while keeping valid keys intact', async () => {
      const { chain, groupKey, key: aliceKey } = await root('group:team/alice', 0)
      const wrongKey = keyForGroup(groupKey, 'team/bob')
      const swappedGrant = await wrapTo(publicKeyOf(aKey), wrongKey, grantDescriptor(ref, 'group:team/alice'))
      const badDelivery = encodeDelivery(chain, swappedGrant)

      // Capture the actual ArrayBuffer returned by WebCrypto decrypt
      const subtleProto = Object.getPrototypeOf(crypto.subtle) as SubtleCrypto
      const originalDecrypt = subtleProto.decrypt
      let decryptedBuffer: ArrayBuffer | undefined
      let decryptedBeforeFailure: Uint8Array | undefined
      subtleProto.decrypt = async function (this: SubtleCrypto, ...args: Parameters<SubtleCrypto['decrypt']>) {
        const result = await originalDecrypt.apply(this, args)
        decryptedBuffer = result
        decryptedBeforeFailure = new Uint8Array(result).slice()
        return result
      }
      try {
        const failed = await recordZeroed(() => openDelivery(aKey, badDelivery, { now }))
        assert.match(String(failed.error), /does not match the commitment/)
        assert.ok(decryptedBuffer, 'WebCrypto decrypt should have produced a buffer')
        assert.deepStrictEqual(decryptedBeforeFailure, wrongKey, 'unwrapped buffer originally held the wrong key')
        assert.deepStrictEqual(
          new Uint8Array(decryptedBuffer),
          new Uint8Array(32),
          'the actual unwrapped key buffer must be zeroed on commitment mismatch'
        )
        const zeroedEntry = findZeroed(failed.zeroed, wrongKey)
        assert.ok(zeroedEntry)
        assert.equal(zeroedEntry.buffer.buffer, decryptedBuffer)
      } finally {
        subtleProto.decrypt = originalDecrypt
      }

      // Success path leaves returned key intact
      const validGrant = await wrapTo(publicKeyOf(aKey), aliceKey, grantDescriptor(ref, 'group:team/alice'))
      const ok = await recordZeroed(() => openDelivery(aKey, encodeDelivery(chain, validGrant), { now }))
      assert.equal(ok.error, undefined)
      assert.ok(ok.value)
      assert.deepStrictEqual(ok.value.key, aliceKey)
      assert.equal(findZeroed(ok.zeroed, aliceKey), undefined, 'successfully returned key must not be zeroed')
    })
  })

  it('inspects a group-to-piece delivery before download, then opens it once labels arrive', async () => {
    const { chain, groupKey, key: team } = await root('group:team', 1)
    const salt = newSalt()
    const piece = labels('team/notes', salt)
    const pieceNode = `piece:${salt}` as const
    const delegated = await delegateClaim(a, chain, {
      node: pieceNode,
      parentKey: team,
      bearer: b.address,
      maxDepth: 0,
      piece,
      pieceCid: PIECE,
    })
    const grant = await wrapTo(publicKeyOf(bKey), delegated.nodeKey, grantDescriptor(ref, pieceNode))
    const delivery = encodeDelivery(delegated.chain, grant)

    // Before fetching the envelope, inspectDelivery verifies signatures, bearer, depth, and grant binding
    const inspected = await inspectDelivery(b.address, delivery, { now })
    assert.deepStrictEqual(inspected.chain, delegated.chain)
    assert.equal(inspected.owner, owner.address)
    assert.equal(inspected.expired, false)
    assert.deepStrictEqual(inspected.uncheckedLinks, [1])
    assert.equal('key' in inspected, false)
    assert.equal('claim' in inspected, false)
    assert.equal('grant' in inspected, false)

    // Accepts a lowercased bearer address and reports expiry without throwing
    const lower = await inspectDelivery(b.address.toLowerCase() as Address, delivery, { now: expires })
    assert.equal(lower.owner, owner.address)
    assert.equal(lower.expired, true)
    assert.deepStrictEqual(lower.uncheckedLinks, [1])

    // openDelivery still refuses without labels or with mismatched group / salt
    await assert.rejects(
      openDelivery(bKey, delivery, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'needs-piece-labels' &&
        err.linkIndex === 1 &&
        /needs the piece's labels/.test(err.message)
    )
    await assert.rejects(
      openDelivery(bKey, delivery, { now, piece: labels('other', salt) }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 1 &&
        err.value === pieceNode &&
        /Link 1 widens link 0's node/.test(err.message) &&
        !err.message.includes(pieceNode)
    )
    const otherSalt = newSalt()
    await assert.rejects(
      openDelivery(bKey, delivery, { now, piece: labels('team/notes', otherSalt) }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'piece-mismatch' &&
        err.linkIndex === 1 &&
        err.value === otherSalt &&
        /do not match link 1's piece node/.test(err.message)
    )

    // With matching labels, openDelivery completes verification and unwraps the piece key
    const opened = await openDelivery(bKey, delivery, { now, piece })
    assert.deepEqual(opened.key, keyForEnvelope(groupKey, { 'foc/v': 2, ...piece }))
    assert.equal(opened.claim.owner, owner.address)
    assert.equal(opened.claim.node, pieceNode)
    assert.equal(opened.expired, false)
  })

  it('inspects plain non-deferred deliveries with an empty uncheckedLinks list', async () => {
    const { chain: groupKeyChain, groupKey } = await root('groupKey', 1)
    const gkDelivery = encodeDelivery(
      groupKeyChain,
      await wrapTo(publicKeyOf(aKey), groupKey, grantDescriptor(ref, 'groupKey'))
    )
    const gkInspected = await inspectDelivery(a.address, gkDelivery, { now })
    assert.equal(gkInspected.owner, owner.address)
    assert.equal(gkInspected.expired, false)
    assert.deepStrictEqual(gkInspected.uncheckedLinks, [])

    // group -> narrower group
    const { chain: teamChain, key: teamKey } = await root('group:team', 1)
    const sub = await delegateClaim(a, teamChain, {
      node: 'group:team/alice',
      parentKey: teamKey,
      bearer: b.address,
      maxDepth: 0,
    })
    const subDelivery = encodeDelivery(
      sub.chain,
      await wrapTo(publicKeyOf(bKey), sub.nodeKey, grantDescriptor(ref, 'group:team/alice'))
    )
    assert.deepStrictEqual((await inspectDelivery(b.address, subDelivery, { now })).uncheckedLinks, [])

    // groupKey -> piece (decidable without labels)
    const piece = labels('team/notes', newSalt())
    const pieceNode = `piece:${piece['foc/salt']}` as const
    const fromRoot = await delegateClaim(a, groupKeyChain, {
      node: pieceNode,
      parentKey: groupKey,
      bearer: b.address,
      maxDepth: 0,
      piece,
    })
    const fromRootDelivery = encodeDelivery(
      fromRoot.chain,
      await wrapTo(publicKeyOf(bKey), fromRoot.nodeKey, grantDescriptor(ref, pieceNode))
    )
    assert.deepStrictEqual((await inspectDelivery(b.address, fromRootDelivery, { now })).uncheckedLinks, [])

    // 1-link piece root (no narrowing step)
    const pieceRoot = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node: pieceNode,
      bearer: a.address,
      maxDepth: 0,
      expires,
      piece,
    })
    const pieceRootDelivery = encodeDelivery(
      pieceRoot.chain,
      await wrapTo(publicKeyOf(aKey), pieceRoot.nodeKey, grantDescriptor(ref, pieceNode))
    )
    assert.deepStrictEqual((await inspectDelivery(a.address, pieceRootDelivery, { now })).uncheckedLinks, [])
  })

  it('rejects bad signatures (including after a deferred link), wrong bearer, bad depth, widening, and mismatched grants', async () => {
    const cKey = generatePrivateKey()
    const c = privateKeyToAccount(cKey)
    const signRawLink = async (
      signer: typeof a,
      chain: ClaimChain,
      link: { node: string; bearer: Address; maxDepth: number; keyCommitment: Hex }
    ) => {
      // Ensure low-s signature using rootClaim/delegateClaim's EIP-712 payload
      const raw = await signer.signTypedData({
        domain: DOMAIN,
        types: READ_GRANT_TYPES,
        primaryType: 'ReadGrant',
        message: {
          v: 2,
          node: link.node,
          owner: chain.owner,
          groupKeyId: chain.groupKeyId,
          bearer: link.bearer,
          maxDepth: link.maxDepth,
          chainId: chain.chainId,
          keyCommitment: link.keyCommitment,
          groupKeyCommitment: chain.groupKeyCommitment,
          expires: BigInt(chain.expires),
        },
      })
      const bytes = hexToBytes(raw)
      const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
      let v = (bytes[64] as number) < 27 ? (bytes[64] as number) + 27 : (bytes[64] as number)
      let s = BigInt(bytesToHex(bytes.subarray(32, 64)))
      if (s > n >> 1n) {
        s = n - s
        v = v === 27 ? 28 : 27
      }
      const signature =
        `${bytesToHex(bytes.subarray(0, 32))}${s.toString(16).padStart(64, '0')}${v.toString(16)}` as Hex
      return { ...link, signature }
    }

    const { chain: team2, key: teamKey } = await root('group:team', 2)
    const salt = newSalt()
    const piece = labels('team/notes', salt)
    const pieceNode = `piece:${salt}` as const
    const hop1 = await delegateClaim(a, team2, {
      node: pieceNode,
      parentKey: teamKey,
      bearer: b.address,
      maxDepth: 1,
      piece,
    })
    const hop2 = await delegateClaim(b, hop1.chain, {
      node: pieceNode,
      parentKey: hop1.nodeKey,
      bearer: c.address,
      maxDepth: 0,
      piece,
    })
    const cGrant = await wrapTo(publicKeyOf(cKey), hop2.nodeKey, grantDescriptor(ref, pieceNode))
    const validThreeHop = encodeDelivery(hop2.chain, cGrant)

    // Valid 3-hop chain (group:team -> piece -> piece): only link 1 needs labels; link 2 (piece -> same piece) is decided
    const inspected = await inspectDelivery(c.address, validThreeHop, { now })
    assert.equal(inspected.owner, owner.address)
    assert.deepStrictEqual(inspected.uncheckedLinks, [1])
    assert.deepEqual((await openDelivery(cKey, validThreeHop, { now, piece })).key, hop2.nodeKey)

    // piece -> same piece chain needs no labels in delegateClaim, inspectDelivery, or openDelivery
    const { groupKey } = await keys()
    const pieceRoot = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node: pieceNode,
      bearer: a.address,
      maxDepth: 1,
      expires,
      piece,
    })
    const pieceReDelegated = await delegateClaim(a, pieceRoot.chain, {
      node: pieceNode,
      parentKey: pieceRoot.nodeKey,
      bearer: b.address,
      maxDepth: 0,
    })
    const pieceToPieceDelivery = encodeDelivery(
      pieceReDelegated.chain,
      await wrapTo(publicKeyOf(bKey), pieceReDelegated.nodeKey, grantDescriptor(ref, pieceNode))
    )
    assert.deepStrictEqual((await inspectDelivery(b.address, pieceToPieceDelivery, { now })).uncheckedLinks, [])
    assert.deepEqual((await openDelivery(bKey, pieceToPieceDelivery, { now })).key, pieceReDelegated.nodeKey)
    // Supplying mismatched piece labels to verifyChain on piece -> piece still fails with piece-mismatch
    await assert.rejects(
      verifyChain(pieceReDelegated.chain, { now, piece: labels('team/notes', newSalt()) }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'piece-mismatch' && err.linkIndex === 1
    )

    // Malformed / format-1 delivery bytes
    await assert.rejects(
      inspectDelivery(c.address, new Uint8Array([0xff]), { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.cause instanceof Error
    )
    await assert.rejects(
      inspectDelivery(c.address, encode([1, [], new Uint8Array()]), { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'format-1'
    )

    // Invalid bearer argument (including accidentally passing a private key — must not echo it or attach it on value)
    await assert.rejects(
      inspectDelivery('0xnope' as Address, validThreeHop, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        /bearer must be an address/.test(err.message) &&
        !err.message.includes('0xnope')
    )
    await assert.rejects(
      inspectDelivery(cKey, validThreeHop, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        /bearer must be an address/.test(err.message) &&
        !err.message.includes(cKey)
    )

    // Wrong bearer
    await assert.rejects(
      inspectDelivery(stranger.address, validThreeHop, { now }),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'wrong-bearer' && /another bearer/.test(err.message)
    )
    await assert.rejects(
      inspectDelivery(b.address, validThreeHop, { now }),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'wrong-bearer' && /another bearer/.test(err.message)
    )

    // Bad signature AFTER a deferred link (link 2 signed by stranger instead of b)
    const badSigLink2 = await signRawLink(stranger, hop1.chain, {
      node: pieceNode,
      bearer: c.address,
      maxDepth: 0,
      keyCommitment: keyCommitmentOf(hop2.nodeKey),
    })
    const badSigAfterDeferred = encodeDelivery({ ...hop1.chain, links: [...hop1.chain.links, badSigLink2] }, cGrant)
    await assert.rejects(
      inspectDelivery(c.address, badSigAfterDeferred, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'wrong-signer' &&
        err.linkIndex === 2 &&
        /Link 2 is not signed by link 1's bearer/.test(err.message)
    )

    // Invalid maxDepth AFTER a deferred link (link 2 has maxDepth 1 when link 1 has maxDepth 1)
    const deepLink2 = await signRawLink(b, hop1.chain, {
      node: pieceNode,
      bearer: c.address,
      maxDepth: 1,
      keyCommitment: keyCommitmentOf(hop2.nodeKey),
    })
    const deepAfterDeferred = encodeDelivery({ ...hop1.chain, links: [...hop1.chain.links, deepLink2] }, cGrant)
    await assert.rejects(
      inspectDelivery(c.address, deepAfterDeferred, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 2 &&
        /Link 2 exceeds link 1's maxDepth/.test(err.message)
    )

    // Invalid maxDepth ON a deferred link (root has maxDepth 0, link 1 narrows to piece)
    const { chain: team0 } = await root('group:team', 0)
    const deepDeferredLink = await signRawLink(a, team0, {
      node: pieceNode,
      bearer: b.address,
      maxDepth: 0,
      keyCommitment: keyCommitmentOf(hop1.nodeKey),
    })
    const deepDeferredDelivery = encodeDelivery(
      { ...team0, links: [...team0.links, deepDeferredLink] },
      await wrapTo(publicKeyOf(bKey), hop1.nodeKey, grantDescriptor(ref, pieceNode))
    )
    await assert.rejects(
      inspectDelivery(b.address, deepDeferredDelivery, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 1 &&
        /Link 1 exceeds link 0's maxDepth/.test(err.message)
    )

    // Invalid widening AFTER a deferred link: piece -> group, piece -> groupKey, piece:A -> piece:B
    for (const wider of ['group:team/notes', 'groupKey', `piece:${newSalt()}`] as const) {
      const widerLink2 = await signRawLink(b, hop1.chain, {
        node: wider,
        bearer: c.address,
        maxDepth: 0,
        keyCommitment: keyCommitmentOf(hop2.nodeKey),
      })
      const widerGrant = await wrapTo(publicKeyOf(cKey), hop2.nodeKey, grantDescriptor(ref, wider))
      const widerDelivery = encodeDelivery({ ...hop1.chain, links: [...hop1.chain.links, widerLink2] }, widerGrant)
      await assert.rejects(
        inspectDelivery(c.address, widerDelivery, { now }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'widens' &&
          err.linkIndex === 2 &&
          err.value === wider &&
          /Link 2 widens link 1's node/.test(err.message) &&
          !err.message.includes(wider)
      )
    }

    // Invalid widening without piece links (group:team -> group:other)
    const widenedGroupLink = await signRawLink(a, team2, {
      node: 'group:other',
      bearer: b.address,
      maxDepth: 0,
      keyCommitment: keyCommitmentOf(teamKey),
    })
    const widenedGroupDelivery = encodeDelivery(
      { ...team2, links: [...team2.links, widenedGroupLink] },
      await wrapTo(publicKeyOf(bKey), teamKey, grantDescriptor(ref, 'group:other'))
    )
    await assert.rejects(
      inspectDelivery(b.address, widenedGroupDelivery, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'widens' &&
        err.linkIndex === 1 &&
        err.value === 'group:other' &&
        /Link 1 widens link 0's node/.test(err.message) &&
        !err.message.includes('group:other')
    )

    // Grant does not match the final claim (crafted bypassing encodeDelivery's check)
    const [, rawLinks] = decode(validThreeHop, { useMaps: true }) as [number, unknown]
    const mismatchedGrant = await wrapTo(publicKeyOf(cKey), hop2.nodeKey, grantDescriptor(ref, 'group:team'))
    await assert.rejects(
      inspectDelivery(c.address, encode([2, rawLinks, encodeGrant(mismatchedGrant)]), { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && /another node/.test(err.message)
    )
    const otherOwnerGrant = await wrapTo(
      publicKeyOf(cKey),
      hop2.nodeKey,
      grantDescriptor({ owner: stranger.address, groupKeyId: keyId }, pieceNode)
    )
    await assert.rejects(
      inspectDelivery(c.address, encode([2, rawLinks, encodeGrant(otherOwnerGrant)]), { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && /another node/.test(err.message)
    )

    // Bad root signature (tampered expiry)
    const tamperedRoot = encodeDelivery({ ...hop2.chain, expires: expires + 86400 }, cGrant)
    await assert.rejects(
      inspectDelivery(c.address, tamperedRoot, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'wrong-signer' &&
        err.linkIndex === 0 &&
        /not signed by the owner/.test(err.message)
    )
  })

  it('enforces piece owner, groupKeyId, and node coverage in openDelivery when piece labels are supplied', async () => {
    const { chain, key: team } = await root('group:team', 1)
    const salt = newSalt()
    const piece = labels('team/notes', salt)
    const pieceNode = `piece:${salt}` as const
    const delegated = await delegateClaim(a, chain, {
      node: pieceNode,
      parentKey: team,
      bearer: b.address,
      maxDepth: 0,
      piece,
    })
    const grant = await wrapTo(publicKeyOf(bKey), delegated.nodeKey, grantDescriptor(ref, pieceNode))
    const delivery = encodeDelivery(delegated.chain, grant)

    // Wrong owner with matching group and salt
    await assert.rejects(
      openDelivery(bKey, delivery, { now, piece: { ...piece, 'foc/own': stranger.address.toLowerCase() } }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )
    // Wrong groupKeyId with matching group and salt
    await assert.rejects(
      openDelivery(bKey, delivery, { now, piece: { ...piece, 'foc/gkid': '0xffffffffffffffffffffffffffffffff' } }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )
    // Group delivery opened with labels outside its group
    const teamGrant = await wrapTo(publicKeyOf(aKey), team, grantDescriptor(ref, 'group:team'))
    const teamDelivery = encodeDelivery(chain, teamGrant)
    await assert.rejects(
      openDelivery(aKey, teamDelivery, { now, piece: labels('other/notes') }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )
  })

  it('rejects out-of-range signature scalars, unsafe chainId in delegateClaim/signRequest, fractional CBOR keys, and max-safe-int expiries cleanly', async () => {
    const { chain, key: teamKey } = await root('group:team', 1)
    const maxChainId = BigInt(Number.MAX_SAFE_INTEGER)

    // Out-of-range signature scalars (r=0, r=N, s=0, s=2^256-1) fail with invalid-signature instead of corrupting hex
    const N_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
    const badSigs = [
      `0x${'00'.repeat(32)}${'11'.repeat(32)}1b`,
      `0x${N_HEX}${'11'.repeat(32)}1b`,
      `0x${'11'.repeat(32)}${'00'.repeat(32)}1b`,
      `0x${'11'.repeat(32)}${'ff'.repeat(32)}1b`,
    ] as const
    for (const sig of badSigs) {
      const badSigner = { signTypedData: async () => sig }
      await assert.rejects(
        signRequest(badSigner, chain, { pieceCid: PIECE, expires: now + 120, now }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'invalid-signature'
      )
      await assert.rejects(
        delegateClaim(badSigner, chain, { parentKey: teamKey, node: 'group:team/a', bearer: b.address, maxDepth: 0 }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'invalid-signature'
      )
    }

    // Unsafe chainId rejected before deriving or signing in delegateClaim and signRequest
    let signed = 0
    const spy = {
      signTypedData: async (args: Parameters<typeof a.signTypedData>[0]) => {
        signed++
        return a.signTypedData(args)
      },
    }
    const unsafeChain = { ...chain, chainId: maxChainId + 1n }
    await assert.rejects(
      delegateClaim(spy, unsafeChain, { parentKey: teamKey, node: 'group:team/a', bearer: b.address, maxDepth: 0 }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      signRequest(spy, unsafeChain, { pieceCid: PIECE, expires: now + 120, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.equal(signed, 0)

    // Fractional numeric map key (1.5) in a claim link is rejected by strict decoding
    const grant = await wrapTo(publicKeyOf(aKey), teamKey, grantDescriptor(ref, 'group:team'))
    const delivery = encodeDelivery(chain, grant)
    const [, rawLinks, rawGrant] = decode(delivery, { useMaps: true }) as [number, Map<number, unknown>[], Uint8Array]
    const withFloatKey = new Map(rawLinks[0])
    withFloatKey.set(1.5, 'extra')
    const badFieldDelivery = encode([2, [withFloatKey], rawGrant])
    assert.throws(
      () => decodeDelivery(badFieldDelivery),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.linkIndex === 0
    )
    await assert.rejects(
      inspectDelivery(a.address, badFieldDelivery, { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.linkIndex === 0
    )

    // expires beyond JS Date range (up to Number.MAX_SAFE_INTEGER) throws KeysmithError('expired'), never RangeError
    const { groupKey } = await keys()
    const { chain: farChain } = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node: 'groupKey',
      bearer: a.address,
      maxDepth: 0,
      expires: Number.MAX_SAFE_INTEGER,
      now,
    })
    await assert.rejects(
      signRequest(a, farChain, { pieceCid: PIECE, expires: Number.MAX_SAFE_INTEGER, now: Number.MAX_SAFE_INTEGER }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'expired'
    )
    const { chain: farVerifyChain } = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node: 'groupKey',
      bearer: a.address,
      maxDepth: 0,
      expires: Number.MAX_SAFE_INTEGER - 1000,
      now,
    })
    await assert.rejects(
      verifyChain(farVerifyChain, { now: Number.MAX_SAFE_INTEGER }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'expired'
    )

    // Non-Uint8Array keyCommitmentOf throws KeysmithError('malformed')
    assert.throws(
      () => keyCommitmentOf('not-bytes' as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Piece labels with wrong owner or wrong groupKeyId throw not-covered in rootClaim while wrong salt throws piece-mismatch
    const piece = labels('team/notes', newSalt())
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node: `piece:${piece['foc/salt']}`,
        bearer: a.address,
        maxDepth: 0,
        expires,
        now,
        piece: { ...piece, 'foc/own': stranger.address.toLowerCase() },
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node: `piece:${piece['foc/salt']}`,
        bearer: a.address,
        maxDepth: 0,
        expires,
        now,
        piece: { ...piece, 'foc/gkid': '0xffffffffffffffffffffffffffffffff' },
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )

    // encodeDelivery rejects malformed grant objects with KeysmithError('malformed'), not raw viem/TypeError
    assert.throws(
      () => encodeDelivery(chain, { ...grant, owner: 'nope' as Address }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.value === undefined
    )
    assert.throws(
      () => encodeDelivery(chain, { ...grant, groupKeyId: undefined as never }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // openDelivery rejects an out-of-range 32-byte private key without attaching cause (never leaking scalar in logs)
    const outOfRangeKey = `0x${'ff'.repeat(32)}` as Hex
    await assert.rejects(
      openDelivery(outOfRangeKey, delivery, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.cause === undefined &&
        err.value === undefined &&
        !err.message.includes(outOfRangeKey)
    )

    // Bigint chain.expires throws KeysmithError('malformed') rather than TypeError
    const bigintExpiryChain = { ...chain, expires: 1n as unknown as number }
    await assert.rejects(
      delegateClaim(a, bigintExpiryChain, {
        parentKey: teamKey,
        node: 'group:team/a',
        bearer: b.address,
        maxDepth: 0,
        now,
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      signRequest(a, bigintExpiryChain, { pieceCid: PIECE, expires: now + 120, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      verifyChain(bigintExpiryChain, { now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Detached/empty group key is refused for piece rootClaim and keyCommitmentOf
    const detached = new Uint8Array(groupKey)
    structuredClone(detached, { transfer: [detached.buffer] })
    assert.throws(
      () => keyCommitmentOf(detached),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey: detached,
        node: `piece:${piece['foc/salt']}`,
        bearer: a.address,
        maxDepth: 0,
        expires,
        now,
        piece,
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Invalid now (NaN, negative) throws KeysmithError('malformed') in inspectDelivery and openDelivery
    for (const badNow of [Number.NaN, -1, 1.5]) {
      await assert.rejects(
        inspectDelivery(a.address, delivery, { now: badNow }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
      await assert.rejects(
        openDelivery(aKey, delivery, { now: badNow }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
    }

    // Duplicate text map keys in CBOR delivery do not leak via err.cause
    const labelBytes = new TextEncoder().encode('private-test-label')
    const dupKeyDelivery = new Uint8Array([
      0x83,
      0x02,
      0xa2,
      0x60 + labelBytes.length,
      ...labelBytes,
      0x01,
      0x60 + labelBytes.length,
      ...labelBytes,
      0x02,
      0x40,
    ])
    assert.throws(
      () => decodeDelivery(dupKeyDelivery),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.cause instanceof Error &&
        !err.message.includes('private-test-label') &&
        !err.cause.message.includes('private-test-label')
    )

    // Conflicting pickGrant options.owner does not attach value
    assert.throws(
      () => pickGrant([], { piece }, { chainId, now, owner: stranger.address }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.value === undefined
    )

    // Duplicate text map keys in CBOR presentation also do not leak via err.cause
    assert.throws(
      () => decodePresentation(dupKeyDelivery),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.cause instanceof Error &&
        !err.message.includes('private-test-label') &&
        !err.cause.message.includes('private-test-label')
    )

    // Malformed chain.owner or link.bearer in verifyChain fails with malformed and never leaks via cause
    const badAddrKey = generatePrivateKey()
    const rootLink = chain.links[0]
    assert.ok(rootLink)
    await assert.rejects(
      verifyChain({ ...chain, owner: badAddrKey as Address }, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.linkIndex === 0 &&
        err.cause === undefined &&
        err.value === undefined &&
        !err.message.includes(badAddrKey)
    )
    await assert.rejects(
      verifyChain({ ...chain, links: [{ ...rootLink, bearer: badAddrKey as Address }] }, { now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.linkIndex === 0 &&
        err.cause === undefined &&
        err.value === undefined &&
        !err.message.includes(badAddrKey)
    )

    // Negative now or expires in signRequest and authorizationHeader fails with malformed before signing
    let reqSigned = 0
    const reqSpy = {
      signTypedData: async (args: Parameters<typeof a.signTypedData>[0]) => {
        reqSigned++
        return a.signTypedData(args)
      },
    }
    await assert.rejects(
      signRequest(reqSpy, chain, { pieceCid: PIECE, expires: 10, now: -1 }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      signRequest(reqSpy, chain, { pieceCid: PIECE, expires: -1, now: 0 }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      authorizationHeader(reqSpy, chain, { pieceCid: PIECE, now: -1, expiresIn: 10 }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.equal(reqSigned, 0)

    // Non-bigint chainId in pickGrant and verifyPresentation fails with malformed
    const validPres = encodePresentation(
      chain,
      await signRequest(a, chain, { pieceCid: PIECE, expires: now + 60, now })
    )
    assert.throws(
      () => pickGrant([], { piece }, { chainId: 314159 as unknown as bigint, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      verifyPresentation(validPres, { pieceCid: PIECE, piece, chainId: 314159 as unknown as bigint, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    await assert.rejects(
      verifyPresentation(validPres, { pieceCid: undefined as never, piece, chainId, now }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // 1-link piece root opened with labels naming another salt throws piece-mismatch (matching multi-link chains)
    const pieceRootOnly = await rootClaim(owner, {
      ...ref,
      chainId,
      groupKey,
      node: `piece:${piece['foc/salt']}`,
      bearer: a.address,
      maxDepth: 0,
      expires,
      now,
      piece,
    })
    const pieceRootDel = encodeDelivery(
      pieceRootOnly.chain,
      await wrapTo(publicKeyOf(aKey), pieceRootOnly.nodeKey, grantDescriptor(ref, `piece:${piece['foc/salt']}`))
    )
    await assert.rejects(
      openDelivery(aKey, pieceRootDel, { now, piece: labels('team/notes', newSalt()) }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'piece-mismatch'
    )

    // KeysmithError keeps value non-enumerable, omits unset value/linkIndex keys, and never attaches mis-passed private keys
    const bareErr = new KeysmithError('malformed', 'bare')
    assert.deepStrictEqual(Object.keys(bareErr).sort(), ['code', 'name'])
    assert.equal('value' in bareErr, false)
    assert.equal('linkIndex' in bareErr, false)
    const secretKey = generatePrivateKey()
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node: 'groupKey',
        bearer: secretKey as Address,
        maxDepth: 0,
        expires,
        now,
      }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        !('value' in err) &&
        !JSON.stringify(err).includes(secretKey) &&
        !err.message.includes(secretKey)
    )
    await assert.rejects(
      delegateClaim(a, chain, {
        parentKey: teamKey,
        node: 'group:team/x',
        bearer: secretKey as Address,
        maxDepth: 0,
      }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        !('value' in err) &&
        !JSON.stringify(err).includes(secretKey)
    )
    assert.throws(
      () => pickGrant([], { owner: secretKey as Address, groupKeyId: keyId, group: 'team' }, { chainId, now }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        !('value' in err) &&
        !JSON.stringify(err).includes(secretKey)
    )

    // R5-01: verifyChain validates chainId with safeChainId (no viem SyntaxError leak) and normalizes lowercase addresses
    const badChainMarker = 'SECRET-CHAIN-MARKER'
    for (const badId of [9007199254740992n, -1n, 314 as unknown as bigint, badChainMarker as unknown as bigint]) {
      await assert.rejects(
        verifyChain({ ...chain, chainId: badId }, { now }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          err.linkIndex === 0 &&
          err.cause === undefined &&
          !err.message.includes(badChainMarker)
      )
    }
    const lowerChain = {
      ...chain,
      owner: chain.owner.toLowerCase() as Address,
      links: chain.links.map((l) => ({ ...l, bearer: l.bearer.toLowerCase() as Address })),
    }
    const verifiedLower = await verifyChain(lowerChain, { now })
    assert.equal(verifiedLower.owner, owner.address)
    assert.equal(verifiedLower.bearer, a.address)

    // R5-02: encodeDelivery and encodePresentation reject malformed hex fields with KeysmithError and no marker echo
    const hexMarker = 'SECRET-HEX-MARKER'
    const validGrant = await wrapTo(publicKeyOf(aKey), teamKey, grantDescriptor(ref, 'group:team'))
    const validReq = await signRequest(a, chain, { pieceCid: PIECE, expires: now + 60, now })
    const badSigChain = {
      ...chain,
      links: [{ ...chain.links[0], signature: hexMarker as Hex }],
    }
    assert.throws(
      () => encodeDelivery(badSigChain, validGrant),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'invalid-signature' &&
        err.linkIndex === 0 &&
        err.cause === undefined &&
        !('value' in err) &&
        !err.message.includes(hexMarker)
    )
    assert.throws(
      () => encodePresentation(badSigChain, validReq),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'invalid-signature' &&
        err.linkIndex === 0 &&
        err.cause === undefined &&
        !('value' in err) &&
        !err.message.includes(hexMarker)
    )
    assert.throws(
      () => encodePresentation(chain, { ...validReq, signature: hexMarker as Hex }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'invalid-signature' &&
        err.cause === undefined &&
        !('value' in err) &&
        !err.message.includes(hexMarker)
    )

    // R5-05: rootClaim, delegateClaim, and encodePresentation reject non-Uint8Array pieceCid
    await assert.rejects(
      rootClaim(owner, {
        ...ref,
        chainId,
        groupKey,
        node: 'group:team',
        bearer: a.address,
        maxDepth: 1,
        expires,
        now,
        pieceCid: 'bafk-not-bytes' as never,
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.linkIndex === 0
    )
    await assert.rejects(
      delegateClaim(a, chain, {
        parentKey: teamKey,
        node: 'group:team/sub',
        bearer: b.address,
        maxDepth: 0,
        pieceCid: 'bafk-not-bytes' as never,
      }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.linkIndex === 1
    )
    assert.throws(
      () =>
        encodePresentation({ ...chain, links: [{ ...chain.links[0], pieceCid: 'bafk-not-bytes' as never }] }, validReq),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.linkIndex === 0
    )

    // R5-06: authorizationHeader rejects expiresIn <= 0 before signing
    let authSigned = false
    const authSpy: ClaimSigner = {
      signTypedData: async () => {
        authSigned = true
        return '0x' as Hex
      },
    }
    for (const badExpiresIn of [0, -1, -50]) {
      await assert.rejects(
        authorizationHeader(authSpy, chain, { pieceCid: PIECE, now, expiresIn: badExpiresIn }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
    }
    assert.equal(authSigned, false)
  })
})

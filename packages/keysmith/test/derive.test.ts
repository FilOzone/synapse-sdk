import { secp256k1 } from '@noble/curves/secp256k1.js'
import assert from 'assert'
import { type Address, bytesToHex, type Hex, hashDomain, hexToBytes } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  COMMITMENT_KEY,
  canonicalNode,
  commitment,
  DOMAIN,
  dataSetMetadata,
  deriveGroupKey,
  grantDescriptor,
  groupKeyId,
  groupKeyIdOf,
  groupKeyMessage,
  groupLabelOf,
  groupName,
  groupPath,
  holdingOf,
  keyForEnvelope,
  keyForGroup,
  keyResolver,
  labelsGroupKeyId,
  lowSrs,
  MAX_GROUP_DEPTH,
  MAX_GROUP_PATH_LENGTH,
  matchesCommitment,
  newGroupKeyId,
  newSalt,
  nodeKind,
  pieceKey,
  pieceMetadata,
  pieceNode,
  readPieceMetadata,
  writeTarget,
} from '../src/derive.ts'
import { KeysmithError } from '../src/index.ts'
import type { GrantDescriptor, GroupKeyRef, TypedDataSigner } from '../src/types.ts'

const account = privateKeyToAccount(generatePrivateKey())
const ref: GroupKeyRef = { owner: account.address, groupKeyId: '0x00112233445566778899aabbccddeeff' }
const groupKeyOf = async (signer: TypedDataSigner, r: GroupKeyRef) => (await deriveGroupKey(signer, r)).groupKey

/** How every refused group name reads. */
const BAD_NAME = /A group name is 1 to 32 of a-z, 0-9/

/** A real signer with a call counter, so prompts can be counted. */
function counting(signer: TypedDataSigner) {
  const wrapper = {
    calls: 0,
    signTypedData: (args: Parameters<TypedDataSigner['signTypedData']>[0]) => {
      wrapper.calls++
      return signer.signTypedData(args)
    },
  }
  return wrapper
}

describe('groupKeyMessage', () => {
  it('names the owner and group key, and signs nothing about chains or datasets', () => {
    const message = groupKeyMessage(ref)
    assert.equal(message.groupKeyId, ref.groupKeyId)
    assert.deepStrictEqual(Object.keys(message).sort(), ['groupKeyId', 'owner'])
  })
})

describe('deriveGroupKey', () => {
  it('derives the same key for the same wallet and group key id', async () => {
    assert.deepStrictEqual(await groupKeyOf(account, ref), await groupKeyOf(account, ref))
  })

  it('derives an unrelated key for another group key, or another wallet', async () => {
    const other = privateKeyToAccount(generatePrivateKey())
    assert.notDeepStrictEqual(
      await groupKeyOf(account, ref),
      await groupKeyOf(account, { ...ref, groupKeyId: newGroupKeyId() })
    )
    assert.notDeepStrictEqual(await groupKeyOf(account, ref), await groupKeyOf(other, { ...ref, owner: other.address }))
  })

  it('accepts the group key in any case, since it is canonicalised before signing', async () => {
    const upper = ref.groupKeyId.toUpperCase().replace('0X', '0x') as `0x${string}`
    assert.deepStrictEqual(await groupKeyOf(account, ref), await groupKeyOf(account, { ...ref, groupKeyId: upper }))
  })

  it('returns a commitment derived from the group key, so any key holder can recompute it', async () => {
    const { groupKey, commitment: c } = await deriveGroupKey(account, ref)
    assert.equal(c, commitment(groupKey))
    assert.match(c, /^v2\.[0-9a-f]{32}$/)
    assert.notEqual(c, (await deriveGroupKey(account, { ...ref, groupKeyId: newGroupKeyId() })).commitment)
    assert.ok(!c.includes(bytesToHex(groupKey).slice(2, 34)), 'the commitment must not contain the key')
  })

  it('refuses a signature from any wallet but the owner’s, a session key included', async () => {
    const session = privateKeyToAccount(generatePrivateKey())
    await assert.rejects(
      deriveGroupKey(session, ref),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'wrong-signer' && /not from the group key owner/.test(err.message)
    )
    const ownerInOtherCase = { ...ref, owner: account.address.toLowerCase() as `0x${string}` }
    await deriveGroupKey(account, ownerInOtherCase)
  })

  it('returns the group key descriptor, so an owner writes the way a delegate does', async () => {
    const { groupKey, descriptor } = await deriveGroupKey(account, ref)
    assert.deepStrictEqual(descriptor, grantDescriptor(ref, 'groupKey'))
    assert.equal(descriptor.node, 'groupKey')
    const target = writeTarget(descriptor, groupKey, 'agent-memory')
    const salt = newSalt()
    const metadata = pieceMetadata(target.ref, { salt, group: target.group })
    assert.equal(metadata['foc/gkid'], ref.groupKeyId, 'the group key comes from what was signed')
    assert.deepStrictEqual(pieceKey(target.key, salt), keyForEnvelope(groupKey, metadata))
  })

  it('signs twice for a new group key, and once for one with a recorded commitment', async () => {
    const signer = counting(account)
    const { groupKey, commitment: kc } = await deriveGroupKey(signer, ref)
    assert.equal(signer.calls, 2, 'new group key: sign, sign again, compare')
    await deriveGroupKey(signer, ref)
    assert.equal(signer.calls, 4, 'nothing is remembered between calls')
    const reopened = await deriveGroupKey(signer, ref, { commitment: kc })
    assert.equal(signer.calls, 5, 'existing group key: the commitment does the checking')
    assert.deepStrictEqual(reopened.groupKey, groupKey)
    await deriveGroupKey(signer, ref, { commitment: kc, verifySigner: true })
    assert.equal(signer.calls, 7, 'checking can be forced')
    await deriveGroupKey(signer, ref, { verifySigner: false })
    assert.equal(signer.calls, 8, 'or skipped for a signer already vetted')
  })

  it('refuses a key that does not match the recorded commitment', async () => {
    const other = await deriveGroupKey(account, { ...ref, groupKeyId: newGroupKeyId() })
    await assert.rejects(
      deriveGroupKey(account, ref, { commitment: other.commitment }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'commitment-mismatch' &&
        /does not match the recorded commitment/.test(err.message)
    )
    await assert.rejects(
      deriveGroupKey(account, ref, { commitment: 'v2.00' }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /format v2/.test(err.message) &&
        err.value === 'v2.00' &&
        !err.message.includes('v2.00')
    )
    await assert.rejects(
      deriveGroupKey(account, ref, { commitment: 'v1.0123' }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'format-1' &&
        /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message) &&
        err.value === 'v1.0123'
    )
  })

  describe('with a password', function () {
    // Each Argon2id pass is 64 MiB and about a second, slower in a browser
    this.timeout(30_000)
    let locked: Awaited<ReturnType<typeof deriveGroupKey>>

    before(async () => {
      locked = await deriveGroupKey(account, ref, { password: 'caf\u00e9' })
    })

    it('derives a different key than without one', async () => {
      assert.notEqual(bytesToHex(locked.groupKey), bytesToHex((await deriveGroupKey(account, ref)).groupKey))
    })

    it('reopens with the same password in any Unicode normal form', async () => {
      const again = await deriveGroupKey(account, ref, { password: 'cafe\u0301', commitment: locked.commitment })
      assert.equal(bytesToHex(again.groupKey), bytesToHex(locked.groupKey))
    })

    it('refuses a wrong password, or a missing one, against the commitment', async () => {
      await assert.rejects(
        deriveGroupKey(account, ref, { password: 'cafe', commitment: locked.commitment }),
        /the password is wrong/
      )
      await assert.rejects(deriveGroupKey(account, ref, { commitment: locked.commitment }), /may need a password/)
    })

    it('refuses a bad password or commitment before the wallet prompts, without leaking the password', async () => {
      const signer = counting(account)
      await assert.rejects(
        deriveGroupKey(signer, ref, { password: '' }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          /non-empty/.test(err.message) &&
          err.value === undefined
      )
      await assert.rejects(
        deriveGroupKey(signer, ref, { password: 'secret\ud800pass' }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          /well-formed/.test(err.message) &&
          !err.message.includes('secret') &&
          err.value === undefined
      )
      await assert.rejects(
        deriveGroupKey(signer, ref, { password: 'x', commitment: 'v2.00' }),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && /format v2/.test(err.message)
      )
      assert.equal(signer.calls, 0)
    })
  })

  it('rejects a randomising signer, and anything that is not plain ECDSA', async () => {
    let calls = 0
    const r = bytesToHex(new Uint8Array(32).fill(1))
    const flaky: TypedDataSigner = {
      signTypedData: async () => `${r}${(++calls).toString(16).padStart(64, '0')}1b` as const,
    }
    await assert.rejects(
      deriveGroupKey(flaky, ref),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'non-deterministic-signer' && /not deterministic/.test(err.message)
    )
    const abiLike: TypedDataSigner = {
      signTypedData: async () => `0x${'20'.padStart(64, '0')}${'41'.padStart(64, '0')}${'ab'.repeat(65)}` as const,
    }
    await assert.rejects(
      deriveGroupKey(abiLike, ref),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'invalid-signature' && /64- or 65-byte/.test(err.message)
    )
  })

  it('propagates caller-provided signer errors unchanged', async () => {
    const walletRejected = new Error('User rejected the request.')
    const rejectingSigner: TypedDataSigner = {
      signTypedData: async () => {
        throw walletRejected
      },
    }
    await assert.rejects(deriveGroupKey(rejectingSigner, ref), (err: unknown) => err === walletRejected)
  })
})

describe('lowSrs', () => {
  const r = bytesToHex(new Uint8Array(32).fill(0xab))
  const asSig = (s: bigint, v = '1b') => `${r}${s.toString(16).padStart(64, '0')}${v}` as `0x${string}`

  it('drops v and normalises a high-S signature to the low form', () => {
    const low = 0x0123456789abcdefn
    assert.deepStrictEqual(lowSrs(asSig(low, '1b')), lowSrs(asSig(secp256k1.Point.CURVE().n - low, '1c')))
    assert.deepStrictEqual(lowSrs(asSig(7n, '')), lowSrs(asSig(7n)), '64-byte r‖s with no v is fine')
  })

  it('rejects other lengths, and r or s outside [1, n−1]', () => {
    assert.throws(() => lowSrs('0xdeadbeef'), /64- or 65-byte/)
    assert.throws(() => lowSrs(`${asSig(7n)}00`), /64- or 65-byte/)
    assert.throws(() => lowSrs(asSig(0n)), /\[1, n−1\]/)
    assert.throws(() => lowSrs(asSig(secp256k1.Point.CURVE().n)), /\[1, n−1\]/)
  })
})

describe('EIP-712 domain', () => {
  const EIP712Domain = [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
  ] as const
  const separator = () => hashDomain({ domain: DOMAIN, types: { EIP712Domain } })

  it('is pinned — changing it orphans every key ever derived', () => {
    assert.deepStrictEqual(DOMAIN, { name: 'Filecoin Encryption', version: '2' })
    assert.equal(separator(), '0x600ac060fc1e8108d7641090bc17bbfedcd465fe84f93ac6b0ef67c29f491b92')
  })

  it('omits chainId and verifyingContract, and absent is not zero', () => {
    assert.equal('chainId' in DOMAIN, false)
    assert.equal('verifyingContract' in DOMAIN, false)
    const zeroed = hashDomain({
      domain: { ...DOMAIN, chainId: 0n, verifyingContract: '0x0000000000000000000000000000000000000000' },
      types: {
        EIP712Domain: [
          ...EIP712Domain,
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ] as const,
      },
    })
    assert.notEqual(zeroed, separator())
  })
})

describe('location independence', () => {
  it('derives a piece key from the envelope alone, wherever the piece now lives', async () => {
    // Replication and repair put copies of a piece into other datasets, under
    // other FWSS ids, possibly other payers. None of that is an input here.
    const groupKey = await groupKeyOf(account, ref)
    const salt = newSalt()
    const foundElsewhere = JSON.parse(JSON.stringify(pieceMetadata(ref, { salt })))
    assert.deepStrictEqual(keyForEnvelope(groupKey, foundElsewhere), pieceKey(groupKey, salt))
  })

  it('refuses an envelope in a future format, clearly', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const future = { ...pieceMetadata(ref, { salt: newSalt() }), 'foc/v': 3 } as never
    assert.throws(
      () => keyForEnvelope(groupKey, future),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported piece label version/.test(err.message) &&
        !err.message.includes('3') &&
        err.value === 3
    )
  })

  it('refuses malformed envelope metadata clearly, rather than deriving from it', () => {
    const groupKey = new Uint8Array(32).fill(7)
    const metadata = pieceMetadata(ref, { salt: newSalt(), group: 'a/b' })
    assert.throws(() => keyForEnvelope(groupKey, null as never), /envelope metadata must be an object/)
    const hostile = [
      [{ 'foc/salt': 'hello' }, /piece salt is hex bytes/],
      [{ 'foc/salt': '0x' }, /piece salt is hex bytes/],
      [{ 'foc/salt': 5 }, /piece salt must be a string/],
      [{ 'foc/salt': undefined }, /piece salt must be a string/],
      [{ 'foc/group': 5 }, /group path must be a string/],
      [{ 'foc/gkid': '0xzz' }, /group key id is 16 bytes/],
    ] as const
    for (const [fields, error] of hostile) {
      assert.throws(() => keyForEnvelope(groupKey, { ...metadata, ...fields } as never), error, JSON.stringify(fields))
    }
    assert.throws(() => keyForEnvelope(groupKey, metadata, { group: 5 } as never), /group path must be a string/)
  })

  it('given the grant, refuses a piece from another group key or owner with a clear reason', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt(), group: 'team/notes' })
    const grant = grantDescriptor(ref, 'group:team')
    const teamKey = keyForGroup(groupKey, 'team')
    assert.deepStrictEqual(
      keyForEnvelope(teamKey, metadata, grant),
      keyForEnvelope(teamKey, metadata, holdingOf(grant))
    )
    const otherGroupKey = grantDescriptor({ ...ref, groupKeyId: newGroupKeyId() }, 'group:team')
    assert.throws(
      () => keyForEnvelope(teamKey, metadata, otherGroupKey),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /another group key/.test(err.message) &&
        !err.message.includes(metadata['foc/gkid']) &&
        err.value === metadata['foc/gkid']
    )
    const otherOwner = grantDescriptor(
      { ...ref, owner: privateKeyToAccount(generatePrivateKey()).address },
      'group:team'
    )
    assert.throws(
      () => keyForEnvelope(teamKey, metadata, otherOwner),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /another owner/.test(err.message) &&
        !err.message.includes(metadata['foc/own']) &&
        err.value === metadata['foc/own']
    )
  })

  it('writes only a 16-byte hex salt', () => {
    assert.throws(() => pieceMetadata(ref, { salt: 'hello' as never }), /piece salt is hex bytes/)
    assert.throws(() => pieceMetadata(ref, { salt: '0x2a' }), /16 random bytes/)
    assert.throws(() => pieceKey(new Uint8Array(32), 'hello' as never), /piece salt is hex bytes/)
  })
})

describe('groups', () => {
  it('give a group key holder and a group holder the same piece key', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt(), group: 'agent-memory' })
    assert.deepStrictEqual(
      keyForEnvelope(groupKey, metadata),
      keyForEnvelope(keyForGroup(groupKey, 'agent-memory'), metadata, { group: 'agent-memory' })
    )
  })

  it("says so when a group's key is used on a piece with no group", async () => {
    const groupKey = await groupKeyOf(account, ref)
    const unlabelled = pieceMetadata(ref, { salt: newSalt() })
    assert.throws(
      () => keyForEnvelope(keyForGroup(groupKey, 'agent-memory'), unlabelled, { group: 'agent-memory' }),
      /does not contain/
    )
  })

  it('are lowercase ASCII, refused rather than fixed up', async () => {
    const groupKey = await groupKeyOf(account, ref)
    for (const bad of ['', 'Finance', 'caf\u00e9', 'cafe\u0301', 'team\u200b', 'secret ']) {
      assert.throws(() => keyForGroup(groupKey, bad), BAD_NAME, JSON.stringify(bad))
      assert.throws(() => pieceMetadata(ref, { salt: newSalt(), group: bad }), BAD_NAME, JSON.stringify(bad))
    }
  })
})

describe('holdingOf', () => {
  it('reads the level back off a grant, and refuses what it does not understand', () => {
    assert.equal(holdingOf({ node: 'groupKey' }), 'groupKey')
    assert.deepStrictEqual(holdingOf({ node: 'group:agent-memory' }), { group: 'agent-memory' })
    assert.throws(() => holdingOf({ node: 'dataset' }), /Unrecognised grant node/)
    assert.throws(() => holdingOf({ node: 'scope:invoices' }), /Unrecognised grant node/)
    assert.throws(() => holdingOf({ node: 'keyspace' }), /Unrecognised grant node/)
  })

  it('holdingOf, writeTarget and keyForEnvelope take an in-memory descriptor with v absent or exactly 2', async () => {
    const named = /keysmith 0\.1\.0 \(format 1\) data is not supported: a grant with v 1/
    const { v: _v, ...noV } = grantDescriptor(ref, 'groupKey')
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt() })
    const run = {
      holdingOf: (d: object) => holdingOf(d as GrantDescriptor),
      writeTarget: (d: object) => writeTarget(d as GrantDescriptor, new Uint8Array(32)),
      keyForEnvelope: (d: object) => keyForEnvelope(groupKey, metadata, d as GrantDescriptor),
    }
    for (const [name, f] of Object.entries(run)) {
      assert.doesNotThrow(() => f(noV), `${name} without v`)
      assert.doesNotThrow(() => f({ ...noV, v: 2 }), `${name} v 2`)
      for (const v of [1, '1']) {
        assert.throws(
          () => f({ ...noV, v }),
          (err: unknown) =>
            err instanceof KeysmithError && err.code === 'format-1' && named.test(err.message) && err.value === v,
          `${name} v ${JSON.stringify(v)}`
        )
      }
      for (const v of [3, '2', 2.5, null]) {
        assert.throws(
          () => f({ ...noV, v }),
          (err: unknown) =>
            err instanceof KeysmithError &&
            err.code === 'malformed' &&
            /Unsupported grant version/.test(err.message) &&
            err.value === v &&
            !err.message.includes(JSON.stringify(v)),
          `${name} v ${JSON.stringify(v)}`
        )
      }
    }
    assert.equal(holdingOf({ node: 'groupKey' }), 'groupKey', 'node-only input')
  })

  it('refuses a keysmith 0.1.0 grant by name, before reading its node', async () => {
    const format1 = { v: 1, node: 'scope:a', owner: ref.owner, keyspace: ref.groupKeyId } as never
    const named = /keysmith 0\.1\.0 \(format 1\) data is not supported/
    assert.throws(() => holdingOf(format1), named)
    assert.throws(() => holdingOf({ ...(format1 as object), node: 'keyspace' } as never), named)
    assert.throws(() => writeTarget(format1, new Uint8Array(32)), named)
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt() })
    assert.throws(() => keyForEnvelope(groupKey, metadata, format1), named)
  })
})

describe('pieceMetadata and grantDescriptor', () => {
  it('record what a reader needs, in canonical form, and nothing secret', () => {
    const salt = '0x00CDEF0123456789ABCDEF0123456789' as const
    assert.deepStrictEqual(pieceMetadata(ref, { salt, group: 'admin/finance' }), {
      'foc/v': 2,
      'foc/own': account.address.toLowerCase(),
      'foc/gkid': ref.groupKeyId,
      'foc/group': 'admin/finance',
      'foc/salt': '0x00cdef0123456789abcdef0123456789',
    })
    assert.deepStrictEqual(grantDescriptor(ref, 'group:admin/finance'), {
      v: 2,
      node: 'group:admin/finance',
      owner: account.address.toLowerCase(),
      groupKeyId: ref.groupKeyId,
    })
  })

  it('record the owner on every piece, without it affecting the key', () => {
    const owned = pieceMetadata(ref, { salt: newSalt(), group: 'agent-memory' })
    const groupKey = new Uint8Array(32).fill(7)
    assert.equal(owned['foc/own'], account.address.toLowerCase(), 'the group key owner, lowercased')
    const relabelled = { ...owned, 'foc/own': '0x0000000000000000000000000000000000000000' as const }
    assert.deepStrictEqual(
      keyForEnvelope(groupKey, relabelled),
      keyForEnvelope(groupKey, owned),
      'derivation ignores it'
    )
  })

  it('refuse a group key id that is not 16 bytes of hex', () => {
    assert.equal(groupKeyId('0x00112233445566778899AABBCCDDEEFF'), ref.groupKeyId)
    assert.throws(() => groupKeyId('0x2a'), /16 bytes/)
    assert.throws(() => pieceMetadata({ ...ref, groupKeyId: '0x2a' }, { salt: newSalt() }), /16 bytes/)
  })

  it('mint distinct salts and group keys', () => {
    assert.notEqual(newSalt(), newSalt())
    assert.notEqual(newGroupKeyId(), newGroupKeyId())
    assert.equal(hexToBytes(newGroupKeyId()).length, 16)
  })
})

describe('group tree', () => {
  it('lets a group open every group beneath it, and nothing above or beside it', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const deep = pieceMetadata(ref, { salt: newSalt(), group: 'super-secret/secret/internal' })
    const expected = keyForEnvelope(groupKey, deep)
    assert.deepStrictEqual(
      keyForEnvelope(keyForGroup(groupKey, 'super-secret'), deep, { group: 'super-secret' }),
      expected
    )
    assert.deepStrictEqual(
      keyForEnvelope(keyForGroup(groupKey, 'super-secret/secret'), deep, { group: 'super-secret/secret' }),
      expected
    )

    const upper = pieceMetadata(ref, { salt: newSalt(), group: 'super-secret' })
    assert.throws(
      () => keyForEnvelope(keyForGroup(groupKey, 'super-secret/secret'), upper, { group: 'super-secret/secret' }),
      /does not contain/
    )
    const sibling = pieceMetadata(ref, { salt: newSalt(), group: 'super-secret/finance' })
    assert.throws(
      () => keyForEnvelope(keyForGroup(groupKey, 'super-secret/secret'), sibling, { group: 'super-secret/secret' }),
      /does not contain/
    )
  })

  it('gives siblings unrelated keys: neither opens the other', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const salt = newSalt()
    assert.notDeepStrictEqual(keyForGroup(groupKey, 'super-secret'), keyForGroup(groupKey, 'secret'))
    assert.notDeepStrictEqual(
      pieceKey(keyForGroup(groupKey, 'super-secret'), salt),
      pieceKey(keyForGroup(groupKey, 'secret'), salt)
    )
  })

  it('derives a child from its parent, so position is part of the key', async () => {
    const groupKey = await groupKeyOf(account, ref)
    assert.notDeepStrictEqual(
      keyForGroup(groupKey, 'secret'),
      keyForGroup(groupKey, 'super-secret/secret'),
      'same name, different parent'
    )
    assert.notDeepStrictEqual(keyForGroup(groupKey, 'a/b'), keyForGroup(groupKey, 'b/a'))
  })

  it('accepts names of 1 to 32 of a-z, 0-9, ".", "_" and "-", starting with a letter or digit', () => {
    for (const good of ['a', '0', 'agent-memory', 'v1.2_beta-3', '0x', 'a.', 'a-', 'a'.repeat(32)]) {
      assert.equal(groupName(good), good)
    }
    assert.equal(groupPath('super-secret/secret'), 'super-secret/secret')
    assert.deepStrictEqual(holdingOf({ node: 'group:super-secret/secret' }), { group: 'super-secret/secret' })
  })

  it('refuses any other name, without fixing it up', () => {
    const bad = [
      '',
      'Team', // uppercase
      'TEAM',
      'caf\u00e9', // non-ASCII, composed
      'cafe\u0301', // non-ASCII, decomposed
      'fin\u0430nce', // Cyrillic а
      'team\u200b', // zero-width space
      '\u202eteam', // right-to-left override
      'key-\u{1F511}',
      'x\ud800', // lone surrogate
      '.hidden',
      '-flag',
      '_private',
      '..',
      ' team',
      'team ',
      'a b',
      'a/b',
      'a:b',
      'a'.repeat(33),
    ]
    for (const name of bad) assert.throws(() => groupName(name), BAD_NAME, JSON.stringify(name))
    assert.throws(() => groupPath('super-secret//secret'), BAD_NAME)
    assert.throws(() => groupPath('/super-secret'), BAD_NAME)
    assert.throws(() => groupPath('super-secret/'), BAD_NAME)
    assert.throws(() => holdingOf({ node: 'group:super-secret/Secret' }), BAD_NAME)
  })

  it('limits a path to 8 names and 128 bytes', () => {
    const eight = 'a/b/c/d/e/f/g/h'
    assert.equal(groupPath(eight), eight)
    assert.throws(() => groupPath(`${eight}/i`), /at most 8 names/)
    // 3 names of 32, then one of 29: 128 bytes with the 3 separators
    const longest = `${'a'.repeat(32)}/${'b'.repeat(32)}/${'c'.repeat(32)}/${'d'.repeat(29)}`
    assert.equal(longest.length, MAX_GROUP_PATH_LENGTH)
    assert.equal(groupPath(longest), longest)
    assert.throws(() => groupPath(`${longest}d`), /at most 128 bytes/)
    assert.equal(canonicalNode(`group:${longest}`), `group:${longest}`) // the prefix does not count
    assert.throws(() => canonicalNode(`group:${longest}d`), /at most 128 bytes/)
    assert.throws(() => groupPath('a/'.repeat(10_000)), /at most 128 bytes/)
    assert.equal(MAX_GROUP_DEPTH, 8)
  })
})

describe('writeTarget', () => {
  it('lets a group grant write under its own group, or beneath it, and nowhere else', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const grant = grantDescriptor(ref, 'group:admin/finance')
    const financeKey = keyForGroup(groupKey, 'admin/finance')

    const own = writeTarget(grant, financeKey)
    assert.equal(own.group, 'admin/finance', 'defaults to the grant’s own group')
    assert.deepStrictEqual(own.key, financeKey)
    assert.deepStrictEqual(own.ref, { owner: grant.owner, groupKeyId: ref.groupKeyId })

    const deeper = writeTarget(grant, financeKey, 'admin/finance/clerks')
    const salt = newSalt()
    const metadata = pieceMetadata(deeper.ref, { salt, group: deeper.group })
    assert.deepStrictEqual(
      pieceKey(deeper.key, salt),
      keyForEnvelope(groupKey, metadata),
      'the owner can read what the delegate wrote'
    )

    assert.throws(
      () => writeTarget(grant, financeKey, 'admin'),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /cannot write outside its subtree/.test(err.message) &&
        !err.message.includes('admin') &&
        err.value === 'admin'
    )
    assert.throws(
      () => writeTarget(grant, financeKey, 'admin/legal'),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        /cannot write outside its subtree/.test(err.message) &&
        !err.message.includes('admin/legal') &&
        err.value === 'admin/legal'
    )
  })

  it('lets a group key grant write under any group, or none', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const grant = grantDescriptor(ref, 'groupKey')
    assert.equal(writeTarget(grant, groupKey).group, undefined)
    assert.deepStrictEqual(writeTarget(grant, groupKey).key, groupKey)
    assert.deepStrictEqual(writeTarget(grant, groupKey, 'agent-memory').key, keyForGroup(groupKey, 'agent-memory'))
  })
})

describe('commitment', () => {
  it('matches only the owner’s key for that group key id', async () => {
    const { groupKey, commitment: c } = await deriveGroupKey(account, ref)
    assert.ok(matchesCommitment(groupKey, c))
    assert.ok(
      !matchesCommitment(await groupKeyOf(account, { ...ref, groupKeyId: newGroupKeyId() }), c),
      'another group key id'
    )
    const other = privateKeyToAccount(generatePrivateKey())
    assert.ok(!matchesCommitment(await groupKeyOf(other, { ...ref, owner: other.address }), c), 'another wallet')
  })

  it('refuses a value in any other format, and a keysmith 0.1.0 one by name', async () => {
    const groupKey = await groupKeyOf(account, ref)
    for (const bad of ['v3.0123456789abcdef0123456789abcdef', 'v2.0123', 'v2.0.0123456789abcdef0123456789abcdef']) {
      assert.throws(() => matchesCommitment(groupKey, bad), /format v2/, bad)
    }
    for (const old of ['v1.0123456789abcdef0123456789abcdef', 'v1.0123']) {
      assert.throws(() => matchesCommitment(groupKey, old), /keysmith 0\.1\.0 \(format 1\) data is not supported/, old)
    }
  })
})

describe('piece grants', () => {
  it('name one piece by its salt, in canonical form', () => {
    const salt = '0x00ABCDEF0123456789ABCDEF01234567'
    assert.equal(grantDescriptor(ref, `piece:${salt}`).node, `piece:${salt.toLowerCase()}`)
    assert.deepStrictEqual(holdingOf({ node: `piece:${salt}` }), { piece: salt.toLowerCase() })
    assert.throws(() => holdingOf({ node: 'piece:0xabc' }), /hex bytes/)
    assert.throws(() => holdingOf({ node: 'piece:' }), /hex bytes/)
  })

  it('return the piece key for that piece only', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt(), group: 'super-secret' })
    const key = keyForEnvelope(groupKey, metadata)
    assert.equal(pieceNode(metadata), `piece:${metadata['foc/salt']}`)
    assert.equal(
      pieceNode({ ...metadata, 'foc/salt': '0x00ABCDEF0123456789ABCDEF01234567' }),
      'piece:0x00abcdef0123456789abcdef01234567'
    )
    const holding = holdingOf(grantDescriptor(ref, pieceNode(metadata)))
    assert.deepStrictEqual(keyForEnvelope(key, metadata, holding), key)
    const neighbour = pieceMetadata(ref, { salt: newSalt(), group: 'super-secret' })
    assert.throws(() => keyForEnvelope(key, neighbour, holding), /another piece/)
  })

  it('cannot write: a piece key belongs to one existing piece', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const metadata = pieceMetadata(ref, { salt: newSalt() })
    const grant = grantDescriptor(ref, `piece:${metadata['foc/salt']}`)
    assert.throws(() => writeTarget(grant, keyForEnvelope(groupKey, metadata)), /cannot write/)
  })
})

describe('canonicalNode', () => {
  it('refuses a piece node that does not name a 16-byte salt', () => {
    assert.throws(() => canonicalNode('piece:0xab'), /16-byte salt/)
  })
})

describe('refuses stale option names', () => {
  const salt = newSalt()

  it('refuses a `scope` option rather than dropping it', () => {
    const stale = { salt, scope: 'agent-memory' } // not a fresh literal, so TypeScript cannot catch it
    assert.throws(() => pieceMetadata(ref, stale), /takes `group`, not `scope`/)
    const maybe = Math.random() < 2 ? 'x' : undefined // a conditional spread: TypeScript accepts this
    assert.throws(() => pieceMetadata(ref, { salt, ...(maybe && { scope: maybe }) }), /takes `group`, not `scope`/)
  })
})

describe('readPieceMetadata', () => {
  const salt = '0x000102030405060708090a0b0c0d0e0f' as const
  const written = pieceMetadata(ref, { salt, group: 'admin/finance' })

  it('writes format 2, and reads it back as canonical labels', () => {
    assert.deepStrictEqual(Object.keys(written).sort(), ['foc/gkid', 'foc/group', 'foc/own', 'foc/salt', 'foc/v'])
    assert.equal(written['foc/v'], 2)
    assert.deepStrictEqual(Object.keys(pieceMetadata(ref, { salt })).sort(), [
      'foc/gkid',
      'foc/own',
      'foc/salt',
      'foc/v',
    ])
    assert.deepStrictEqual(readPieceMetadata(written), {
      owner: written['foc/own'],
      groupKeyId: ref.groupKeyId,
      group: 'admin/finance',
      salt,
    })
    assert.equal(readPieceMetadata({ ...written, 'foc/group': undefined }).group, undefined)
  })

  it('is strict about the version and the group key id', () => {
    for (const v of [3, undefined, '2']) {
      assert.throws(
        () => readPieceMetadata({ ...written, 'foc/v': v }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          /Unsupported piece label version/.test(err.message) &&
          err.value === v &&
          (v === undefined || !err.message.includes(String(v)))
      )
    }
    assert.throws(
      () => readPieceMetadata({ ...written, 'foc/gkid': undefined }),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'malformed' && /group key id must be a string/.test(err.message)
    )
    assert.throws(
      () => readPieceMetadata(undefined),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'malformed' && /must be an object/.test(err.message)
    )
  })

  it('refuses a keysmith 0.1.0 envelope by name, before reading anything else', () => {
    const format1 = {
      'foc/v': 1,
      'foc/own': written['foc/own'],
      'foc/ks': ref.groupKeyId,
      'foc/scope': 'admin/finance',
      'foc/salt': salt,
    }
    assert.throws(
      () => readPieceMetadata(format1),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'format-1' &&
        /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message)
    )
  })

  it('refuses foc/v "1" as a string as 0.1.0 too, but "2" as a string is just refused', () => {
    assert.throws(
      () => readPieceMetadata({ ...written, 'foc/v': '1' }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'format-1' &&
        /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message) &&
        err.value === '1'
    )
    assert.throws(
      () => readPieceMetadata({ ...written, 'foc/v': '2' }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported piece label version/.test(err.message) &&
        err.value === '2' &&
        !err.message.includes('"2"')
    )
  })

  it('canonicalises nodes, and refuses malformed ones', () => {
    assert.equal(canonicalNode('groupKey'), 'groupKey')
    assert.equal(canonicalNode('group:admin/finance'), 'group:admin/finance')
    assert.throws(() => canonicalNode('group:cafe\u0301'), BAD_NAME)
    assert.equal(canonicalNode(`piece:${salt.toUpperCase().replace('0X', '0x')}`), `piece:${salt}`)
    assert.deepStrictEqual(nodeKind('group:a/b'), { kind: 'group', path: 'a/b' })
    assert.throws(() => nodeKind('group:a/'), BAD_NAME)
    assert.throws(() => nodeKind('groupKey:x'), /Unrecognised grant node/)
  })
})

describe('data set metadata', () => {
  const id = ref.groupKeyId
  const kc = 'v2.00112233445566778899aabbccddeeff'

  it('reads the group key id, canonical', () => {
    assert.equal(groupKeyIdOf({ 'foc/gkid': id }), id)
    assert.equal(groupKeyIdOf({ 'foc/gkid': id.toUpperCase().replace('0X', '0x') }), id)
    assert.equal(groupKeyIdOf({ 'foc/kc': kc }), undefined)
    assert.equal(groupKeyIdOf({}), undefined)
  })

  it('returns undefined for a keysmith 0.1.0 data set, so a lookup skips it', () => {
    assert.equal(groupKeyIdOf({ 'foc/ks': id, 'foc/kc': 'v1.00112233445566778899aabbccddeeff' }), undefined)
  })

  it('refuses metadata that is not an object, clearly', () => {
    assert.throws(() => groupKeyIdOf(null as never), /Data set metadata must be an object, got null/)
    assert.throws(() => groupKeyIdOf(undefined as never), /Data set metadata must be an object, got undefined/)
  })

  it('refuses malformed or non-string values', () => {
    assert.throws(() => groupKeyIdOf({ 'foc/gkid': '0xzz' }), /group key id is 16 bytes/)
    assert.throws(() => groupKeyIdOf({ 'foc/gkid': null } as never), /must be a string, got null/)
  })

  it('reads a null-prototype object', () => {
    const m = Object.assign(Object.create(null), { 'foc/gkid': id })
    assert.equal(groupKeyIdOf(m), id)
    assert.equal(groupKeyIdOf(Object.create(null)), undefined)
  })

  it('writes foc/gkid and the commitment, canonical, and refuses a bad commitment', () => {
    const upper = { owner: ref.owner, groupKeyId: id.toUpperCase().replace('0X', '0x') as Hex }
    assert.deepStrictEqual(dataSetMetadata(upper, kc), { 'foc/gkid': id, [COMMITMENT_KEY]: kc })
    assert.deepStrictEqual(Object.keys(dataSetMetadata(ref, kc)), ['foc/gkid', 'foc/kc'])
    assert.throws(() => dataSetMetadata(ref, 'v2.00'), /Not a group key commitment in format v2/)
    assert.throws(() => dataSetMetadata(ref, kc.toUpperCase()), /Not a group key commitment in format v2/)
    assert.throws(() => dataSetMetadata(ref, 'v1.00112233445566778899aabbccddeeff'), /format 1\) data is not supported/)
    assert.throws(() => dataSetMetadata({ ...ref, groupKeyId: '0xzz' as Hex }, kc), /group key id is 16 bytes/)
  })

  it('round-trips', () => {
    const upper = { owner: ref.owner, groupKeyId: id.toUpperCase().replace('0X', '0x') as Hex }
    assert.equal(groupKeyIdOf(dataSetMetadata(upper, kc)), groupKeyId(upper.groupKeyId))
  })
})

describe('piece salt labels', () => {
  const written = pieceMetadata(ref, { salt: newSalt(), group: 'team' })
  const groupKey = new Uint8Array(32).fill(7)

  it('are exactly 16 bytes of hex, on read as on write', () => {
    for (const salt of ['0xab', `0x${'ab'.repeat(17)}`, 5, undefined]) {
      const bent = { ...written, 'foc/salt': salt } as never
      assert.throws(() => readPieceMetadata(bent), /piece salt/, `readPieceMetadata ${salt}`)
      assert.throws(() => keyForEnvelope(groupKey, bent), /piece salt/, `keyForEnvelope ${salt}`)
      assert.throws(() => pieceNode(bent), /piece salt/, `pieceNode ${salt}`)
    }
    assert.throws(
      () => readPieceMetadata({ ...written, 'foc/salt': '0xab' }),
      /16 random bytes, from newSalt\(\); got 1/
    )
    assert.equal(
      readPieceMetadata({ ...written, 'foc/salt': written['foc/salt'].toUpperCase().replace('0X', '0x') }).salt,
      written['foc/salt']
    )
  })
})

describe('labels are own properties', () => {
  const written = pieceMetadata(ref, { salt: newSalt() })
  const { 'foc/own': _own, ...ungated } = written

  it('ignore what an object only inherits', () => {
    const inherited = Object.create({ 'foc/group': 'a' }) as Record<string, unknown>
    Object.assign(inherited, ungated)
    assert.equal(readPieceMetadata(inherited).group, undefined)
    // A label that is only inherited is missing
    const { 'foc/gkid': _id, ...noGkid } = ungated
    const noId = Object.assign(Object.create({ 'foc/gkid': ref.groupKeyId }), noGkid)
    assert.throws(() => readPieceMetadata(noId), /group key id must be a string/)
    const onlyInherited = Object.create(written) as Record<string, unknown>
    assert.throws(
      () => readPieceMetadata(onlyInherited),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported piece label version/.test(err.message) &&
        err.value === undefined
    )
    assert.equal(groupKeyIdOf(Object.create({ 'foc/gkid': ref.groupKeyId })), undefined)
    assert.throws(() => pieceNode(Object.create(written)), /piece salt/)
  })

  it('are not changed by a polluted Object.prototype', () => {
    const polluted = Object.prototype as Record<string, unknown>
    try {
      polluted['foc/group'] = 'admin'
      polluted['foc/own'] = '0x00000000000000000000000000000000000000ff'
      polluted['foc/gkid'] = '0xffeeddccbbaa99887766554433221100'
      polluted['foc/v'] = 3
      const view = readPieceMetadata(ungated)
      assert.equal(view.group, undefined)
      assert.equal(view.owner, undefined)
      assert.equal(view.groupKeyId, ref.groupKeyId)
      assert.deepStrictEqual(keyForEnvelope(new Uint8Array(32), ungated), keyForEnvelope(new Uint8Array(32), ungated))
      assert.equal(groupKeyIdOf({}), undefined)
      assert.equal(groupLabelOf(ungated), undefined)
      assert.equal(labelsGroupKeyId(ungated, { lenient: false }), ref.groupKeyId)
    } finally {
      delete polluted['foc/group']
      delete polluted['foc/own']
      delete polluted['foc/gkid']
      delete polluted['foc/v']
    }
  })

  it('still read a null-prototype object, as FEE returns', () => {
    const bare = Object.assign(Object.create(null), written)
    assert.deepStrictEqual(readPieceMetadata(bare), readPieceMetadata(written))
    assert.equal(keyForEnvelope(new Uint8Array(32), bare).length, 32)
  })
})

describe('KeysmithError codes and non-echoing messages in derive', () => {
  it('uses bad-group for invalid group names and omits the refused value from message', () => {
    for (const bad of [' private-folder ', 'private/folder', 'private\ud800folder', 'Private', '']) {
      assert.throws(
        () => groupName(bad),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.name === 'KeysmithError' &&
          err.code === 'bad-group' &&
          err.value === bad &&
          !Object.keys(err).includes('value') &&
          !JSON.stringify(err).includes('private') &&
          (bad === '' || !err.message.includes('private'))
      )
    }
  })

  it('omits refused salts, nodes, and group key ids from message while keeping them on value', () => {
    const secretLike = 'super-secret-value-xyz'
    assert.throws(
      () => groupKeyId(secretLike),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === secretLike &&
        !err.message.includes(secretLike)
    )
    assert.throws(
      () => nodeKind(`unknown:${secretLike}`),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === `unknown:${secretLike}` &&
        !err.message.includes(secretLike)
    )
    assert.throws(
      () => nodeKind('piece:0xab'),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === 'piece:0xab' &&
        !err.message.includes('0xab')
    )
    assert.throws(
      () => pieceKey(new Uint8Array(32), secretLike as Hex),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === secretLike &&
        !err.message.includes(secretLike)
    )
  })

  it('distinguishes piece-mismatch from not-covered in keyForEnvelope and writeTarget', async () => {
    const groupKey = await groupKeyOf(account, ref)
    const pieceA = pieceMetadata(ref, { salt: newSalt(), group: 'private-team/alpha' })
    const pieceB = pieceMetadata(ref, { salt: newSalt(), group: 'private-team/beta' })
    const keyA = keyForEnvelope(groupKey, pieceA)
    assert.throws(
      () => keyForEnvelope(keyA, pieceB, { piece: pieceA['foc/salt'] }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'piece-mismatch' &&
        err.value === pieceB['foc/salt'] &&
        !err.message.includes(pieceB['foc/salt'])
    )
    const alphaKey = keyForGroup(groupKey, 'private-team/alpha')
    assert.throws(
      () => keyForEnvelope(alphaKey, pieceB, { group: 'private-team/alpha' }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'not-covered' &&
        err.value === 'private-team/beta' &&
        !err.message.includes('private-team')
    )
    const pieceGrant = grantDescriptor(ref, `piece:${pieceA['foc/salt']}`)
    assert.throws(
      () => writeTarget(pieceGrant, keyA),
      (err: unknown) => err instanceof KeysmithError && err.code === 'not-covered'
    )
  })

  it('uses invalid-signature for bad signatures in lowSrs without leaking signature bytes', () => {
    const fakeSecretSig = `0x${'ab'.repeat(10)}` as Hex
    assert.throws(
      () => lowSrs(fakeSecretSig),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'invalid-signature' &&
        err.value === undefined &&
        !err.message.includes('abab')
    )
    assert.throws(
      () => lowSrs('not-hex' as Hex),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'invalid-signature' &&
        err.value === undefined &&
        !err.message.includes('not-hex')
    )
  })
})

describe('key buffer cleanup', () => {
  type ZeroedRecord = { buffer: Uint8Array; before: Uint8Array }

  async function recordZeroed<T>(
    fn: () => Promise<T> | T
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
    zeroed.find((entry) => entry.before.length === expected.length && bytesToHex(entry.before) === bytesToHex(expected))

  it('zeroes rs on both success and error paths, and zeroes groupKey on commitment mismatch', async () => {
    const sig = await account.signTypedData({
      domain: DOMAIN,
      types: {
        GroupKey: [
          { name: 'owner', type: 'address' },
          { name: 'groupKeyId', type: 'bytes16' },
        ],
      },
      primaryType: 'GroupKey',
      message: groupKeyMessage(ref),
    })
    const expectedRs = lowSrs(sig)
    const { groupKey: expectedGroupKey } = await deriveGroupKey(account, ref)

    // Success path: rs is zeroed, returned groupKey stays intact
    const ok = await recordZeroed(() => deriveGroupKey(account, ref))
    assert.equal(ok.error, undefined)
    assert.ok(ok.value)
    assert.deepStrictEqual(ok.value.groupKey, expectedGroupKey, 'returned groupKey must retain its bytes')
    assert.equal(findZeroed(ok.zeroed, expectedGroupKey), undefined, 'returned groupKey must not be zeroed')
    const okRs = findZeroed(ok.zeroed, expectedRs)
    assert.ok(okRs, 'rs must be zeroed on success')
    assert.deepStrictEqual(okRs.buffer, new Uint8Array(64))

    // Commitment mismatch: both rs and discarded groupKey are zeroed
    const other = await deriveGroupKey(account, { ...ref, groupKeyId: newGroupKeyId() })
    const mismatch = await recordZeroed(() => deriveGroupKey(account, ref, { commitment: other.commitment }))
    assert.match(String(mismatch.error), /does not match the recorded commitment/)
    const mismatchRs = findZeroed(mismatch.zeroed, expectedRs)
    assert.ok(mismatchRs, 'rs must be zeroed on commitment mismatch')
    assert.deepStrictEqual(mismatchRs.buffer, new Uint8Array(64))
    const mismatchKey = findZeroed(mismatch.zeroed, expectedGroupKey)
    assert.ok(mismatchKey, 'discarded groupKey must be zeroed on commitment mismatch')
    assert.deepStrictEqual(mismatchKey.buffer, new Uint8Array(32))

    // Wrong signer: rs is zeroed before rethrowing
    const stranger = privateKeyToAccount(generatePrivateKey())
    const strangerSig = await stranger.signTypedData({
      domain: DOMAIN,
      types: {
        GroupKey: [
          { name: 'owner', type: 'address' },
          { name: 'groupKeyId', type: 'bytes16' },
        ],
      },
      primaryType: 'GroupKey',
      message: groupKeyMessage(ref),
    })
    const strangerRs = lowSrs(strangerSig)
    const wrongSigner = await recordZeroed(() => deriveGroupKey(stranger, ref))
    assert.match(String(wrongSigner.error), /not from the group key owner/)
    const wrongSignerRs = findZeroed(wrongSigner.zeroed, strangerRs)
    assert.ok(wrongSignerRs, 'rs must be zeroed when signer verification fails')
    assert.deepStrictEqual(wrongSignerRs.buffer, new Uint8Array(64))
  })

  it('zeroes intermediate group keys while walking paths in keyForGroup and keyForEnvelope', async () => {
    const { groupKey } = await deriveGroupKey(account, ref)
    const originalGroupKey = groupKey.slice()
    const keyA = keyForGroup(groupKey, 'a')
    const keyAB = keyForGroup(groupKey, 'a/b')
    const keyABC = keyForGroup(groupKey, 'a/b/c')

    const walked = await recordZeroed(() => keyForGroup(groupKey, 'a/b/c'))
    assert.equal(walked.error, undefined)
    assert.ok(walked.value)
    assert.deepStrictEqual(walked.value, keyABC, 'returned leaf group key must stay intact')
    assert.equal(findZeroed(walked.zeroed, keyABC), undefined)
    assert.deepStrictEqual(groupKey, originalGroupKey, 'caller groupKey must stay intact')
    const zA = findZeroed(walked.zeroed, keyA)
    const zAB = findZeroed(walked.zeroed, keyAB)
    assert.ok(zA, 'intermediate key "a" must be zeroed')
    assert.deepStrictEqual(zA.buffer, new Uint8Array(32))
    assert.ok(zAB, 'intermediate key "a/b" must be zeroed')
    assert.deepStrictEqual(zAB.buffer, new Uint8Array(32))

    const meta = pieceMetadata(ref, { salt: newSalt(), group: 'a/b' })
    const expectedPieceKey = keyForEnvelope(groupKey, meta)
    const env = await recordZeroed(() => keyForEnvelope(groupKey, meta))
    assert.equal(env.error, undefined)
    assert.ok(env.value)
    assert.deepStrictEqual(env.value, expectedPieceKey, 'returned piece key must stay intact')
    assert.equal(findZeroed(env.zeroed, expectedPieceKey), undefined)
    assert.deepStrictEqual(groupKey, originalGroupKey, 'caller groupKey must stay intact')
    const envA = findZeroed(env.zeroed, keyA)
    const envAB = findZeroed(env.zeroed, keyAB)
    assert.ok(envA, 'intermediate key "a" must be zeroed in keyForEnvelope')
    assert.deepStrictEqual(envA.buffer, new Uint8Array(32))
    assert.ok(envAB, 'walked group key "a/b" must be zeroed in keyForEnvelope')
    assert.deepStrictEqual(envAB.buffer, new Uint8Array(32))
  })

  it('returns independent key copies from writeTarget and piece keyForEnvelope, even for shared-slice buffers', async () => {
    const { groupKey } = await deriveGroupKey(account, ref)
    const originalGroupKey = groupKey.slice()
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

    const bufGroupKey = makeSharedSliceKey(originalGroupKey)
    const target = writeTarget(grantDescriptor(ref, 'groupKey'), bufGroupKey)
    assert.notEqual(target.key, bufGroupKey)
    target.key.fill(0)
    assert.equal(
      bytesToHex(bufGroupKey),
      bytesToHex(originalGroupKey),
      'zeroing writeTarget.key must not wipe caller key'
    )

    const meta = pieceMetadata(ref, { salt: newSalt(), group: 'a' })
    const expectedPieceKey = keyForEnvelope(originalGroupKey, meta)
    const bufPieceKey = makeSharedSliceKey(expectedPieceKey)
    const openedPieceKey = keyForEnvelope(bufPieceKey, meta, { piece: meta['foc/salt'] })
    assert.notEqual(openedPieceKey, bufPieceKey)
    openedPieceKey.fill(0)
    assert.equal(bytesToHex(bufPieceKey), bytesToHex(expectedPieceKey), 'zeroing piece key must not wipe caller key')
  })

  it('refuses invalid owner before prompting wallet in deriveGroupKey, and rejects non-Uint8Array keys with KeysmithError', async () => {
    let prompts = 0
    const spy = {
      signTypedData: async (args: Parameters<typeof account.signTypedData>[0]) => {
        prompts++
        return account.signTypedData(args)
      },
    }
    const secretKey = generatePrivateKey()
    await assert.rejects(
      deriveGroupKey(spy, { owner: secretKey as Address, groupKeyId: ref.groupKeyId }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        !('value' in err) &&
        !JSON.stringify(err).includes(secretKey)
    )
    assert.equal(prompts, 0, 'invalid owner must fail before any wallet prompt')

    assert.throws(
      () => grantDescriptor({ owner: secretKey as Address, groupKeyId: ref.groupKeyId }, 'groupKey'),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.value === undefined
    )
    assert.throws(
      () => writeTarget(grantDescriptor(ref, 'groupKey'), 'x'.repeat(32) as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.throws(
      () => keyForEnvelope('x'.repeat(32) as never, pieceMetadata(ref, { salt: newSalt() })),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Bad mixed-case EIP-55 checksum in ref.owner fails with KeysmithError before prompting wallet
    const flipped =
      account.address.slice(0, 2) +
      [...account.address.slice(2)]
        .map((c) => (c >= 'a' && c <= 'f' ? c.toUpperCase() : c >= 'A' && c <= 'F' ? c.toLowerCase() : c))
        .join('')
    await assert.rejects(
      deriveGroupKey(spy, { owner: flipped as Address, groupKeyId: ref.groupKeyId }),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === undefined &&
        !err.message.includes(flipped)
    )
    assert.equal(prompts, 0, 'bad-checksum owner must fail before any wallet prompt')

    // Detached (transferred) and wrong-length keys are refused everywhere
    const { groupKey } = await deriveGroupKey(account, ref)
    const detached = new Uint8Array(groupKey)
    structuredClone(detached, { transfer: [detached.buffer] })
    assert.equal(detached.length, 0)
    const meta = pieceMetadata(ref, { salt: newSalt(), group: 'a' })
    for (const badKey of [detached, new Uint8Array(0), new Uint8Array(16)]) {
      assert.throws(
        () => keyForEnvelope(badKey, meta),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
      assert.throws(
        () => keyForGroup(badKey, 'a'),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
      assert.throws(
        () => pieceKey(badKey, meta['foc/salt']),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
      assert.throws(
        () => commitment(badKey),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
      assert.throws(
        () => writeTarget(grantDescriptor(ref, 'groupKey'), badKey),
        (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
      )
    }

    // Non-object ref / bad owner in grantDescriptor, pieceMetadata, and keyForEnvelope throw KeysmithError
    assert.throws(
      () => grantDescriptor(null as never, 'groupKey'),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.throws(
      () => pieceMetadata({ owner: 'nope' as Address, groupKeyId: ref.groupKeyId }, { salt: newSalt() }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.throws(
      () =>
        keyForEnvelope(groupKey, meta, {
          v: 2,
          node: 'groupKey',
          owner: 123 as never,
          groupKeyId: ref.groupKeyId,
        }),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Invalid holder (string, null, empty object) in keyForEnvelope/keyResolver throws KeysmithError without echoing (R5-04)
    const secretNode = 'group:secret-team'
    for (const badHolder of [secretNode, null, {}]) {
      assert.throws(
        () => keyForEnvelope(groupKey, meta, badHolder as never),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          !('value' in err) &&
          !err.message.includes(secretNode)
      )
      assert.throws(
        () => keyResolver(groupKey, badHolder as never)({ appMetadata: meta }),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          !('value' in err) &&
          !err.message.includes(secretNode)
      )
    }

    // Null descriptor in holdingOf and writeTarget throws KeysmithError('malformed') (R5-07)
    assert.throws(
      () => holdingOf(null as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    assert.throws(
      () => writeTarget(null as never, groupKey),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )

    // Cross-realm Uint8Array works across key derivation APIs (Node vm or browser iframe)
    let foreignKey: Uint8Array | undefined
    if (typeof globalThis.document === 'undefined') {
      const vmModName = `${'node:'}vm`
      const vm = (await import(vmModName)) as { runInNewContext: (code: string) => (src: Uint8Array) => Uint8Array }
      foreignKey = vm.runInNewContext('(src) => new Uint8Array(src)')(groupKey)
    } else {
      const iframe = globalThis.document.createElement('iframe')
      globalThis.document.body.appendChild(iframe)
      try {
        const ForeignU8 = (iframe.contentWindow as unknown as { Uint8Array: typeof Uint8Array }).Uint8Array
        foreignKey = new ForeignU8(groupKey)
      } finally {
        iframe.remove()
      }
    }
    assert.ok(foreignKey && !(foreignKey instanceof Uint8Array), 'fixture must be a foreign-realm Uint8Array')
    assert.equal(commitment(foreignKey), commitment(groupKey))
    assert.deepStrictEqual(keyForGroup(foreignKey, 'a'), keyForGroup(groupKey, 'a'))
    assert.deepStrictEqual(keyForEnvelope(foreignKey, meta), keyForEnvelope(groupKey, meta))
    assert.deepStrictEqual(writeTarget(grantDescriptor(ref, 'groupKey'), foreignKey).key, groupKey)
  })
})

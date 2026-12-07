import { secp256k1 } from '@noble/curves/secp256k1.js'
import assert from 'assert'
import { decode, encode } from 'cborg'
import { bytesToHex, hexToBytes } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  deriveGroupKey,
  grantDescriptor,
  holdingOf,
  keyForEnvelope,
  keyForGroup,
  newSalt,
  pieceMetadata,
} from '../src/derive.ts'
import { KeysmithError, type KeysmithErrorCode } from '../src/errors.ts'
import type { Grant, GroupKeyRef } from '../src/types.ts'
import { decodeGrant, encodeGrant, publicKeyOf, unwrapWith, wrapTo } from '../src/wrap.ts'

const account = privateKeyToAccount(generatePrivateKey())
const ref: GroupKeyRef = { owner: account.address, groupKeyId: '0x00112233445566778899aabbccddeeff' }
const descriptor = grantDescriptor(ref, 'groupKey')
const groupKeyOf = async () => (await deriveGroupKey(account, ref)).groupKey

describe('publicKeyOf', () => {
  it('is a derived key-agreement key, not the signing key', () => {
    const k = generatePrivateKey()
    assert.notEqual(publicKeyOf(k), bytesToHex(secp256k1.getPublicKey(hexToBytes(k), false)))
    assert.equal(publicKeyOf(k), publicKeyOf(k))
  })
})

describe('wrapTo / unwrapWith', () => {
  it('round-trips a group key to the named recipient, as bytes', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), groupKey, descriptor)
    assert.equal(grant.v, 2)
    const bytes = encodeGrant(grant)
    assert.ok(bytes.length < 200, `${bytes.length} bytes`)
    assert.deepStrictEqual(await unwrapWith(recipient, bytes), groupKey)
    assert.deepStrictEqual(decodeGrant(bytes), grant)
  })

  it('accepts a compressed recipient key', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const compressed = bytesToHex(secp256k1.Point.fromBytes(hexToBytes(publicKeyOf(recipient))).toBytes(true))
    assert.deepStrictEqual(await unwrapWith(recipient, await wrapTo(compressed, groupKey, descriptor)), groupKey)
  })

  it('tells a stranger nothing', async () => {
    const grant = await wrapTo(publicKeyOf(generatePrivateKey()), await groupKeyOf(), descriptor)
    await assert.rejects(unwrapWith(generatePrivateKey(), grant))
  })

  it('refuses a grant relabelled as another node, group key or owner', async () => {
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor)
    await assert.rejects(unwrapWith(recipient, { ...grant, node: 'group:super-secret' }))
    await assert.rejects(unwrapWith(recipient, { ...grant, groupKeyId: '0xffeeddccbbaa99887766554433221100' }))
    await assert.rejects(unwrapWith(recipient, { ...grant, owner: '0x00000000000000000000000000000000000000ff' }))
  })

  it('opens a grant whose relay mangled the spelling of every field', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const financeKey = keyForGroup(groupKey, 'finance')
    const grant = await wrapTo(publicKeyOf(recipient), financeKey, grantDescriptor(ref, 'group:finance'))
    const mangled = {
      ...grant,
      owner: grant.owner.toUpperCase().replace('0X', '0x'),
      groupKeyId: grant.groupKeyId.toUpperCase().replace('0X', '0x'),
    }
    assert.deepStrictEqual(await unwrapWith(recipient, mangled as never), financeKey)
    // A group name has one spelling: a relay cannot respell it
    await assert.rejects(unwrapWith(recipient, { ...mangled, node: 'group:Finance' } as never), { code: 'bad-group' })
  })

  it('treats fields outside the descriptor as informational', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), groupKey, descriptor)
    const carried: Grant = { ...grant, ...{ dataSetId: '7', note: 'replica on SP 2' } }
    assert.deepStrictEqual(await unwrapWith(recipient, carried), groupKey)
  })

  it("carries a group's key, and holdingOf reads the level back", async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const agentMemoryKey = keyForGroup(groupKey, 'agent-memory')
    const grant = await wrapTo(publicKeyOf(recipient), agentMemoryKey, grantDescriptor(ref, 'group:agent-memory'))
    assert.deepStrictEqual(await unwrapWith(recipient, grant), agentMemoryKey)
    assert.deepStrictEqual(holdingOf(grant), { group: 'agent-memory' })
  })

  it('carries one piece key, and opens only that piece', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const metadata = pieceMetadata(ref, { salt: newSalt(), group: 'agent-memory' })
    const key = keyForEnvelope(groupKey, metadata)
    const grant = await wrapTo(publicKeyOf(recipient), key, grantDescriptor(ref, `piece:${metadata['foc/salt']}`))
    const delivered = decodeGrant(encodeGrant({ ...grant, pieceCid: 'bafk…' }))
    assert.equal(delivered.pieceCid, 'bafk…', 'informational fields travel with the bytes')
    const node = await unwrapWith(recipient, delivered)
    assert.deepStrictEqual(keyForEnvelope(node, metadata, holdingOf(delivered)), key)
    await assert.rejects(unwrapWith(recipient, { ...grant, node: `piece:${newSalt()}` }), 'relabelled to another piece')
  })

  it('rejects grants it does not understand', async () => {
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor)
    await assert.rejects(
      unwrapWith(recipient, { ...grant, alg: 'RSA-OAEP' } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported grant algorithm/.test(err.message) &&
        !err.message.includes('RSA-OAEP') &&
        err.value === 'RSA-OAEP'
    )
    await assert.rejects(
      unwrapWith(recipient, { ...grant, v: 3 } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported grant version/.test(err.message) &&
        !err.message.includes('3') &&
        err.value === 3
    )
    await assert.rejects(
      unwrapWith(recipient, { ...grant, v: 1 } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'format-1' &&
        /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message) &&
        err.value === 1
    )
    const { groupKeyId: _dropped, ...withoutGroupKey } = grant
    await assert.rejects(
      unwrapWith(recipient, withoutGroupKey as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
  })

  it('refuses a malformed grant clearly, before any decryption', async () => {
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor)
    await assert.rejects(
      unwrapWith(recipient, null as never),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'malformed' && /A grant must be an object/.test(err.message)
    )
    await assert.rejects(
      unwrapWith(recipient, 'a grant' as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /A grant must be an object/.test(err.message) &&
        !err.message.includes('a grant') &&
        err.value === 'a grant'
    )
    const malformed = [
      [{ owner: 7 }, /owner must be an address/, undefined],
      [{ owner: 'alice' }, /owner must be an address/, undefined],
      [{ node: null }, /grant node must be a string/, null],
      [{ groupKeyId: 5 }, /group key id must be a string/, 5],
      [{ epk: undefined }, /epk must be a string/, undefined],
      [{ epk: 'hello' }, /epk must be 65 bytes of hex/, 'hello'],
      [{ epk: `0x02${grant.epk.slice(4, 68)}` }, /epk must be 65 bytes of hex/, `0x02${grant.epk.slice(4, 68)}`],
      [{ epk: `0x04${'11'.repeat(64)}` }, /not on curve/, `0x04${'11'.repeat(64)}`],
      [{ iv: `0x${'00'.repeat(16)}` }, /iv must be 12 bytes of hex/, `0x${'00'.repeat(16)}`],
      [{ ct: `0x${'00'.repeat(15)}` }, /ct must be 48 bytes of hex/, `0x${'00'.repeat(15)}`],
    ] as const
    for (const [fields, error, expectedValue] of malformed) {
      await assert.rejects(
        unwrapWith(recipient, { ...grant, ...fields } as never),
        (err: unknown) =>
          err instanceof KeysmithError &&
          err.code === 'malformed' &&
          error.test(err.message) &&
          err.value === expectedValue &&
          (typeof expectedValue !== 'string' || !err.message.includes(expectedValue)),
        JSON.stringify(fields)
      )
    }
  })

  it('authenticates none of the informational fields carried in the bytes', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), groupKey, descriptor)
    const relabelled = { ...decodeGrant(encodeGrant({ ...grant, dataSetId: '7' })), dataSetId: '8' }
    assert.deepStrictEqual(await unwrapWith(recipient, encodeGrant(relabelled)), groupKey)
  })

  it('writes a float16 subnormal informational value in its shortest form, and refuses the longer one', async () => {
    // cborg 7 writes every float16 subnormal as a 3-byte f9 item. cborg 6 (keysmith <= 0.2) wrote the ones
    // that are not powers of two, such as 3 * 2^-24, as a 5-byte f32. decodeGrant only accepts the bytes the
    // current encoder writes, so a grant carrying such a value written before the upgrade no longer opens,
    // and one written now does not open on a reader still on cborg 6.
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const grant = { ...(await wrapTo(publicKeyOf(recipient), groupKey, descriptor)), weight: 3 * 2 ** -24 }
    const bytes = encodeGrant(grant)
    assert.equal(bytesToHex(bytes.subarray(-3)), '0xf90003', 'the informational value is the last field')
    assert.deepStrictEqual(decodeGrant(bytes), grant)
    assert.deepStrictEqual(await unwrapWith(recipient, bytes), groupKey)

    const cborg6 = new Uint8Array([...bytes.subarray(0, -3), 0xfa, 0x34, 0x40, 0x00, 0x00])
    assert.deepStrictEqual(decode(cborg6, { useMaps: true }), decode(bytes, { useMaps: true }), 'the same value')
    assert.throws(() => decodeGrant(cborg6), /Not a grant: the bytes are not canonical CBOR/)
    await assert.rejects(unwrapWith(recipient, cborg6), /Not a grant: the bytes are not canonical CBOR/)
  })

  it('refuses bytes that are not one canonical version 2 grant', async () => {
    const recipient = generatePrivateKey()
    const bytes = encodeGrant(await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor))
    const fields = decode(bytes, { useMaps: true }) as Map<number | string, unknown>
    const reencoded = (change: (m: Map<number | string, unknown>) => void) => {
      const m = new Map(fields)
      change(m)
      return encode(m)
    }
    const refused: readonly [Uint8Array, RegExp, KeysmithErrorCode][] = [
      [new Uint8Array(), /not canonical CBOR/, 'malformed'],
      [new Uint8Array([...bytes, 0]), /not canonical CBOR/, 'malformed'],
      [new Uint8Array([0xa2, 0x00, 0x01, 0x00, 0x01]), /not canonical CBOR/, 'malformed'], // the same key twice
      [new Uint8Array([0xbf, ...bytes.slice(1), 0xff]), /not canonical CBOR/, 'malformed'], // indefinite length
      [new Uint8Array([0xc0, ...bytes]), /not canonical CBOR/, 'malformed'], // tagged
      [encode([1, 2]), /expected a CBOR map/, 'malformed'],
      [reencoded((m) => m.set(7, 1)), /unknown field/, 'malformed'],
      [reencoded((m) => m.set(0, 3)), /Unsupported grant version/, 'malformed'],
      [reencoded((m) => m.delete(0)), /Unsupported grant version/, 'malformed'], // decoded bytes require v 2
      [reencoded((m) => m.set(0, 1)), /keysmith 0\.1\.0 \(format 1\) data is not supported/, 'format-1'],
      [reencoded((m) => m.set(2, account.address)), /owner must be 20 bytes/, 'malformed'],
      [reencoded((m) => m.set(6, (m.get(6) as Uint8Array).slice(1))), /ct must be 48 bytes/, 'malformed'],
      [reencoded((m) => m.delete(1)), /grant node must be a string/, 'malformed'],
    ]
    for (const [input, error, code] of refused) {
      const check = (err: unknown) => err instanceof KeysmithError && err.code === code && error.test(err.message)
      assert.throws(() => decodeGrant(input), check)
      await assert.rejects(unwrapWith(recipient, input), check)
    }
    assert.throws(
      () => decodeGrant(reencoded((m) => m.set(7, 1))),
      (err: unknown) =>
        err instanceof KeysmithError && err.code === 'malformed' && err.value === 7 && !err.message.includes('7')
    )
    assert.throws(
      () => decodeGrant(new Uint8Array()),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.cause instanceof Error
    )
  })

  it('refuses a grant that decodes but is not what encodeGrant writes: a float v, or keys out of order', async () => {
    const recipient = generatePrivateKey()
    const bytes = encodeGrant(await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor))
    const fields = [...(decode(bytes, { useMaps: true }) as Map<number | string, unknown>)]
    // Seven pairs, then key 0 and `v` 2 as one byte
    assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xa7, 0x00, 0x02])
    const withV = (v: number[]) => new Uint8Array([0xa7, 0x00, ...v, ...bytes.subarray(3)])
    const reordered = new Uint8Array([0xa7, ...fields.reverse().flatMap(([k, v]) => [...encode(k), ...encode(v)])])
    const refused = [
      ['half float v', withV([0xf9, 0x40, 0x00])],
      ['double v', withV([0xfb, 0x40, 0, 0, 0, 0, 0, 0, 0])],
      ['keys reordered', reordered],
    ] as const
    for (const [name, input] of refused) {
      assert.throws(() => decodeGrant(input), /Not a grant: the bytes are not canonical CBOR/, name)
      await assert.rejects(unwrapWith(recipient, input), /Not a grant: the bytes are not canonical CBOR/, name)
    }
    assert.deepStrictEqual(await unwrapWith(recipient, bytes), await groupKeyOf(), 'the canonical bytes still open')
  })

  it('refuses a grant whose node is not canonical at decode time, without echoing it', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const financeKey = keyForGroup(groupKey, 'finance')
    const grant = await wrapTo(publicKeyOf(recipient), financeKey, grantDescriptor(ref, 'group:finance'))
    const bytes = encodeGrant(grant)
    const fields = decode(bytes, { useMaps: true }) as Map<number | string, unknown>
    const withNode = (node: string) => {
      const m = new Map(fields)
      m.set(1, node)
      return encode(m)
    }
    const refused = [
      ['invalid piece salt', 'piece:not-a-salt'],
      ['uppercase piece salt', `piece:${newSalt().toUpperCase().replace('0X', '0x')}`],
      ['unrecognised node', 'keyspace'],
    ] as const
    for (const [name, badNode] of refused) {
      const input = withNode(badNode)
      const isNonCanonical = (err: unknown) => {
        assert.ok(err instanceof KeysmithError, name)
        assert.equal(err.code, 'malformed', name)
        assert.equal(err.value, badNode, name)
        assert.match(err.message, /Not a grant: its node is not canonical/, name)
        assert.ok(!err.message.includes(badNode), `${name}: error must not echo the bad node`)
        return true
      }
      assert.throws(() => decodeGrant(input), isNonCanonical, name)
      await assert.rejects(unwrapWith(recipient, input), isNonCanonical, name)
    }

    // A group out of policy keeps its own code, so the caller can say what is wrong
    for (const badNode of ['group:cafe\u0301', 'group:Finance', `group:${'a'.repeat(33)}`, 'group:a/b/c/d/e/f/g/h/i']) {
      const isBadGroup = (err: unknown) => {
        assert.ok(err instanceof KeysmithError, badNode)
        assert.equal(err.code, 'bad-group', badNode)
        assert.ok(!err.message.includes(badNode.slice('group:'.length)), `${badNode}: error must not echo the group`)
        return true
      }
      assert.throws(() => decodeGrant(withNode(badNode)), isBadGroup)
      await assert.rejects(unwrapWith(recipient, withNode(badNode)), isBadGroup)
    }

    const decoded = decodeGrant(bytes)
    assert.deepStrictEqual(decoded, grant)
    assert.deepStrictEqual(await unwrapWith(recipient, decoded), financeKey)
    await assert.rejects(unwrapWith(generatePrivateKey(), decoded), /does not open with this key/)
  })

  it('says plainly when a well-formed grant does not open', async () => {
    const recipient = generatePrivateKey()
    const grant = await wrapTo(publicKeyOf(recipient), await groupKeyOf(), descriptor)
    const isUnwrapFailed = (err: unknown) =>
      err instanceof KeysmithError &&
      err.code === 'unwrap-failed' &&
      /does not open with this key/.test(err.message) &&
      err.cause !== undefined
    await assert.rejects(unwrapWith(generatePrivateKey(), grant), isUnwrapFailed, 'a stranger')
    const otherOwner = privateKeyToAccount(generatePrivateKey()).address
    await assert.rejects(unwrapWith(recipient, { ...grant, owner: otherOwner }), isUnwrapFailed, 'relabelled')
  })

  it('wraps only a version it writes, and carries exactly the canonical descriptor', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    await assert.rejects(
      wrapTo(publicKeyOf(recipient), groupKey, { ...descriptor, v: 3 } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /Unsupported grant version/.test(err.message) &&
        err.value === 3
    )
    await assert.rejects(
      wrapTo(publicKeyOf(recipient), groupKey, { ...descriptor, v: 1 } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'format-1' &&
        /keysmith 0\.1\.0 \(format 1\) data is not supported/.test(err.message)
    )
    const handBuilt = {
      v: 2,
      node: 'group:finance',
      owner: account.address,
      groupKeyId: ref.groupKeyId.toUpperCase().replace('0X', '0x'),
      dataSetId: '7',
    }
    const grant = await wrapTo(publicKeyOf(recipient), keyForGroup(groupKey, 'finance'), handBuilt as never)
    const { alg: _a, epk: _e, iv: _i, ct: _c, ...carried } = grant
    assert.deepStrictEqual(carried, grantDescriptor(ref, 'group:finance'), 'canonical, and nothing extra')
  })

  it('refuses something that is not a private key where one is needed, without leaking the value', async () => {
    const grant = await wrapTo(publicKeyOf(generatePrivateKey()), await groupKeyOf(), descriptor)
    const badKey = `0x${'ff'.repeat(32)}` as const
    const isBadKey = (err: unknown) =>
      err instanceof KeysmithError &&
      err.code === 'malformed' &&
      /32-byte secp256k1 private key/.test(err.message) &&
      !err.message.includes(badKey) &&
      err.value === undefined
    assert.throws(() => publicKeyOf(account.address), isBadKey, 'an address')
    assert.throws(() => publicKeyOf(`0x${'00'.repeat(32)}`), isBadKey, 'zero')
    assert.throws(() => publicKeyOf(badKey), isBadKey, 'above the order')
    assert.throws(() => publicKeyOf('not-a-key' as never), isBadKey, 'non-hex')
    await assert.rejects(unwrapWith(account.address, grant), isBadKey)
  })

  it('only wraps a 32-byte node key and a valid recipient public key', async () => {
    await assert.rejects(
      wrapTo(publicKeyOf(generatePrivateKey()), new Uint8Array(16), descriptor),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /32-byte node key/.test(err.message) &&
        err.value === undefined
    )
    // Non-Uint8Array key fails with KeysmithError('malformed')
    await assert.rejects(
      wrapTo(publicKeyOf(generatePrivateKey()), 'x'.repeat(32) as never, descriptor),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
    // Mis-passed private key fails with expected point length and never leaks on message, value, or JSON
    const secretKey = generatePrivateKey()
    await assert.rejects(
      wrapTo(secretKey, await groupKeyOf(), descriptor),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /expected a 33- or 65-byte secp256k1 point/.test(err.message) &&
        err.value === undefined &&
        !('value' in err) &&
        !err.message.includes(secretKey) &&
        !JSON.stringify(err).includes(secretKey)
    )
    // Valid-length 65-byte hex that is not on curve fails without attaching value
    const badPubKey = `0x04${'11'.repeat(64)}` as const
    await assert.rejects(
      wrapTo(badPubKey, await groupKeyOf(), descriptor),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        /not on curve/.test(err.message) &&
        err.value === undefined &&
        !('value' in err) &&
        !err.message.includes(badPubKey) &&
        err.cause !== undefined
    )
    const grant = await wrapTo(publicKeyOf(generatePrivateKey()), await groupKeyOf(), descriptor)
    assert.throws(
      () => encodeGrant({ ...grant, alg: 'RSA-OAEP' } as never),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.value === 'RSA-OAEP' &&
        !Object.keys(err).includes('value') &&
        !err.message.includes('RSA-OAEP')
    )
    // Undefined informational fields are skipped so encoded grants always round-trip strictly
    const encodedWithUndefined = encodeGrant({ ...grant, pieceCid: undefined })
    assert.deepStrictEqual(decodeGrant(encodedWithUndefined), grant)
    // Non-CBOR-encodable informational fields throw KeysmithError('malformed') with cause
    assert.throws(
      () => encodeGrant({ ...grant, bad: () => 1 } as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && err.cause instanceof Error
    )
    // Duplicate text map keys in CBOR do not leak the repeated key text via err.cause
    const labelBytes = new TextEncoder().encode('private-test-label')
    const dupKeyMap = new Uint8Array([
      0xa2,
      0x60 + labelBytes.length,
      ...labelBytes,
      0x01,
      0x60 + labelBytes.length,
      ...labelBytes,
      0x02,
    ])
    assert.throws(
      () => decodeGrant(dupKeyMap),
      (err: unknown) =>
        err instanceof KeysmithError &&
        err.code === 'malformed' &&
        err.cause instanceof Error &&
        !err.message.includes('private-test-label') &&
        !err.cause.message.includes('private-test-label')
    )
  })

  it('zeroes temporary secret buffers in publicKeyOf, wrapTo, and unwrapWith without mutating caller keys', async () => {
    const groupKey = await groupKeyOf()
    const originalGroupKey = groupKey.slice()
    const recipient = generatePrivateKey()
    const recipientRaw = hexToBytes(recipient)
    const originalFill = Uint8Array.prototype.fill
    const zeroed: Array<{ buffer: Uint8Array; before: Uint8Array }> = []
    Uint8Array.prototype.fill = function (this: Uint8Array, value: number, start?: number, end?: number) {
      if (value === 0 && start === undefined && end === undefined) {
        zeroed.push({ buffer: this, before: this.slice() })
      }
      return originalFill.call(this, value, start, end)
    }
    try {
      const pk = publicKeyOf(recipient)
      const grant = await wrapTo(pk, groupKey, descriptor)
      const unwrapped = await unwrapWith(recipient, grant)
      assert.deepStrictEqual(groupKey, originalGroupKey, 'caller node key passed to wrapTo must stay intact')
      assert.deepStrictEqual(unwrapped, originalGroupKey, 'unwrapped node key returned by unwrapWith must stay intact')
      const zeroedRawCount = zeroed.filter(
        (entry) => entry.before.length === 32 && bytesToHex(entry.before) === bytesToHex(recipientRaw)
      )
      assert.equal(
        zeroedRawCount.length,
        2,
        'raw recipient private key bytes must be zeroed in publicKeyOf and unwrapWith'
      )
      for (const entry of zeroedRawCount) assert.deepStrictEqual(entry.buffer, new Uint8Array(32))
      // Failed unwrap also zeroes temporary recipient key bytes
      const beforeFail = zeroed.length
      await assert.rejects(unwrapWith(recipient, { ...grant, owner: '0x00000000000000000000000000000000000000ff' }))
      const failZeroedRaw = zeroed
        .slice(beforeFail)
        .find((entry) => entry.before.length === 32 && bytesToHex(entry.before) === bytesToHex(recipientRaw))
      assert.ok(failZeroedRaw, 'raw recipient private key bytes must be zeroed when unwrapWith fails')
      assert.deepStrictEqual(failZeroedRaw.buffer, new Uint8Array(32))
    } finally {
      Uint8Array.prototype.fill = originalFill
    }
  })

  it('zeroes the ephemeral RNG seed on both success and encryption failure, snapshots resizable/shared keys before await, and preserves __proto__ info fields', async () => {
    const groupKey = await groupKeyOf()
    const recipient = generatePrivateKey()
    const pk = publicKeyOf(recipient)

    // 1. Capture the 48-byte RNG seed passed to crypto.getRandomValues and verify it is zeroed on success and failure
    const capturedSeeds: Uint8Array[] = []
    const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
    Object.defineProperty(globalThis.crypto, 'getRandomValues', {
      configurable: true,
      value: <T extends ArrayBufferView<ArrayBuffer>>(arr: T): T => {
        const res = origGetRandomValues(arr)
        if (arr instanceof Uint8Array && arr.length === 48) capturedSeeds.push(arr)
        return res
      },
    })
    const subtleProto = Object.getPrototypeOf(globalThis.crypto.subtle) as typeof globalThis.crypto.subtle
    const origEncrypt = subtleProto.encrypt
    try {
      const okGrant = await wrapTo(pk, groupKey, descriptor)
      assert.equal(capturedSeeds.length, 1)
      assert.deepStrictEqual(
        capturedSeeds[0],
        new Uint8Array(48),
        'ephemeral seed must be zeroed after wrapTo succeeds'
      )
      assert.deepStrictEqual(await unwrapWith(recipient, okGrant), groupKey)

      subtleProto.encrypt = async () => {
        throw new Error('encrypt failed')
      }
      await assert.rejects(wrapTo(pk, groupKey, descriptor), /encrypt failed/)
      assert.equal(capturedSeeds.length, 2)
      assert.deepStrictEqual(capturedSeeds[1], new Uint8Array(48), 'ephemeral seed must be zeroed when encrypt fails')
    } finally {
      subtleProto.encrypt = origEncrypt
      Object.defineProperty(globalThis.crypto, 'getRandomValues', {
        configurable: true,
        value: origGetRandomValues,
      })
    }

    // 2. Resizable ArrayBuffer resized during importKey still produces a valid 48-byte grant ciphertext
    const rab = new ArrayBuffer(32, { maxByteLength: 64 })
    const resizableView = new Uint8Array(rab)
    resizableView.set(groupKey)
    const origImportKey = subtleProto.importKey
    subtleProto.importKey = async function (this: SubtleCrypto, ...args: unknown[]) {
      rab.resize(16)
      return origImportKey.apply(this, args as Parameters<SubtleCrypto['importKey']>)
    } as SubtleCrypto['importKey']
    try {
      const wrapped = await wrapTo(pk, resizableView, descriptor)
      const encoded = encodeGrant(wrapped)
      assert.deepStrictEqual(await unwrapWith(recipient, encoded), groupKey)
    } finally {
      subtleProto.importKey = origImportKey
    }

    // 3. SharedArrayBuffer-backed key wraps cleanly without throwing TypeError (when available)
    if (typeof globalThis.SharedArrayBuffer === 'function') {
      const sab = new SharedArrayBuffer(32)
      const sharedView = new Uint8Array(sab)
      sharedView.set(groupKey)
      const wrappedShared = await wrapTo(pk, sharedView, descriptor)
      assert.deepStrictEqual(await unwrapWith(recipient, wrappedShared), groupKey)
    }

    // 4. Informational "__proto__" key survives decodeGrant as a normal own property
    const okGrant = await wrapTo(pk, groupKey, descriptor)
    const baseFields = decode(encodeGrant(okGrant), { useMaps: true }) as Map<number | string, unknown>
    baseFields.set('__proto__', 'note')
    const decoded = decodeGrant(encode(baseFields))
    assert.equal(Object.hasOwn(decoded, '__proto__'), true)
    assert.equal(Object.getOwnPropertyDescriptor(decoded, '__proto__')?.value, 'note')

    // 5. Length-tracking buffer that grows between initial validation and copy is rejected (R5-03)
    const growable = new ArrayBuffer(32, { maxByteLength: 64 })
    const growingView = new Uint8Array(growable)
    growingView.set(groupKey)
    let lengthReads = 0
    Object.defineProperty(growingView, 'length', {
      configurable: true,
      get() {
        lengthReads += 1
        const current = this.byteLength
        if (lengthReads === 1) growable.resize(64)
        return current
      },
    })
    await assert.rejects(
      wrapTo(pk, growingView, descriptor),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed' && /got 64 bytes/.test(err.message)
    )

    // 6. Null descriptor in wrapTo throws KeysmithError('malformed') (R5-07)
    await assert.rejects(
      wrapTo(pk, groupKey, null as never),
      (err: unknown) => err instanceof KeysmithError && err.code === 'malformed'
    )
  })
})

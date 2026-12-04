import { assert } from 'chai'
import { calibration, devnet, mainnet } from '../src/chains.ts'
import {
  createPieceUrl,
  createPieceUrlFilBeam,
  createPieceUrlPDP,
  pieceUrlWithGrant,
  redactPullGrants,
} from '../src/utils/piece-url.ts'

describe('createPieceUrl', () => {
  const testCid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
  const testAddress = '0x1234567890123456789012345678901234567890'
  const testPdpUrl = 'https://sp.example.com/pdp/'

  describe('CDN URLs', () => {
    const testCases = [
      {
        chain: mainnet,
        expected: `https://${testAddress}.filbeam.io/${testCid}`,
      },
      {
        chain: calibration,
        expected: `https://${testAddress}.calibration.filbeam.io/${testCid}`,
      },
    ]

    for (const { chain, expected } of testCases) {
      it(`should create CDN URL for ${chain.name}`, () => {
        const result = createPieceUrl({ cid: testCid, cdn: true, address: testAddress, chain, serviceURL: testPdpUrl })
        assert.strictEqual(result, expected)
      })
    }

    it('should fall back to PDP URL when chain.filbeam is null', () => {
      const result = createPieceUrl({
        cid: testCid,
        cdn: true,
        address: testAddress,
        chain: devnet,
        serviceURL: testPdpUrl,
      })
      assert.strictEqual(result, `${testPdpUrl}public/${testCid}`)
    })
  })

  describe('PDP URLs', () => {
    it('should create PDP URL when CDN is disabled', () => {
      const result = createPieceUrl({
        cid: testCid,
        cdn: false,
        address: testAddress,
        chain: mainnet,
        serviceURL: testPdpUrl,
      })
      const expected = `${testPdpUrl}public/${testCid}`
      assert.strictEqual(result, expected)
    })
  })
})

describe('createPieceUrlPDP', () => {
  it('should create PDP URL', () => {
    const cid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    const pdpUrl = 'https://sp.example.com/pdp/'
    const result = createPieceUrlPDP({ cid, serviceURL: pdpUrl })
    assert.strictEqual(
      result,
      'https://sp.example.com/pdp/public/bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    )
  })
  it('should keep the serviceURL path when it has no trailing slash', () => {
    const cid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    assert.strictEqual(
      createPieceUrlPDP({ cid, serviceURL: 'https://sp.example.com/curio' }),
      `https://sp.example.com/curio/public/${cid}`
    )
    assert.strictEqual(
      createPieceUrlPDP({ cid, serviceURL: 'https://sp.example.com' }),
      `https://sp.example.com/public/${cid}`
    )
  })
})

describe('restricted pieces', () => {
  const cid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'

  it('builds /download URLs for restricted pieces and /public otherwise', () => {
    assert.strictEqual(
      createPieceUrlPDP({ cid, serviceURL: 'https://sp.example.com', read: 'restricted' }),
      `https://sp.example.com/download/${cid}`
    )
    assert.strictEqual(
      createPieceUrlPDP({ cid, serviceURL: 'https://sp.example.com', read: 'public' }),
      `https://sp.example.com/public/${cid}`
    )
  })

  it('adds a grant as FOC%20Grant userinfo', () => {
    assert.strictEqual(
      pieceUrlWithGrant(`https://sp.example.com/download/${cid}`, 'FOC-Grant abc_DEF-123'),
      `https://FOC%20Grant:abc_DEF-123@sp.example.com/download/${cid}`
    )
  })

  it('refuses anything but a FOC-Grant header value, without echoing it', () => {
    for (const bad of ['s3cr3t', 'Bearer s3cr3t', 'FOC-Grant ', 'FOC-Grant s3cr3t/', 'FOC-Grant s3cr3t s3cr3t']) {
      let error: unknown
      try {
        pieceUrlWithGrant(`https://sp.example.com/download/${cid}`, bad)
      } catch (caught) {
        error = caught
      }
      assert.instanceOf(error, Error)
      assert.strictEqual((error as Error).name, 'ValidationError')
      assert.notInclude((error as Error).message, 's3cr3t')
    }
  })

  it('redacts grants from text', () => {
    assert.strictEqual(
      redactPullGrants('parse "https://FOC%20Grant:tok@sp.example.com/x" and https://FOC Grant:tok2@y/z'),
      'parse "https://sp.example.com/x" and https://y/z'
    )
  })
})

describe('createPieceUrlFilBeam', () => {
  it('should create a retrieval URL using the configured domain and normalize the address hostname', () => {
    const cid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
    for (const retrievalDomain of ['filbeam.io', 'calibration.filbeam.io']) {
      assert.strictEqual(
        createPieceUrlFilBeam({ cid, address: '0xABCDEF0123456789012345678901234567890123', retrievalDomain }),
        `https://0xabcdef0123456789012345678901234567890123.${retrievalDomain}/${cid}`
      )
    }
  })
})

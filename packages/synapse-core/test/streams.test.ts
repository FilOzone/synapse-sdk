import { assert } from 'chai'
import { detectStreamingFetchBody, supportsStreamingFetchBody } from '../src/utils/streams.ts'

function fakeRequest({
  readDuplex,
  contentType,
  throwError,
}: {
  readDuplex?: boolean
  contentType?: string
  throwError?: Error
}) {
  return class FakeRequest {
    headers: Headers
    constructor(_input: RequestInfo | URL, init?: RequestInit & { duplex?: string }) {
      if (throwError) throw throwError
      if (readDuplex) {
        void init?.duplex
      }
      this.headers = new Headers(contentType ? { 'Content-Type': contentType } : undefined)
    }
  } as unknown as typeof Request
}

describe('supportsStreamingFetchBody', () => {
  it('returns true when Request reads duplex and does not set Content-Type (Chrome, Firefox 162+, Safari 27.3+, Node)', () => {
    assert.isTrue(detectStreamingFetchBody({ Request: fakeRequest({ readDuplex: true }) }))
  })

  it('returns false when Request stringifies the stream to text/plain (older Firefox)', () => {
    assert.isFalse(
      detectStreamingFetchBody({
        Request: fakeRequest({ readDuplex: false, contentType: 'text/plain;charset=UTF-8' }),
      })
    )
  })

  it('returns false when Request ignores duplex without Deno or Bun globals (older Safari)', () => {
    assert.isFalse(detectStreamingFetchBody({ Request: fakeRequest({ readDuplex: false }) }))
  })

  it('returns true on Deno when Request does not read duplex', () => {
    assert.isTrue(
      detectStreamingFetchBody({
        Request: fakeRequest({ readDuplex: false }),
        Deno: { version: { deno: '2.0.0' } },
      })
    )
  })

  it('returns true on Deno Deploy where Deno.version.deno is an empty string', () => {
    assert.isTrue(
      detectStreamingFetchBody({
        Request: fakeRequest({ readDuplex: false }),
        Deno: { version: { deno: '' } },
      })
    )
  })

  it('returns true on Bun when Request does not read duplex', () => {
    assert.isTrue(
      detectStreamingFetchBody({
        Request: fakeRequest({ readDuplex: false }),
        Bun: { version: '1.4.5' },
      })
    )
  })

  it('returns false on Deno or Bun if Request stringifies the stream to text/plain', () => {
    const stringifyingRequest = fakeRequest({ readDuplex: false, contentType: 'text/plain;charset=UTF-8' })
    assert.isFalse(
      detectStreamingFetchBody({
        Request: stringifyingRequest,
        Deno: { version: { deno: '2.0.0' } },
      })
    )
    assert.isFalse(
      detectStreamingFetchBody({
        Request: stringifyingRequest,
        Bun: { version: '1.4.5' },
      })
    )
  })

  it('returns false on Deno or Bun if Request constructor throws', () => {
    const throwingRequest = fakeRequest({ throwError: new TypeError('unsupported body') })
    assert.isFalse(
      detectStreamingFetchBody({
        Request: throwingRequest,
        Deno: { version: { deno: '2.0.0' } },
      })
    )
    assert.isFalse(
      detectStreamingFetchBody({
        Request: throwingRequest,
        Bun: { version: '1.4.5' },
      })
    )
  })

  it('ignores non-runtime Deno or Bun globals without string version fields', () => {
    const request = fakeRequest({ readDuplex: false })
    assert.isFalse(detectStreamingFetchBody({ Request: request, Deno: {} }))
    assert.isFalse(detectStreamingFetchBody({ Request: request, Deno: { version: {} } }))
    assert.isFalse(detectStreamingFetchBody({ Request: request, Bun: {} }))
  })

  it('returns false when Request is unavailable', () => {
    assert.isFalse(detectStreamingFetchBody({ Deno: { version: { deno: '2.0.0' } } }))
  })

  it('matches detectStreamingFetchBody in the current runtime', () => {
    const expected = detectStreamingFetchBody()
    assert.strictEqual(supportsStreamingFetchBody(), expected)
    assert.strictEqual(supportsStreamingFetchBody(), expected)
  })
})

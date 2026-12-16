/**
 * Streaming upload against a real HTTP server (Node only): MSW intercepts
 * fetch before the request body would be buffered or a redirect handled.
 */

import { rejects } from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert } from 'chai'
import { NetworkError } from 'iso-web/http'
import { InvalidUploadSizeError, UploadPieceError } from '../src/errors/pdp.ts'
import * as Piece from '../src/piece/index.ts'
import { uploadPieceStreaming } from '../src/sp/upload-streaming.ts'
import { SIZE_CONSTANTS } from '../src/utils/constants.ts'

const MiB = 2 ** 20
const pieceCid = Piece.from('bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy')

async function withServer(putStatus: number, fn: (serviceURL: string) => Promise<void>) {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/pdp/piece/uploads') {
        res.writeHead(201, { Location: '/pdp/piece/uploads/0123abcd' }).end()
      } else if (req.method === 'PUT') {
        res.writeHead(putStatus, { Location: '/elsewhere' }).end()
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  } finally {
    server.close()
  }
}

/**
 * Like {@link withServer}, but `put` answers the PUT in place of fetch. A real failing connection
 * may never read the body, so a stub is the only way to fail the PUT after the body has errored.
 */
async function withStubbedPut(put: (req: Request) => Promise<Response>, fn: (serviceURL: string) => Promise<void>) {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    return req.method === 'PUT' ? put(req) : realFetch(req)
  }
  try {
    await withServer(204, fn)
  } finally {
    globalThis.fetch = realFetch
  }
}

/** Reads a request body to the end and returns the error it failed with, if any. */
function drainBody(req: Request): Promise<unknown> {
  return req.arrayBuffer().then(
    () => undefined,
    (error) => error
  )
}

describe('uploadPieceStreaming over HTTP', () => {
  it('streams bytes to the server before the source stream closes', async () => {
    const firstChunk = new Uint8Array(64).fill(0x11)
    const secondChunk = new Uint8Array(64).fill(0x22)
    const expected = new Uint8Array(firstChunk.length + secondChunk.length)
    expected.set(firstChunk, 0)
    expected.set(secondChunk, firstChunk.length)

    const firstBytesArrived = Promise.withResolvers<void>()
    const receivedChunks: Buffer[] = []
    let sourceClosed = false
    let arrivedBeforeClose = false

    const server = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/pdp/piece/uploads') {
        req.resume()
        req.on('end', () => {
          res.writeHead(201, { Location: '/pdp/piece/uploads/0123abcd' }).end()
        })
        return
      }
      if (req.method === 'PUT') {
        req.on('data', (chunk: Buffer) => {
          if (receivedChunks.length === 0) {
            arrivedBeforeClose = !sourceClosed
            firstBytesArrived.resolve()
          }
          receivedChunks.push(chunk)
        })
        req.on('end', () => {
          res.writeHead(204).end()
        })
        return
      }
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serviceURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

    try {
      const data = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(firstChunk)
          // Only close once the server has observed the first chunk in flight.
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              firstBytesArrived.promise,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('server did not receive bytes before source closed')), 2_000)
              }),
            ])
          } finally {
            clearTimeout(timer)
          }
          controller.enqueue(secondChunk)
          sourceClosed = true
          controller.close()
        },
      })

      const result = await uploadPieceStreaming({ serviceURL, data })
      assert.isTrue(arrivedBeforeClose)
      assert.strictEqual(result.size, expected.length)
      assert.strictEqual(result.pieceCid.toString(), (await Piece.calculate(expected)).toString())
      assert.deepStrictEqual(new Uint8Array(Buffer.concat(receivedChunks)), expected)
    } finally {
      server.close()
    }
  })

  it('does not buffer the streamed body', async function () {
    this.timeout(60_000)
    const total = 512 * MiB
    let sent = 0
    const baseline = process.memoryUsage().arrayBuffers
    let peak = 0
    const data = new ReadableStream<Uint8Array>({
      pull(controller) {
        peak = Math.max(peak, process.memoryUsage().arrayBuffers - baseline)
        if (sent >= total) return controller.close()
        controller.enqueue(new Uint8Array(MiB))
        sent += MiB
      },
    })

    await withServer(204, async (serviceURL) => {
      const result = await uploadPieceStreaming({ serviceURL, data, pieceCid })
      assert.strictEqual(result.size, total)
    })
    // GC lag alone reaches ~160 MiB; a buffered body peaks above 512 MiB
    assert.isBelow(peak, 256 * MiB, `arrayBuffers grew by ${Math.round(peak / MiB)} MiB`)
  })

  it('uploads a Node.js Readable without conversion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synapse-upload-'))
    try {
      const path = join(dir, 'piece.bin')
      const bytes = new Uint8Array(4 * MiB).fill(0x42)
      await writeFile(path, bytes)
      const stream = createReadStream(path, { highWaterMark: 64 * 1024 })
      await withServer(204, async (serviceURL) => {
        const result = await uploadPieceStreaming({ serviceURL, data: stream })
        assert.strictEqual(result.size, bytes.length)
        assert.strictEqual(result.pieceCid.toString(), (await Piece.calculate(bytes)).toString())
      })
      assert.isTrue(stream.closed)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects with ENOENT for a missing file, without creating an upload session', async () => {
    let requests = 0
    const server = createServer((req, res) => {
      requests++
      req.resume()
      res.writeHead(201, { Location: '/pdp/piece/uploads/0123abcd' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serviceURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const stream = createReadStream(join(tmpdir(), `synapse-missing-${crypto.randomUUID()}`))
    let error: unknown
    try {
      await uploadPieceStreaming({ serviceURL, data: stream, pieceCid })
    } catch (e) {
      error = e
    } finally {
      server.close()
    }
    assert.instanceOf(error, Error)
    assert.strictEqual((error as NodeJS.ErrnoException).code, 'ENOENT')
    assert.strictEqual(requests, 0)
    assert.isTrue(stream.destroyed)
  })

  it('closes a file stream when session creation fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synapse-upload-'))
    const server = createServer((req, res) => {
      req.resume()
      res.writeHead(500).end('boom')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serviceURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    try {
      const path = join(dir, 'piece.bin')
      await writeFile(path, new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE))
      const stream = createReadStream(path)
      try {
        await uploadPieceStreaming({ serviceURL, data: stream, pieceCid, retryCount: 0 })
        assert.fail('expected upload to fail')
      } catch (error) {
        assert.instanceOf(error, Error)
        assert.include(error.message, 'Failed to create upload session')
      }
      await new Promise((resolve) => setImmediate(resolve))
      assert.isTrue(stream.destroyed)
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('preserves the size error for a stream below the upload minimum', async () => {
    await withServer(204, async (serviceURL) => {
      const data = new Blob([new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE - 1)]).stream()
      await rejects(() => uploadPieceStreaming({ serviceURL, data }), InvalidUploadSizeError)
    })
  })

  it('preserves a refused connection despite an undersized upload stream', async () => {
    let bodyError: unknown
    const put = async (req: Request) => {
      bodyError = await drainBody(req)
      const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      throw new TypeError('fetch failed', { cause: refused })
    }
    await withStubbedPut(put, async (serviceURL) => {
      const data = new Blob([new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE - 1)]).stream()
      await rejects(
        () => uploadPieceStreaming({ serviceURL, data }),
        (error) => {
          assert.instanceOf(error, NetworkError)
          assert.propertyVal((error.cause as Error).cause, 'code', 'ECONNREFUSED')
          return true
        }
      )
    })
    assert.instanceOf(bodyError, InvalidUploadSizeError)
  })

  it('preserves the size error when the provider rejects an undersized upload stream', async () => {
    let bodyError: unknown
    const put = async (req: Request) => {
      bodyError = await drainBody(req)
      return new Response('piece too small', { status: 413 })
    }
    await withStubbedPut(put, async (serviceURL) => {
      const data = new Blob([new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE - 1)]).stream()
      await rejects(() => uploadPieceStreaming({ serviceURL, data }), InvalidUploadSizeError)
    })
    assert.instanceOf(bodyError, InvalidUploadSizeError)
  })

  it('keeps an unrelated provider error despite an undersized upload stream', async () => {
    let bodyError: unknown
    const put = async (req: Request) => {
      bodyError = await drainBody(req)
      return new Response('try again later', { status: 503 })
    }
    await withStubbedPut(put, async (serviceURL) => {
      const data = new Blob([new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE - 1)]).stream()
      await rejects(
        () => uploadPieceStreaming({ serviceURL, data }),
        (error) => {
          assert.instanceOf(error, UploadPieceError)
          assert.strictEqual(error.status, 503)
          assert.include(error.message, 'try again later')
          return true
        }
      )
    })
    assert.instanceOf(bodyError, InvalidUploadSizeError)
  })

  it('keeps an early provider rejection message and closes the file stream', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synapse-upload-'))
    // Rejects the PUT without reading its body, and sends the explanation after the headers
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        req.resume()
        res.writeHead(201, { Location: '/pdp/piece/uploads/0123abcd' }).end()
        return
      }
      res.writeHead(413, { 'Content-Type': 'text/plain' })
      res.flushHeaders()
      setTimeout(() => res.end('piece exceeds the provider limit'), 50)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serviceURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    try {
      const path = join(dir, 'piece.bin')
      await writeFile(path, new Uint8Array(4 * MiB))
      const stream = createReadStream(path, { highWaterMark: 64 * 1024 })
      await rejects(
        () => uploadPieceStreaming({ serviceURL, data: stream, pieceCid }),
        (error) => {
          assert.instanceOf(error, UploadPieceError)
          assert.strictEqual(error.status, 413)
          assert.include(error.message, 'piece exceeds the provider limit')
          return true
        }
      )
      await new Promise((resolve) => setImmediate(resolve))
      assert.isTrue(stream.destroyed)
    } finally {
      server.closeAllConnections()
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('closes a file stream when the upload connection is refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synapse-upload-'))
    // Closes after creating the session, so the PUT is refused before fetch reads the body
    const server = createServer((_req, res) => {
      server.close()
      res.writeHead(201, { Connection: 'close', Location: '/pdp/piece/uploads/0123abcd' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serviceURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    try {
      const path = join(dir, 'piece.bin')
      // Many chunks, so backpressure stops the pipe before the file is read to the end
      await writeFile(path, new Uint8Array(4 * MiB))
      const stream = createReadStream(path, { highWaterMark: 64 * 1024 })
      await rejects(() => uploadPieceStreaming({ serviceURL, data: stream, pieceCid }), NetworkError)
      await new Promise((resolve) => setImmediate(resolve))
      assert.isTrue(stream.destroyed)
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  for (const status of [307, 308]) {
    it(`rejects a ${status} redirect with a clear error`, async () => {
      await withServer(status, async (serviceURL) => {
        const data = new Blob([new Uint8Array(SIZE_CONSTANTS.MIN_UPLOAD_SIZE)]).stream()
        try {
          await uploadPieceStreaming({ serviceURL, data, pieceCid })
          assert.fail('expected upload to fail')
        } catch (error) {
          assert.instanceOf(error, Error)
          assert.include(error.message, 'The storage provider redirected the upload')
          assert.include(error.message, `${serviceURL}pdp/piece/uploads/0123abcd`)
          assert.instanceOf(error.cause, Error)
        }
      })
    })
  }
})

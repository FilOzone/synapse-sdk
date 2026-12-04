import type { Address } from 'viem'
import type { FilecoinChain } from '../chains.ts'
import { ValidationError } from '../errors/base.ts'
import { serviceURLJoin } from './service-url.ts'

export namespace createPieceUrl {
  export type OptionsType = {
    /** The PieceCID identifier. */
    cid: string
    /** Whether the CDN is enabled. */
    cdn: boolean
    /** The address of the user. */
    address: Address
    /** The chain. */
    chain: FilecoinChain
    /** The endpoint of the PDP API. */
    serviceURL: string
  }

  export type OutputType = string
}

/**
 * Create a piece URL for the CDN or PDP API
 * @param options - {@link createPieceUrl.OptionsType}
 * @returns The piece URL
 *
 * @example
 * ```ts
 * const pieceUrl = createPieceUrl({
 *   cid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
 *   cdn: true,
 *   address: '0x1234567890123456789012345678901234567890',
 *   chain: mainnet,
 *   serviceURL: 'https://pdp.example.com',
 * })
 * console.log(pieceUrl) // https://0x1234567890123456789012345678901234567890.mainnet.filbeam.io/bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy
 * ```
 */
export function createPieceUrl(options: createPieceUrl.OptionsType) {
  const { cid, cdn, address, chain, serviceURL } = options
  if (cdn && chain.filbeam != null) {
    return createPieceUrlFilBeam({ cid, address, retrievalDomain: chain.filbeam.retrievalDomain })
  }

  return createPieceUrlPDP({ cid, serviceURL })
}

export namespace createPieceUrlPDP {
  export type OptionsType = {
    /** The PieceCID identifier. */
    cid: string
    /** The PDP URL. */
    serviceURL: string
    /**
     * How the piece is read. `restricted` pieces are served only on `/download/{cid}`, to holders of a FOC grant.
     * Defaults to `public` (`/public/{cid}`).
     */
    read?: 'public' | 'restricted'
  }

  export type OutputType = string
}

/**
 * Create a piece URL for the PDP API
 *
 * @param options - {@link createPieceUrlPDP.OptionsType}
 * @returns The PDP URL
 *
 * @example
 * ```ts
 * const cid = 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy'
 * const pieceUrl = createPieceUrlPDP({ cid, serviceURL: 'https://pdp.example.com' })
 * console.log(pieceUrl) // https://pdp.example.com/public/bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy
 * ```
 */
export function createPieceUrlPDP(options: createPieceUrlPDP.OptionsType) {
  const { cid, serviceURL, read } = options
  return serviceURLJoin(`${read === 'restricted' ? 'download' : 'public'}/${cid}`, serviceURL).toString()
}

const GRANT_HEADER = /^FOC-Grant ([A-Za-z0-9_-]+)$/

/**
 * Add a FOC grant to a pull source URL, as the basic-auth userinfo `FOC%20Grant:<token>@` that Curio accepts on
 * `POST /pdp/piece/pull`. The pulling provider sends it to the source provider when it fetches the piece.
 *
 * The URL then carries a credential: never log it or return it to callers.
 *
 * @param url - The source URL, usually a `/download/{cid}` URL from {@link createPieceUrlPDP}.
 * @param authorization - What `@filoz/keysmith`'s `authorizationHeader()` returns: `FOC-Grant <base64url>`, signed for
 * the PieceCID in `url`.
 * @returns The URL with the grant as userinfo.
 * @throws ValidationError if `authorization` is not a `FOC-Grant` header value. The error does not include it.
 */
export function pieceUrlWithGrant(url: string, authorization: string): string {
  const token = typeof authorization === 'string' ? GRANT_HEADER.exec(authorization.trim())?.[1] : undefined
  if (token == null) {
    throw new ValidationError('A pull grant must be a `FOC-Grant <base64url>` value, as authorizationHeader() returns.')
  }
  const withGrant = new URL(url)
  withGrant.username = 'FOC%20Grant'
  withGrant.password = token
  return withGrant.toString()
}

/** Remove FOC grant userinfo from text that may contain a pull source URL, such as an SP's error response. */
export function redactPullGrants(text: string): string {
  return text.replace(/FOC(?:%20| )Grant:[^@\s"'<>]*@/g, '')
}

export namespace createPieceUrlFilBeam {
  export type OptionsType = {
    /** The PieceCID identifier. */
    cid: string
    /** The address of the user. */
    address: Address
    /** The FilBeam retrieval domain configured for the chain. */
    retrievalDomain: string
  }

  export type OutputType = string
}

/**
 * Create a piece URL for FilBeam.
 *
 * @param options - {@link createPieceUrlFilBeam.OptionsType}
 * @returns The FilBeam retrieval URL.
 *
 * @example
 * ```ts
 * const url = createPieceUrlFilBeam({
 *   cid: 'bafkzcibcd4bdomn3tgwgrh3g532zopskstnbrd2n3sxfqbze7rxt7vqn7veigmy',
 *   address: '0x1234567890123456789012345678901234567890',
 *   retrievalDomain: 'calibration.filbeam.io',
 * })
 * ```
 */
export function createPieceUrlFilBeam(options: createPieceUrlFilBeam.OptionsType): createPieceUrlFilBeam.OutputType {
  const { cid, address, retrievalDomain } = options
  return new URL(cid, `https://${address}.${retrievalDomain}`).toString()
}

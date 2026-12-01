# Filecoin Encryption Envelope — library implementation guide

This guide records the library's wire profile, public API, limits, and security contracts for
implementing [FIP #1253](https://github.com/filecoin-project/FIPs/discussions/1253). An encoded
object is a COSE metadata envelope followed by detached ciphertext.

Status: draft. Nothing is published; the wire profile below is not yet frozen.

## Scope

| Owns | Does not own |
| --- | --- |
| Envelope format, encode and decode | Where the CEK came from |
| Encryption and decryption, both schemes | Application CEK derivation trees, salts, passwords |
| Chunk layout and positional nonce derivation | Datasets, wallets, on-chain state |
| AEAD and AAD construction | Storage, retrieval, HTTP |
| Key wrapping to recipients | Recipient key discovery |
| Authenticated range decryption | Any UX |

The library accepts a caller-supplied 32-byte content encryption key (CEK). It validates the key's
length and rejects an all-zero value, but does not generate or derive the CEK, inspect its origin,
or track its use across encryption attempts. Key secrecy and reuse management belong to the caller;
see [CEK responsibilities](#cek-responsibilities).

## Blob layout

```mermaid
block-beta
    columns 1

    block:blob
        columns 2
        E["COSE Envelope<br/>(CBOR, self-delimiting)"]
        C["Ciphertext<br/>(bytes)"]
    end
```

CBOR is self-delimiting, so a reader decodes the envelope off the front of the stream and every
remaining byte is ciphertext. No length prefix, no framing. For the chunked scheme the ciphertext
is fixed-stride, which is what makes range reads arithmetic rather than an index lookup:

```text
one chunk on the wire = [ ciphertext (chunk_size bytes) ‖ tag (16 bytes) ]

[chunk₀][chunk₁][chunk₂] … [chunkₙ]
                            └─ the only one that may be short.
                               Full when the plaintext is an exact
                               multiple of chunk_size; 16 bytes
                               (tag only) when the plaintext is empty.
```

Every chunk occupies exactly `chunk_size + 16` bytes except the last, which may be shorter, so
chunk `i` begins at `envelope_len + i × (chunk_size + 16)`.

## Wire profile

This profile follows FIP-1253 **plus the changes proposed in
[`filecoin-encryption-envelope-fip-amendments.md`](https://app.notion.com/p/filecoindev/Proposed-amendments-to-the-Filecoin-Encryption-Envelope-FIP-6b8dc41950c18363af1d01bf788d5c84?source=copy_link)**,
adopting all of them.

Those amendments have been reviewed by the FIP author but are **not yet adopted into the FIP**, so
everything here that follows them is a *library profile decision*, not a published rule. Where this
document and the FIP text disagree, the amendments document explains which of the two we follow and
why.

### Protected header

Serialised as a byte string and fed into the AEAD, so every field here is authenticated by every
chunk tag.

| Label | Name | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| 1 | `alg` | int | yes | `3` or `-65793` |
| 16 | `typ` | tstr | yes | `application/vnd.filecoin-encryption+cose` |
| 3 | `content_type` | tstr / uint | no | media type; a numeric value MUST be a non-negative safe integer |
| 5 | `iv` | bstr | yes | 12 bytes (scheme 1) or 7-byte base nonce (chunked) |
| -1 | `chunk_size` | uint | chunked only | plaintext bytes per chunk |
| -65789 | `plaintext_length` | uint | no | chunked only; exact plaintext byte count, see below |
| -65792 | `app_metadata` | map | no | string-keyed, opaque to this library |

`iv` (label 5) MUST appear here and MUST NOT appear in the unprotected map. Protected headers remain
readable on the wire, and this placement includes the IV in the content AAD. Partial IV (label 6)
is rejected in either content-header map; this profile does not reconstruct nonces from it.

### Unprotected header

Not covered by the AEAD. **The encoder emits no content unprotected parameters**, so the map it
writes is empty — which is a statement about the encoder, not a closed door: decoders accept
unknown non-critical parameters here, as described under COSE processing below. FEE content fields
(`alg`, `typ`, `iv`, `chunk_size`, `plaintext_length`, `app_metadata`) are rejected there, since they must be protected.

### CDDL

```cddl
; Outer structures only. Field-level rules live in the header table and the
; COSE processing notes below — a closed CDDL map would contradict the
; extension policy, since decoders accept unknown non-critical parameters.

Filecoin-Encryption-Envelope = COSE_Encrypt0_Tagged / COSE_Encrypt_Tagged

COSE_Encrypt0_Tagged = #6.16([ protected: bstr .cbor header_map,
                               unprotected: header_map,
                               ciphertext: nil ])
COSE_Encrypt_Tagged  = #6.96([ protected: bstr .cbor header_map,
                               unprotected: header_map,
                               ciphertext: nil,
                               recipients: [+ COSE_recipient] ])

COSE_recipient = [ protected: empty_or_serialized_map, unprotected: header_map, ciphertext: bstr ]

header_map = { * (int / tstr) => any }

; RFC 9052 §3: a protected field is either a serialized map or a zero-length
; byte string. A256KW requires the latter — see Recipients below.
empty_or_serialized_map = bstr .cbor header_map / bstr .size 0
```

**COSE processing** follows amendment 5 and RFC 9052; this document does not restate it. In
outline: received protected bytes are preserved verbatim for all cryptographic processing and never
re-encoded, `crit` is processed rather than ignored, duplicate header labels and malformed protected
maps are rejected, and map-key order is not significant. Two encoding decisions this profile makes
explicitly, because leaving them to whichever parser is chosen would change interoperability:
**indefinite-length CBOR is rejected**, and so are **non-minimal integer encodings** — a value
encoded in more bytes than it needs. Both are rejected on decode, not merely avoided on encode.

Unknown **non-critical** parameters are accepted and ignored after their CBOR passes this library's
parser rules. This profile rejects CBOR floats anywhere in an envelope, including inside an unknown
parameter. A parameter named by `crit` that this profile does not understand is rejected, and
`crit` itself must be protected.

**Recipients.** Tag 16 carries no recipient structure at all; tag 96 carries one or more, and its
recipients array MUST NOT be empty — a caller passing `recipients: []` is an error, not a request
for tag 16, since the two express different intents and silently reinterpreting one as the other
hides a mistake. Nested recipient layers are outside this profile.

Only A256KW (`-5`) has built-in key recovery. For A256KW the recipient's protected field is `h''`
(zero-length, *not* an encoded empty
map — the two differ by one byte and are commonly confused), `alg = -5` lives in the unprotected
map, and `kid` (label 4, a byte string) is recommended wherever a decryptor may hold more than one
key, since without it the only way to find the right recipient is to attempt every unwrap.

### `app_metadata`

`app_metadata` is **semantically** opaque — the library carries and authenticates it and never
interprets what it means — but its structure is not. Every value inside it, at any depth, is checked
against an **allowlist**: a well-formed Unicode string, a safe integer, a boolean, `null`, a plain
`Uint8Array`, a dense array of those, a plain `Map` with scalar keys (string, safe integer, or byte
string) and no two keys equal by content, or a plain object with string keys. Anything else is
rejected — `undefined`, `bigint`, symbols, functions, `Date` and other class instances, subclasses
of `Uint8Array` or `Map` (including Node's `Buffer`), sparse arrays, compound map keys, and whatever
nobody has thought of yet. Nesting is capped at 256 levels and cycles are rejected with package
errors.

**These are library restrictions, not COSE requirements and not adopted FIP rules.**

- **Numbers are integers only.** Every non-integer would travel as a CBOR float, which this profile
  rejects. JavaScript represents a float `3.0` and an integer `3` with the same value, so accepting
  both could let a float encoding stand in for an integer-valued header such as `alg`.
- **The allowlist is deliberately an allowlist.** Naming what is permitted, rather than what is
  forbidden, is what makes a shape nobody anticipated a rejection rather than a gap.

Both rules apply to encode and decode.

### Algorithms

FEE uses the COSE `alg` label at two separate layers:

- The **content layer** says how the CEK encrypts the plaintext.
- A **recipient layer** says how an intended decryptor can recover that CEK.

The plaintext is encrypted once. When recipients are present, the same CEK may be wrapped in
different ways for different keys. A recipient record is one such way to recover the CEK; it may
represent a person, device, service, or shared key rather than a person directly.

```text
plaintext + CEK               -- content alg -->   ciphertext
CEK + recipient key material  -- recipient alg --> wrapped CEK in a recipient record
```

#### Content encryption

| `alg` | FEE scheme | Operation | Seekable |
| --- | --- | --- | --- |
| `3` | Scheme 1 | AES-256-GCM encrypts the whole plaintext in one operation | no |
| `-65793` | Scheme 2 | Chunked AES-256-GCM with STREAM encrypts each chunk separately | yes |

Scheme 1 must be selected explicitly through the one-shot `aesGcm.encrypt` function. Choosing it
forfeits streaming and range decryption, so it is never a default and never inferred.

#### Recipient key distribution

Recipient algorithms do not encrypt the plaintext. They protect a wrapped copy of the CEK in a
recipient record:

| `alg` | Operation | Library support |
| --- | --- | --- |
| `-5` | A256KW wraps the CEK with a previously shared 256-bit key-encryption key (KEK) | supported |
| `-31` | ECDH-ES+A256KW derives a KEK through elliptic-curve key agreement, then wraps the CEK with A256KW | no built-in key recovery |

With A256KW (`-5`), the sender and recipient already have the same KEK. The sender wraps the CEK,
and a recipient holding that KEK can unwrap it. A256KW is the only recipient algorithm with built-in
key recovery. AES-KW is deterministic: recipients using the same KEK to wrap the same CEK have
identical wrapped-key bytes, which reveals that the KEK is shared.

An A256KW recipient's ciphertext is exactly 40 bytes: RFC 3394 adds one 8-byte integrity block to the
32-byte CEK. Any other length is malformed recipient data, not a failed key match, and is rejected on
both the encode and decode paths.

A `COSE_Encrypt` envelope may contain recipients using different algorithms. The built-in A256KW
unwrapper skips well-formed recipients it does not support and continues looking. A custom unwrapper
receives all well-formed recipients and may support other algorithms. Malformed recipients are
rejected before either unwrapper runs. Decryption fails if none can provide the CEK.

**The library does not implement `-31` (ECDH-ES+A256KW) key recovery.** Interoperable support requires more than the
algorithm identifier and wrapped key. A future profile must define the curve, public-key encoding
and validation, ephemeral-key requirements, salt and party information, and the remaining
`COSE_KDF_Context` inputs. Without these rules, implementations may derive different KEKs and fail
to unwrap the CEK.

Note the relevant reference for `-31` is RFC 9053 §6.4 (key agreement **with** key wrap), not §6.3
(direct key agreement).

Recipient `alg` values retain COSE's `int / tstr` shape. Built-in recovery recognizes only numeric
A256KW (`-5`); a custom unwrapper may handle another well-formed integer or text identifier.

### Nonce generation

For each encryption call, the library MUST generate a fresh random IV using
`crypto.getRandomValues`: 12 bytes for scheme 1, or a 7-byte base nonce for the chunked scheme.
The encryption API MUST NOT accept a caller-supplied IV or base nonce. Failure to obtain randomness
MUST fail encryption; there is no deterministic fallback.

All chunks within one invocation share the supplied CEK and base nonce. The library derives a
different full nonce for each chunk as shown below. Decryption uses the IV stored in the envelope.
Retransmitting existing encrypted bytes is not a new encryption invocation and draws no new nonce.

**Why callers cannot override the nonce.** A fresh CEK for every encryption is recommended, but the
library cannot tell whether a caller has reused one. The library therefore generates the nonce and
offers no nonce override. This prevents a caller from directly supplying the same key/nonce pair.
It cannot prevent random nonce collisions when the same CEK is reused across separate encryption
attempts.

### Per-chunk nonce

```text
nonce (12) = base_nonce (7) ‖ chunk_index (4, big-endian) ‖ last_flag (1)
last_flag  = 0x01 on the final chunk, 0x00 otherwise
```

Every chunk uses the *same* AAD, the envelope-level `Enc_structure`. The nonce is the only thing
binding a chunk to its position, which is what detects reordering, insertion and truncation.
Scheme 2 makes one random base-nonce choice for the object. Its chunks are not separate random
nonce choices; the index and final flag deterministically give each chunk a distinct 12-byte
AES-GCM nonce.

### AAD

```cddl
Enc_structure = [ context: "Encrypt0" / "Encrypt", protected: bstr, external_aad: bstr ]
```

Context is `"Encrypt"` for tag 96 and `"Encrypt0"` for tag 16, derived from the envelope tag
rather than from recipient presence. `external_aad` is always empty.

### `plaintext_length` and truncation

`plaintext_length` (label `-65789`, protected, chunked scheme only) is the exact number of plaintext
bytes. It is optional: the encoder writes it when the caller supplies `contentLength`, and omits it
for a stream whose length is not known before the envelope is emitted.

**Chunk layout** means how the ciphertext is divided: how many chunks, how long the last one is, and
the total plaintext size. A reader needs all of it before decrypting anything, because a chunk's
nonce includes the last-chunk flag. Two numbers already give the lot — the blob size and the chunk
size.

```text
ciphertext_size = blob_size − envelope_len
stride          = chunk_size + 16

chunk_count     = ceil(ciphertext_size / stride)
last_chunk_len  = ciphertext_size − (chunk_count − 1) × stride
plaintext_size  = (chunk_count − 1) × chunk_size + (last_chunk_len − 16)
```

So a stored length is redundant *for decoding*, which is why the FIP says not to store a count. It
is not redundant for **verifying**, and that is the point: every input to the derivation above comes
from the same untrusted place as the bytes. An authenticated length turns "trust the reported blob
size" into "check it against a value a CEK holder committed to."

#### Why a length and not a count

A committed chunk count alone detects truncation only when the number of chunks changes. Remove 32 bytes from a
100-byte final chunk and the count stays the same; a range over an earlier chunk still authenticates.
An authenticated length commits to the exact size, so any added or removed byte changes the expected
total.

#### Encoding

With `P = plaintext_length` and `S = chunk_size`:

```text
N = max(1, ceil(P / S))     ← the max matters: ceil(0 / S) is 0, and empty input is one chunk
C = P + 16 × N              ← expected detached ciphertext length
```

When the caller supplies `contentLength`, the encoder knows `P` before writing the envelope. It
checks that `P` is a non-negative safe integer, that `N` is within the format range of
1 … 2³² − 1, and that `C` is a safe integer. It then **counts the plaintext bytes it actually
consumes** and fails if the total differs from the declared `P`. When the length is not known before
the envelope is written, the caller omits `contentLength` and the encoder omits `plaintext_length`.

The timing is better than "check at the end" suggests, because the encoder already holds one chunk
of lookahead: it cannot know a chunk is final until the next read returns, and the final chunk needs
`last_flag = 0x01`. So:

- an **overrun** fails the moment consumed bytes exceed `P`, before that chunk is emitted;
- at EOF the encoder compares consumed bytes against `P` while still holding the final chunk
  unencrypted, and emits it only on a match;
- on a mismatch the stream errors and **the final chunk never leaves**.

What can already have escaped is the header and the non-final chunks. The library cannot recall
those, so a sink must abort or discard the partial upload when the stream errors. Earlier chunks may
carry perfectly valid tags, but no retained chunk authenticates the *end* of the object, so the
partial output can never be accepted as a complete FEE object. Declaring
`contentLength` for a source whose length you cannot guarantee therefore still risks wasted
transfer; omit it when unsure and the object is valid, just without the commitment.

#### Decoding

When the field is present, recompute `N` and `C` from `P` and compare `C` against the observed
detached ciphertext length for the same object version. Reject a negative, non-integer or unsafe
`P`, a derived count outside the format range of 1 … 2³² − 1, an unsafe derived length
or offset, and any mismatch. A shorter ciphertext than `C` raises `TruncatedCiphertextError` and a
longer one raises `ExcessCiphertextError` (both subclasses of `InvalidCiphertextLengthError`); as
`P` is unauthenticated until a chunk tag verifies, these report a mismatch with the declared length
rather than proof of a transport failure. In streaming decryption `TruncatedCiphertextError` means
the input stream ended early; in range planning (`planRange` / `decryptRange`) it means the reported
`source.size` itself is shorter than declared (a short stored object rather than a transient read
cutoff). The mapping is unambiguous:
`P + 16 × max(1, ceil(P / S))` is strictly increasing in `P`, so one ciphertext length admits
exactly one valid `P`.

Like every other header field, `P` is readable before it is trustworthy. It becomes authenticated
only once a chunk tag over the protected header verifies.

The field must be protected. Otherwise an attacker could change it to match a shortened blob.
Protected placement also makes the field's absence trustworthy: removing it changes the AAD and
causes authentication to fail.

#### What it still does not give you

Objects without the field are checkable, just not for free — read the presumed-final chunk. If the
object was really longer, that chunk was sealed with `last_flag = 0x00` and opening it with `0x01`
fails the tag. For a nonempty object, a one-byte suffix range (`{ offset: -1 }`) forces that read.
An empty object has no plaintext byte to request, so it must be checked through whole-object
decryption; an empty range authenticates nothing.

| | Authenticated `plaintext_length` | Read the final chunk |
| --- | --- | --- |
| Cost | two integer computations | extra round trip, up to `chunk_size + 16` bytes |
| Needs the length known at encryption | yes | no |
| Works on unknown-length streams | no | yes |
| Detects sub-chunk truncation | yes | yes |

Neither proves a remote source **possesses** the bytes a reader has not asked for. A source can
report the right total and then refuse to serve later ranges; only reading them settles that.

Two consequences of the protected placement. The same plaintext encrypted with and without
`contentLength` produces different *ciphertext*, not merely a different envelope, because the
protected header feeds the AAD. And the field depends on the [single final-chunk
form](#one-final-chunk-form): `C = P + 16 × N` is exact only because each plaintext length has one
legal representation. If that rule were relaxed, an exact-multiple plaintext would have two valid
ciphertext lengths and this check would reject one of them.

Derive the layout from the blob size and compare the declared value against it, never the reverse.
The authenticated header must not decide which observed chunk is treated as last.

### One final-chunk form

The chunked scheme admits exactly one representation of any plaintext length:

| Plaintext | Final chunk |
| --- | --- |
| empty | one tag-only chunk of 16 bytes, at index 0, `last_flag = 0x01` — the whole object |
| an exact multiple of `chunk_size` | a **full** chunk of `chunk_size` plaintext bytes |
| anything else | the remaining 1 … `chunk_size − 1` bytes |

A zero-byte ciphertext body is invalid. A 16-byte final chunk is valid only when it is the sole
chunk; anywhere else it is an empty terminal chunk, which this profile neither writes nor accepts.
At the wire-format level, chunk count stays between 1 and `2^32 − 1`, indices run 0 … `count − 1`,
and the counter must not wrap. This library's lower operational limit is defined under
[Limits](#limits).

## Public interface

```ts
// ── recipient key distribution, exported as fee.recipients ─────────────────
namespace recipients {
  interface A256KWRecipient {
    readonly alg: typeof constants.ALG_A256KW // -5
    readonly kek: Uint8Array             // exactly 32 bytes, not all-zero
    readonly kid?: Uint8Array            // written to unprotected label 4
  }

  type Recipient = A256KWRecipient

  interface RecipientInfo {
    readonly index: number            // position in the wire recipient array
    readonly alg: number | string
    readonly kid?: Uint8Array
    readonly protectedBytes: Uint8Array
    readonly protected: ReadonlyMap<number | string, cose.CborValue>
    readonly unprotected: ReadonlyMap<number | string, cose.CborValue>
    readonly wrappedKey: Uint8Array
  }

  type Unwrapper = (
    recipients: readonly RecipientInfo[],
    signal?: AbortSignal
  ) => Promise<Uint8Array | undefined>

  interface A256KWKey {
    readonly kek: Uint8Array             // exactly 32 bytes, not all-zero
    readonly kid?: Uint8Array
  }

  interface A256KWUnwrapperOptions {
    readonly maxAttempts?: number        // positive safe integer; default 64
  }

  function createA256KWUnwrapper(
    keys: readonly A256KWKey[],
    options?: A256KWUnwrapperOptions
  ): Promise<Unwrapper>
}

// ── chunked encryption, exported at the root as fee.encrypt ─────────────────
// Use as source.pipeThrough(fee.encrypt(options)).
function encrypt(options: ChunkedEncryptOptions): ReadableWritablePair<Uint8Array, Uint8Array>

interface ChunkedEncryptOptions {
  cek: Uint8Array                   // exactly 32 bytes, not all-zero
  chunkSize?: number                // 4 KiB … 16 MiB, default 256 KiB
  contentType?: string | number     // tstr / uint; a number must be a non-negative safe integer
  appMetadata?: AppMetadata
  recipients?: readonly recipients.Recipient[] // non-empty ⇒ COSE_Encrypt (tag 96); [] is rejected
  contentLength?: number            // writes plaintext_length, verified against
                                    // bytes consumed
}

// ── chunked decryption, exported at the root as fee.decrypt / fee.decryptWith
// Use as encrypted.pipeThrough(fee.decrypt(cek)).
interface DecryptOptions {
  signal?: AbortSignal
}

function decrypt(
  key: Uint8Array | KeyResolver,
  options?: DecryptOptions
): ReadableWritablePair<Uint8Array, Uint8Array>
function decryptWith(
  unwrapper: recipients.Unwrapper,
  options?: DecryptOptions
): ReadableWritablePair<Uint8Array, Uint8Array>

// Derives or fetches the CEK from the decoded envelope, e.g. from a salt and
// scope in appMetadata. Called at most once, after the envelope decodes and
// before any chunk is decrypted, with the same EnvelopeInfo parse() returns
// and an AbortSignal that aborts if the stream is cancelled, aborted (including
// via options.signal), or fails (never on successful EOF). That info is
// unauthenticated: check it (an allowed scope, say) before fetching a key. FEE
// borrows the returned bytes only long enough to import them into a
// non-extractable CryptoKey and never zeroes the caller's buffer; the caller
// owns every key it returns — including one FEE discards after cancellation —
// and should zero it once the stream settles.
// A resolver failure becomes KeyResolutionError unless the signal aborted; an
// invalid key, InvalidKeyError.
type KeyResolver = (info: EnvelopeInfo, signal: AbortSignal) => Promise<Uint8Array> | Uint8Array

// ── whole-object AES-GCM (scheme 1), exported as fee.aesGcm ─────────────────
namespace aesGcm {
  interface EncryptOptions {
    cek: Uint8Array
    contentType?: string | number
    appMetadata?: AppMetadata
    recipients?: readonly recipients.Recipient[]
  }

  function encrypt(
    plaintext: Uint8Array,
    options: EncryptOptions
  ): Promise<Uint8Array>

  function decrypt(encoded: Uint8Array, cek: Uint8Array): Promise<Uint8Array>
  function decryptWith(encoded: Uint8Array, unwrapper: recipients.Unwrapper): Promise<Uint8Array>
}

// ── inspection, no key required, exported at the root as fee.parse ──────────
interface ParseOptions {
  signal?: AbortSignal
}

function parse(source: Uint8Array | RandomAccessSource, options?: ParseOptions): Promise<EnvelopeInfo>

interface EnvelopeInfoBase {
  contentType?: string | number     // tstr / uint; a number must be a non-negative safe integer
  appMetadata?: AppMetadata
  recipients: recipients.RecipientInfo[]
}

// Only chunked envelopes expose cached parameters because only they support
// range decryption. Scheme 1 is decrypted as one complete object.
type EnvelopeInfo =
  | (EnvelopeInfoBase & { scheme: 'aes-gcm' })
  | (EnvelopeInfoBase & { scheme: 'chunked'; params: ChunkedEnvelopeParams })

// ── range decryption, exported at the root ──────────────────────────────────
interface RangeDecryptOptions {
  params?: ChunkedEnvelopeParams
  signal?: AbortSignal
}

function decryptRange(
  source: RandomAccessSource | Uint8Array,
  cek: Uint8Array,
  range: ByteRange,
  options?: RangeDecryptOptions
): Promise<RangeResult>

// Same, recovering the CEK through an unwrapper (tag 96 only), like decryptWith.
function decryptRangeWith(
  source: RandomAccessSource | Uint8Array,
  unwrapper: recipients.Unwrapper,
  range: ByteRange,
  options?: RangeDecryptOptions
): Promise<RangeResult>

interface ByteRange {
  offset: number      // negative ⇒ suffix, e.g. -1024 is the last 1024 bytes
                      // HTTP-like: an empty range, an offset at or past the end, and any
                      // range on an empty object are rejected; an overlong end or suffix
                      // is clamped
  length?: number     // omitted ⇒ to end of plaintext
}

interface RangeResult {
  stream: ReadableStream<Uint8Array>
  rangeLength: number                                // bytes this read emits — Content-Length
  totalPlaintextLength: number                       // whole object — Content-Range total
  ciphertextSpan: { offset: number; length: number } // what will actually be fetched
  includesFinalChunk: boolean                        // the requested span *includes* the presumed
                                                     // final chunk; its last_flag is authenticated
                                                     // when that chunk is read from the stream.
                                                     // Length-mismatch detection can still apply
                                                     // when this is false.
}

interface RandomAccessSource {
  /** Exact size of the encoded FEE object: envelope plus detached ciphertext. */
  readonly size: number

  /** Open the half-open byte range [offset, offset + length). */
  openRange(offset: number, length: number, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
}

// ── cached chunked-envelope parameters ──────────────────────────────────────
// These show the values callers may inspect. Construction, runtime recognition,
// and persistence are implementation choices subject to the requirements below.
interface ChunkedEnvelopeParams {
  readonly scheme: 'chunked'
  readonly headerLength: number
  readonly chunkSize: number
  readonly plaintextLength?: number
}

// ── also exported ───────────────────────────────────────────────────────────
// fee.cose.decodeEnvelope   decode-only envelope parsing
// fee.constants             curated public constants (algorithm ids, limits)
// KeyResolver, AppMetadata, CborValue and the interfaces above as root types
```

The streaming `encrypt`, `decrypt`, and `decryptWith` functions accept only the chunked scheme. The
one-shot `aesGcm` functions accept only scheme 1 and reject a chunked envelope.

`aesGcm.decrypt` accepts `COSE_Encrypt0` (tag 16) and `COSE_Encrypt` (tag 96) when the caller supplies
the CEK. The envelope tag selects the AAD context. `aesGcm.decryptWith` obtains the CEK from a
recipient record.

An unwrapper receives all structurally valid recipients in wire order. The recipient view is an
isolated snapshot: clearing `kid`, `wrappedKey`, protected bytes, or nested parameters cannot modify
the caller's encoded envelope or the decoder's retained maps. This matters for adapters that clear
temporary key material after use.

Returning `undefined` means no recipient could provide a CEK. Throwing aborts key recovery and is
reported as `RecipientUnwrapError`, with the original error as its cause. Work performed inside a
custom unwrapper, including its own retry or attempt policy, belongs to that adapter. A built-in
algorithm helper owns the limits for cryptographic operations it performs itself.

`recipients.createA256KWUnwrapper` builds the built-in A256KW helper. It imports every KEK once, before
the returned promise settles; callers may clear their KEK bytes after it settles. Each call to the
resulting unwrapper tries candidates in wire order: for a recipient carrying a `kid`, keys whose `kid`
matches exactly are tried before kid-less (wildcard) keys, and a key with a different `kid` is never
tried; a kid-less recipient tries every key. A recipient using an algorithm other than A256KW is skipped
without counting an attempt. Attempts are capped per call by `maxAttempts` (default 64); exceeding the
cap throws `RecipientAttemptLimitError`, which `decryptWith` surfaces as `RecipientUnwrapError` with
that error as its cause.

Every `decryptWith` form validates a returned CEK as exactly 32 bytes and non-zero before using it. A
tag-16 envelope has no recipients, so `decryptWith` fails with `NoUsableRecipientError` without calling
the unwrapper; it is not an unsupported content scheme.

### Input ownership

Operations borrow caller inputs while they may still read them. Callers MUST NOT modify plaintext,
encoded bytes, keys, recipient objects, or metadata until the returned promise settles. The library
does not modify or zero caller-owned inputs and does not retain key bytes after the operation
settles; raw keys are borrowed only long enough to import them into a non-extractable `CryptoKey`
(unless recipient wrapping requires extractability), and callers own the buffers and may zero them
afterward. Values retained
beyond a call or passed to an unwrapper are copied where needed. Byte inputs passed to Web Crypto
MUST be backed by an ordinary `ArrayBuffer`; a `SharedArrayBuffer`-backed view is rejected with the
relevant input error.

Streaming operations follow the same rule, with the stream in place of the promise: option buffers
(CEK, recipient KEKs and kids, metadata) stay borrowed until the returned stream closes or errors, and
may be read as late as its first read. A source block may be reused once its `write()` resolves. A key
returned by a `KeyResolver` or custom `Unwrapper` is caller-owned and borrowed the same way as a
directly passed one: the library borrows the bytes only long enough to import them into a
non-extractable `CryptoKey`, never zeroes the buffer, and skips validation and import if the stream
or signal aborted before recovery settled. The caller owns every key it returns — including one the
library discards after cancellation — and should zero it once the operation settles. When the
built-in unwrapper from `recipients.createA256KWUnwrapper`
is passed directly to `decryptWith`, `decryptRangeWith`, or `aesGcm.decryptWith`, the library zeroes
its own temporary unwrapped key buffer after importing it (and on any abort or validation discard
path), and skips raw export if aborted before export.

Range reads split the two: the CEK is borrowed until the `decryptRange` promise settles, since the key
is imported before it resolves, and the source is borrowed until the result stream closes or errors.
When `options.signal` is supplied to `decrypt`, `decryptWith`, `decryptRange`, or `decryptRangeWith`,
its abort listener retains the stream (and, for range reads, its `source`) until the stream settles
or `signal` aborts; callers sharing a long-lived `AbortSignal` should consume or explicitly cancel
unused streams (or use an operation-scoped signal).

### Random-access source contract

One `RandomAccessSource` instance represents one immutable encoded FEE object. Its `size` and every
range opened from it MUST refer to that same object version. An HTTP adapter can meet this contract
with an immutable CID URL, an ETag plus conditional requests, or another storage-specific version
identifier. Those transport details stay outside this module.

`size` MUST be a non-negative safe integer no greater than the 64 GiB encoded-object limit.
`openRange(offset, length)` uses a zero-based offset and a byte count, not an inclusive end. Both
arguments MUST be non-negative safe integers and their sum MUST NOT exceed `size`. The returned
stream MUST produce exactly `length` bytes and then close, or fail. The library checks the byte
count and rejects a short or oversized response rather than interpreting it as a different layout.

When envelope parameters are not supplied from cached params, the library reads contiguous spans from
offset zero, doubling from 4 KiB up to the 1 MiB envelope limit, and never re-reads bytes it already
has. It cancels the rest of a span once the envelope completes, and a structural error stops it before
another span is opened. After calculating the requested chunk span, it opens that one contiguous span
on the result stream's first read and authenticates one chunk at a time. This gives a remote adapter
one ciphertext range request (reading an uncached envelope may take a few more, all contiguous), and
keeps chunk framing bounded by one chunk; the envelope buffer and the source's own blocks are extra. A
`Uint8Array` input is adapted internally to the same interface.

A response with extra bytes after the requested length is rejected before the last chunk's plaintext
is released. Errors from the source's own stream propagate unchanged, and a failure while reading an
opened range cancels that stream. An `openRange` that fails before returning a stream has nothing to
cancel. Cancelling a range read never waits on a pending `openRange`; a stream that arrives
after cancellation is cancelled too. When `options.signal` is passed to `parse`, `decryptRange`, or
`decryptRangeWith`, that signal is forwarded to `openRange` during envelope setup (omitted when
none is provided) and to any `Unwrapper`, aborts setup or errors an active result stream with the
exact `signal.reason`, cancels active or late-arriving source streams, and discards late key results
without importing them. For ciphertext spans opened by `RangeResult.stream`, the stream always passes
its own stream-scoped `AbortSignal` to `openRange`, which mirrors `options.signal` when supplied and
also aborts if the result stream is cancelled or fails. Adapters that ignore the third `signal`
argument remain supported; stopping a hung transport request itself is still up to the adapter.

The source contract provides consistent layout input; it does not authenticate the source. The
library still treats `size` and returned bytes as untrusted, validates all derived offsets, and
releases plaintext only after the corresponding AES-GCM tag verifies.

### Cached chunked-envelope parameters

Cached parameters let a store skip reading a chunked envelope before each range request. They
contain no CEK and expose only values already visible in the encoded envelope. Scheme 1 has no
cached parameter type because it does not support range decryption. `parse` creates them, and they
live in memory only: persisting and restoring them is not implemented.

Params must be used with the same immutable object version they came from. A mismatch is not
guaranteed to be caught: most fail authentication, but versions that differ only outside the
protected header and the chunks read can still decrypt.

The implementation must guarantee:

- **Protected parameters come from the decoded envelope's original protected bytes, not a separate
  caller-supplied copy.** The library retains that envelope for range reads and builds their AAD from
  its original protected byte string, without re-encoding it. `chunkSize` and `plaintextLength`
  come from its protected header; `headerLength` measures the whole envelope, including framing and
  recipients. Checking that cached parameters belong to a particular object requires reading that
  object's envelope.
- **Range decryption accepts only library-created parameters.** A look-alike object with the same
  public fields is rejected.
- **If parameters are persisted, restoration treats them as untrusted input.** Its format must be
  versioned; restoration must reject unsupported versions and limits, copy retained mutable bytes,
  and validate protected headers as a fresh parse would.

## Streaming

```mermaid
flowchart LR
    S["source<br/>ReadableStream"] --> T["encrypt()<br/>writable → readable"] --> D["sink<br/>(upload / disk)"]
```

**Only the chunked scheme has chunk-bounded content processing.** Encryption and whole-object
decryption hold about two chunks for final-chunk lookahead. Range decryption frames one chunk at a
time because the object's size establishes the layout up front. At the 256 KiB default, that is
about 512 KiB and 256 KiB of chunk buffering, respectively. Decryption also buffers the envelope
(up to 1 MiB); caller-provided input blocks and Web Crypto allocations are additional. Output is
produced as the consumer reads it, so a slow sink slows the source. The streaming reader releases
plaintext only after its chunk tag verifies and determines finality from the end of input, never
from the header.

**Scheme 1 is a one-shot operation.** Its API accepts and returns `Uint8Array` rather than presenting
a stream that secretly buffers the whole object. It authenticates the entire ciphertext under one
tag, `crypto.subtle.decrypt` requires the complete ciphertext, and plaintext cannot be released
before that tag verifies.

This profile limits scheme-1 plaintext to **64 MiB**. This is a conservative library limit, not a COSE
or NIST limit. [NIST's per-message GCM bound](https://nvlpubs.nist.gov/nistpubs/legacy/sp/nistspecialpublication800-38d.pdf)
is just under 64 GiB, but that cryptographic bound does not mean a browser or Node.js process can
safely buffer an object of that size. A whole-object operation may hold its input, output, and Web
Crypto's internal buffers at the same time, and actual allocation limits vary by runtime. The cap
gives callers predictable behavior while keeping scheme 1 useful for small objects; larger objects
use the chunked scheme.

A stream that fails part-way leaves whatever it already emitted incomplete. The sink must discard
it: partial output is not a shorter valid object.

Runtime requirements: `crypto.subtle`, `crypto.getRandomValues`, `ReadableStream`,
`WritableStream`. No `Buffer`, `fs`, `path`, or `process`; no Node built-ins anywhere.

## Security properties

**What one verified tag authenticates:** that chunk's ciphertext (or, for scheme 1, the whole
ciphertext), the content protected header in full (`alg`, `typ`, `iv`, `content_type`,
`chunk_size`, `plaintext_length` when present, `app_metadata`), and that chunk's position and
finality via its nonce. It does **not**
authenticate chunks that have not been read, nor the recipient array — see below.

**Nothing is authenticated before that point.** Parsing is not verification. Every value a caller
can read from a decoded envelope — including `chunk_size`, `plaintext_length`, `content_type`, the
IV, and anything in `app_metadata` — is an unverified input until an AEAD tag over the relevant chunk succeeds. Values
read early MAY steer bounded parsing and retrieval; they MUST NOT be treated as assertions. The
library does not interpret application metadata, and a caller must not act on it before a tag
verifies.

A `KeyResolver` runs on this unauthenticated info, so a crafted envelope chooses which key it looks
up. The tag still protects the plaintext, but a resolver should check the info (an allowed scope, for
example) before fetching or deriving a key.

**Authentication failures are intentionally indistinguishable.** The library cannot tell whether
the CEK was wrong or the protected headers, ciphertext, or authentication tag were changed. These
cases produce the same authentication error.

**An authenticated plaintext CID is still only a claim.** If `app_metadata` carries a CID, a
successful tag proves a CEK holder wrote that value — not that it describes the plaintext. Checking
that the decrypted bytes actually hash to it is a separate step the caller must perform.

**Content tags do not authenticate the recipient array.** Recipient entries sit outside the content
AAD, so their order and membership can change without invalidating any chunk tag, provided the
content AAD is untouched and a usable recipient remains. Recipient algorithms supply their own key
and header protection. A recipient list is therefore not an authenticated access-control policy.

**Successful decryption proves possession of the CEK, and nothing more.** It does not establish who
produced the object, that the sender was authorised, or that a CEK holder could not have produced a
different, equally valid envelope. Applications needing sender authentication or authorisation need
a mechanism defined outside this format.

**A range read authenticates only the chunks it touches.** Without `plaintext_length`, a range
short of the final chunk cannot detect truncation. `includesFinalChunk` says the range will read the
presumed final chunk; its `last_flag` is checked only when that chunk's tag verifies. A one-byte
suffix range makes that check for a nonempty object.

With `plaintext_length`, range decryption compares the committed length with the source size before
fetching any ciphertext, and fails on a mismatch. The first chunk tag that verifies then confirms the
header the comparison used. This detects a length mismatch, not whether the source will serve unread
bytes. See [`plaintext_length` and truncation](#plaintext_length-and-truncation).

**Metadata is public.** Algorithm, parameters, content type, application metadata and the number
and type of recipients are all readable without any key.

### CEK responsibilities

The caller — either the application or a separate key-management library — supplies the CEK. A new
secret CEK for each whole-object encryption is RECOMMENDED. A key-management profile may instead
reuse a derived CEK, but it owns the rules for repeated encryption, nonce use, and per-key limits.
Sending existing encrypted bytes again is not a new encryption.

FEE checks that the CEK is exactly 32 bytes and not all-zero, including after recipient unwrapping.
It does not generate application CEKs or track their use, so it cannot tell whether a valid-looking
key is secret, unpredictable, or fresh.

One encryption uses the same CEK for all its chunks. The library gives each chunk a distinct nonce,
as described under [Nonce generation](#nonce-generation).

## Limits

| | |
| --- | --- |
| CEK | exactly 32 bytes and all-zero rejected; freshness and reuse are caller-managed |
| Chunk size | every integer from 4 KiB through 16 MiB is supported; default 256 KiB |
| Chunk count | between 1 and 2³² − 1; the 64 GiB object limit binds first |
| Chunked object | encoded envelope plus detached ciphertext must not exceed 64 GiB |
| Scheme 1 | 64 MiB plaintext; one-shot API |
| Envelope | 1 MiB decode ceiling; no separate collection item-count limit |
| Chunked streaming memory | ≈ 2 × chunk size for encrypt and whole-object decrypt, 1 × for range; reads also buffer up to 1 MiB for the envelope, plus external buffers |

The 64 GiB chunked limit applies to the complete encoded object: envelope plus detached ciphertext,
including every 16-byte chunk tag. Encryption fails before emitting a chunk that would cross the
chunk-count or encoded-size limit. Encryption and decryption both reject a derived count above
2³² − 1, whether `plaintext_length` is present or absent. Decryption also rejects a
reported object size above 64 GiB before fetching its ciphertext; as with other pre-authentication
metadata, that reported size remains untrusted until an AEAD tag authenticates the protected
headers.

The chunk-count limit comes from the format's 32-bit chunk index. Chunk indices start at zero, end
at `chunk_count - 1`, and never wrap. Scheme 2 makes one random base-nonce choice for an object and
derives the chunks' 12-byte AES-GCM nonces from that base, the index, and the final flag. The chunks
are not separate random-IV choices, so the random-IV invocation limit in
[SP 800-38D §8.3](https://doi.org/10.6028/NIST.SP.800-38D) is not used as the chunk-count limit. If a
CEK is reused across encryption attempts, the key-management profile MUST define and enforce how
many attempts may use that CEK. The library generates each base nonce but cannot track CEK use
across separate calls.

In practice the object and chunk-size limits bind much earlier. A 64 GiB encoded object holds about
16,711,935 chunks at the 4 KiB minimum, 262,128 at the 256 KiB default, and 4,095 at 16 MiB. If the
object limit, chunk-size range, or CEK policy changes, the AES-GCM data and authentication limits
must be reviewed again rather than inferred from chunk count alone.

### Lengths and offsets are safe integers

The layout limits can jointly describe an object this library cannot address: 2³² − 1 chunks at the
16 MiB maximum chunk size is 64 PiB, while `Number.MAX_SAFE_INTEGER` is about 8 PiB. Past that a
`number` stops representing consecutive integers, so a length or offset rounds *silently* —
arithmetic keeps working and yields the wrong byte range instead of an error.

> Plaintext length, ciphertext length, blob size, and every derived offset MUST be safe integers.
> A layout exceeding `Number.MAX_SAFE_INTEGER` is rejected explicitly at encode and at decode.

The operational 64 GiB object ceiling is far below the safe-integer boundary. The larger arithmetic
rules still matter when rejecting envelopes whose declared values describe unsupported layouts.

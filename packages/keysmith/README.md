# @filoz/keysmith

Deterministic key derivation for robust, recoverable encryption of data on
Filecoin Onchain Cloud.

Keysmith is designed for use with the Filecoin Encryption Envelope (FEE).
Pieces encrypted this way consist of a public envelope followed by encrypted
bytes when stored with a storage provider.

Keysmith provides a mechanism for generating piece encryption keys in a
derivation tree rooted in the owner's wallet, enabling fine-grained
sharing of sections of a payer’s datasets without introducing a key storage
problem: keys can be recovered with the owner's wallet, compatible deterministic
signing, and the encrypted pieces and their envelopes.

Keysmith **generates and derives keys**. It does not encrypt: hand the key
it gives you to FEE ([`filecoin-encryption-envelope`](https://www.npmjs.com/package/filecoin-encryption-envelope))
along with your envelope metadata, and upload that through the Synapse SDK
like any other bytes. When reading, FEE asks Keysmith for the key once it has
read the envelope: see `keyResolver`.

```text
your app ──▶ @filoz/keysmith ──key──▶ FEE (envelope) ──bytes──▶ @filoz/synapse-sdk ──▶ FWSS + Curio
```

## Install

```bash
pnpm add @filoz/keysmith
```

Requires `viem` 2.x as a peer dependency. Works in Node.js and browsers; in a browser it
needs a secure context (HTTPS or localhost) for WebCrypto.

## Changes from 0.1.0

0.2.0 is one breaking release that writes and reads format 2 only: 0.1.0 data (which called a group key a *keyspace* and a group a *scope*) is not readable, is refused with a clear error.

## Development

```bash
pnpm --filter @filoz/keysmith build
pnpm --filter @filoz/keysmith test     # node + browser
```

`test/vectors.json` pins the outputs for fixed inputs (the well-known Anvil development
keys). If a change alters any of them, existing keys would be orphaned. Other
implementations (Curio, the Go port) test themselves against the same file. It also pins the
refusals of data from 0.1.0.

`test/claims-vectors.json` does the same for claim chains: presentations a gating provider
must serve or refuse (with the step that refuses them), the EIP-712 type strings, and the
digests of a link and a request, for implementations in other languages.

Both files were produced by this implementation (FIP-1253 draft). Regenerate them with
`node scripts/generate-vectors.ts` from this directory; it is deterministic, and the tests read
the JSON rather than run the script.

## Core concepts

- **Group key** is the top level concept: the group key forms the root of the
tree. The group key binds back to the owner's wallet. Anyone holding the
group key can ultimately decrypt any Piece underneath it.
- **Groups** are intermediate nodes on the tree: just like access labels in other
security protocols they are highly flexible and user/application-defined, and
can model metaphors like ‘subfolders’, or ‘roles’, ‘security classification’.
Any of these metaphors (and more!) work, but it would be very dangerous to try
to mix them! Anyone holding a group's key can **read and write** pieces below that
group in the tree, but cannot go up or sideways, allowing apps/users to limit
access to different session keys/apps.
- **Pieces** are all encrypted with a unique key (still deterministically
derived from their group key or group), enabling sharing of individual pieces
of data with others on a safe, ad-hoc basis.

**There is no subdivision below the Piece level**.

| Term | Meaning |
| --- | --- |
| **group key** (`groupKey`) | The secret root key of one tree, derived from the owner's wallet signature |
| **group key id** (`groupKeyId`) | The public 16 random bytes that name a group key: `foc/gkid` in envelopes and dataset metadata. Not a key |
| **group** | A named subtree, such as `'agent-memory'` or `'top-secret/secret'` |
| **a group's key** | The key for one group, from `keyForGroup` |
| **piece key** | The key for one piece |

| API name | Wire name |
| --- | --- |
| Holding `'groupKey'`; `grantDescriptor(ref, 'groupKey')` | grant node `'groupKey'` |
| Holding `{ group }`; `grantDescriptor(ref, 'group:<path>')` | grant node `'group:<path>'`, piece label `foc/group` |
| Holding `{ piece }` | grant node `'piece:<salt>'` |
| `groupKeyId` | `foc/gkid`; EIP-712 `groupKeyId` |
| `groupKeyCommitment` | `foc/kc` (without `v2.`); EIP-712 `groupKeyCommitment` |
| `GroupKeyMessage { owner, groupKeyId }` | EIP-712 `GroupKey { owner, groupKeyId }` |

**Group key initialization signs twice by default to verify deterministic signing.**
Reopening with a recorded commitment signs once. Applications can cache keys or
grants for agent sessions, but recovery requires the owner's wallet, a compatible
deterministic signer, and access to the encrypted pieces and their envelopes.

**Keys are shared by wrapping an encryption key** (any layer of the hierarchy)
under the recipient’s public key (e.g. a key derived from a session private key) into a
structured grant object: about 190 bytes of CBOR.

**Fetching can be gated with the same names.** A share can travel with a signed
*claim chain* proving that a particular session key was granted access to a
given group. It can be verified offline against the piece's FEE metadata.
See [Authenticated grants](#authenticated-grants-claim-chains).

**Each piece’s FEE envelope contains sufficient metadata to identify which
key is needed to decrypt it**, so even if the Piece migrates out of its original
FWSS dataset or was written prior to a key rollover it can be reopened by
suitably authorized actors.

## Group keys

Keys belong to a **group key**, named by a **group key id**: 16 random bytes the client
chooses, which every envelope carries. The id is deliberately independent of FWSS datasets:
replication and repair can put copies of a piece into other datasets, on other
providers, sometimes paid for by other accounts — so tying to FWSS-chosen
identities could lead to issues with recovering keys later. With a user-selected
group key id every copy of a Piece opens with the same key wherever it is fetched
from.

The default choice is one group key per dataset, with the application recording the
group key id (and its commitment) in the dataset metadata when it creates the dataset,
so it never has to remember it.
WARNING: Synapse does not do this for you: the application must pass it through.
Applications can diverge from this behavior if they have good reason to, but
must then make sure to keep track of group keys and know which to use at any given
time.

To re-key, or maintain a hard separation between different sections of data,
simply make a new group key: its keys are then unrelated to the old ones.
Record its id in the metadata when creating a dataset so it can be read
back from the chain.

**IMPORTANT**: Initializing a group key requires the owner's wallet to sign a
specially crafted message twice by default. Once the group key is
available, keys beneath it can be derived without further wallet signatures.
Delegates receive keys through grants. Because this scheme demands deterministic
signatures, signing must happen in a wallet or library that supports RFC 6979.
Keysmith checks this behavior before returning a root group key.

## The key derivation tree

Each group key is the root of its own tree. From it are derived the keys of **groups**
— access labels such as `agent-memory` or `super-secret` — and from either of
those, keys for individual Pieces.

A group is a user/application-chosen access label (string) such as
`agent-memory` or `super-secret`. Groups are the intermediate nodes of the
derivation tree, between the all powerful root and single Pieces and allow
delegation of portions of the entire group key to non-owner actors, processes,
agents or whatever.

Keysmith is unopinionated about how groups are used. The `/` separator allows
specification of sub-groups and finer divisions. A group name is an input to key
derivation, so it must be spelled exactly one way: each segment is 1 to 32 of
`a-z`, `0-9`, `.`, `_` and `-`, starting with a letter or digit, and a path has
at most 8 segments and 128 bytes, `/` included. Keysmith refuses anything else
with `bad-group` rather than fixing it up, so a lookalike (`Team`, `team\u200b`,
a Cyrillic `а`) never derives a different key by accident. Group names are
public: they appear in grants and in each piece’s `foc/group` label.

A group’s key is derived from its parent’s key, so **holding a group means you can
access all data and sub-groups beneath it, but nothing above or beside it**.
Examples:

- Clearance levels/MLS: `top-secret` contains `top-secret/secret`, which contains
`top-secret/secret/official`. A holder of `top-secret/secret` can grant an agent
access to `top-secret/secret/official` and they can happily operate in that
`official` layer without being able to walk back up the tree.
- Naive RBAC: `super-admin` contains `super-admin/admin`, which contains
`super-admin/admin/user`. A holder of `super-admin` can grant a session key access
to `super-admin/admin` and they can happily manage `users` without being able to
walk back up the tree.

This may look counter-intuitive, starting at most privileged and walking outward,
or specifying the whole `top-secret/secret/official` rather than just `official`,
but the way the crypto and grants work saves the entire path to look at and verify
where the grant came from (all the way back to the root) but the actual node key
shared is only the last element of the path. So you can verify up, but only derive
and decrypt down.

## Metadata handling

Keysmith requires no additional key storage: encryption grants can be handled
in whatever way the application currently handles its session keys. It does,
however, use public key recovery metadata in two places:

| Where | Keys | Written | Needed to decrypt? |
| --- | --- | --- | --- |
| FEE envelope (`pieceMetadata`) | `foc/v`, `foc/own`, `foc/gkid`, `foc/group`, `foc/salt` | per piece | **yes** — this is what `keyForEnvelope` reads, and the source of truth |
| FWSS dataset metadata | `foc/gkid`, `foc/kc` | once, at `createDataSet` | no — lets a client list its group key ids from the chain, and check its key before decrypting |

### Format

There is one format, `foc/v` `2`. Envelope labels are authenticated by FEE (they go into the
AEAD), and nodes are signed, so what is stored or issued can never be edited.

| Label | |
| --- | --- |
| `foc/v` | `2` |
| `foc/own` | The group key owner, lowercased |
| `foc/gkid` | The group key id |
| `foc/group` | The group path (optional) |
| `foc/salt` | The piece's salt |

`readPieceMetadata(metadata)` parses the labels into `{ owner?, groupKeyId, group?, salt }`; use
it instead of reading the labels yourself. Any other `foc/v` is refused with a clear error.
Types: `PieceMetadataV2`, and `PieceMetadata`, an alias of the format written today. A future
format adds a `PieceMetadataV3` and repoints the alias. Keysmith owns the `foc/` prefix.

#### Data sets

A data set records the group key id as `foc/gkid`, and the commitment as `foc/kc` (`v2.<32 hex>`).
Look the id up with `groupKeyIdOf(dataSetMetadata)` rather than reading the key: it returns the id
canonical (or `undefined`, including for a keysmith 0.1.0 data set, or throws if the value is malformed).
`undefined` does not mean "not encrypted": a data set recording `foc/ks`, or a `v1.` `foc/kc`, is a keysmith 0.1.0
encrypted data set, and an app should not add new data to it.
Write the metadata with `dataSetMetadata(ref, commitment)`. Synapse reuses a data set only on an exact metadata match,
so to keep adding to an existing data set, pass that data set's own metadata as it is rather than
rebuilding it.

#### Grant nodes

A grant node names what a grant unlocks. It is signed (the `ReadGrant` `node` field) and bound
into a wrapped grant's AAD, so a received node string is never rewritten:

| Node | Unlocks |
| --- | --- |
| `'groupKey'` | The whole group key |
| `'group:<path>'` | One group, and the groups beneath it |
| `'piece:<salt>'` | One piece |

`canonicalNode(node)` is the canonical spelling, and `holdingOf(grant)` maps a node to what is
held. Keys never depend on a label name or a node prefix.

#### Wire strings

These are signed or hashed, so changing one changes every key.

| What | Value |
| --- | --- |
| EIP-712 domain | `{ name: 'Filecoin Encryption', version: '2' }` |
| EIP-712 group key type | `GroupKey{owner: address, groupKeyId: bytes16}` |
| EIP-712 claim types | `ReadGrant`, `ReadRequest`, `ReadScopeRequest` (see [Claims on the wire](#claims-on-the-wire)) |
| HKDF info, group key | `foc/acl/group-key/v2` |
| HKDF info, a group's key | `foc/acl/group/v2` + group name |
| HKDF info, piece key | `foc/acl/piece/v2` + salt |
| HKDF info, wrap | `foc/acl/ecdh/v2`, `foc/acl/wrap/v2` |
| HKDF info, commitment | `foc/kc/v2` |
| Object versions | envelope `foc/v` 2, grant `v` 2, claim link `v` 2 (also in the signed `ReadGrant`), delivery and presentation 2 |

- **No key material lives on chain.** The group key id is public by design; the commitment is a one-way function of a key that is never published.
- **Every piece names its owner.** A provider implementing gated retrieval can use `foc/own` to check that a grant chain is rooted at that owner. This field is for verification, not key derivation; setting it does not enable retrieval gating automatically.
- **All you need when you need it:**
  - When **reading**, the envelope metadata is enough for the caller to know which of
    their derived/granted keys they need to decrypt.
  - When **writing**, the dataset metadata is enough for the caller to derive the
    right encryption key for their new Piece.
- **Group names travel in the clear.** The reader needs them to derive, so an observer
learns which pieces are `super-secret`, and with a tree, the shape of the hierarchy.
If that matters to you, use opaque group ids and map them at the application layer.

The dataset entries also help a writer that has no envelope to draw from yet: it can learn
a dataset's group key id before adding to it. Like all FWSS metadata they are public, so the
group key id goes on chain; no key does.

## Initializing a group key

Starting a group key and rooting it in the wallet requires 2 wallet signatures
(one to generate the key and the second to verify determinism).

To initialize and write an initial piece to a new dataset:

```ts
import * as Keysmith from '@filoz/keysmith'

const ref = {
  owner: account.address,
  groupKeyId: Keysmith.newGroupKeyId(), // or reuse an existing one
}

// For a new group key the wallet signs twice, so Keysmith can check it signs
// deterministically. The signature itself stays inside the call; you get the
// group key, a public commitment, and a descriptor of exactly what was signed.
const { groupKey, commitment, descriptor } = await Keysmith.deriveGroupKey(account, ref)

// Write the way a delegate does: the group key id comes from what was signed,
// so a stale key or a mistyped ref cannot produce an envelope nobody can open.
const target = Keysmith.writeTarget(descriptor, groupKey, 'agent-memory')
const salt = Keysmith.newSalt()
const key = Keysmith.pieceKey(target.key, salt) // hand to FEE
const metadata = Keysmith.pieceMetadata(target.ref, { salt, group: target.group }) // goes in the FEE envelope
const encrypted = plaintext.pipeThrough(fee.encrypt({ cek: key, appMetadata: metadata })) // upload these bytes

// Record the group key id and commitment in the createDataSet call you were making anyway:
//   metadata: Keysmith.dataSetMetadata(ref, commitment)
```

## Sharing

Collaboration in a dataset requires multiple actors to have access to the same
set of encryption keys. These keys are shared through *grants*, consisting of
essential metadata and a node key wrapped to a recipient's public key.
Nothing is written on chain: the application is responsible for distributing
the grant once it is made.

The recipient needs a secp256k1 **private key in hand** to open it — a session
key, or any service or agent holding a local key.

ℹ️ NOTE: Build grants with `grantDescriptor()` rather than filling the structure
by hand. The descriptor is the grant's authenticated data, compared byte for byte,
so it must be constructed with its precise canonical form.

ℹ️ NOTE: Because shared keys are symmetric and deterministic, sharing the key in
this way also enables a suitably permissioned delegate to *write* encrypted data
under that group as well as read. However, write access (`addPieces`) is separately
access controlled in FWSS. The application must keep session-key write permissions
aligned with encryption grants; FWSS does not synchronize them automatically.

### Grants on the wire

`wrapTo` returns the grant as an object; `encodeGrant` turns it into bytes to send
or store, and `decodeGrant` reads them back. `unwrapWith` takes either.

```text
grant = {                 ; a CBOR map
  0 => 2,                 ; v: version 2 implies ECDH-ES + A256GCM over secp256k1
  1 => tstr,              ; node: "groupKey" / "group:<path>" / "piece:<salt>"
  2 => bstr .size 20,     ; owner
  3 => bstr .size 16,     ; group key id
  4 => bstr .size 65,     ; epk, the ephemeral public key, uncompressed
  5 => bstr .size 12,     ; iv
  6 => bstr .size 48,     ; ct: the wrapped node key and its tag
  * tstr => any,          ; informational, e.g. "pieceCid": not authenticated
}
```

The authenticated data is `[v, node, owner, groupKeyId]` as deterministic CBOR
(RFC 8949 §4.2.1), with the owner and group key id as bytes, so every implementation
builds the same bytes. `decodeGrant` accepts only canonical CBOR: no indefinite
lengths, duplicate keys, tags, trailing bytes or unknown numbered fields. It re-encodes
what it decoded, so a float `v` or map keys out of order are refused too, including a
grant inside a delivery.

When sending a grant to a recipient over a text channel, use a safe
deterministic encoding such as Base64.

### Sharing the entire group key

```ts
// Current custodian, sharing out the whole group key:
const descriptor = Keysmith.grantDescriptor(ref, 'groupKey')
const grant = await Keysmith.wrapTo(Keysmith.publicKeyOf(theirKey), groupKey, descriptor)
const bytes = Keysmith.encodeGrant(grant)
```

Send the bytes through application channels, e.g. a share link, then:

```ts
// recipient, elsewhere:
const groupKey = await Keysmith.unwrapWith(myPrivateKey, bytes)
```

With the group key, the recipient can derive every encryption key under the group key and
delegate access to any data beneath it. Storage write permissions are still
required to upload new pieces.

### Sharing a group

Sharing a group limits a grant to a logical partition of your dataset. The
recipient can derive keys for that group and its descendants; storage write
permissions are required separately.

To share one **group** instead of the whole group key:

```ts
const agentMemoryKey = Keysmith.keyForGroup(groupKey, 'agent-memory')
const grant = await Keysmith.wrapTo(theirPublicKey, agentMemoryKey, Keysmith.grantDescriptor(ref, 'group:agent-memory'))
```

The recipient can then:

- read everything in the `agent-memory` group: all past and future pieces
- encrypt new pieces under the `agent-memory` group
- access, create and delegate sub-groups (e.g. `agent-memory/conversations/1234`)

## Sharing a single piece

To share one **piece**, wrap its piece key. The grant names the piece by its salt,
and the piece's CID rides alongside so the recipient knows what to fetch:

```ts
// anyone holding a node above the piece:
const pieceKey = Keysmith.keyForEnvelope(groupKey, metadata)
const bytes = Keysmith.encodeGrant({
  ...(await Keysmith.wrapTo(theirPublicKey, pieceKey, Keysmith.grantDescriptor(ref, Keysmith.pieceNode(metadata)))),
  pieceCid, // where to fetch it: informational, outside the authenticated descriptor
})

// recipient:
const grant = Keysmith.decodeGrant(bytes)
// fetch grant.pieceCid, read the metadata from its envelope, then
const node = await Keysmith.unwrapWith(myPrivateKey, grant)
const key = Keysmith.keyForEnvelope(node, metadata, grant) // also checks the piece is in the grant's group key
```

The grant is bound to the salt rather than the CID: the salt is what the key is derived
from, it has one canonical spelling (a piece has several CID spellings), it is known before
upload, and `keyForEnvelope` checks it against the envelope at no cost. The CID needs no
protection: if it is wrong, the recipient fetches a piece with a different salt, and
`keyForEnvelope` refuses it. The recipient reads that one piece and nothing else. A piece grant is read-only, and `writeTarget` refuses it: FEE needs
a fresh key for every object, so a piece key must never encrypt anything else.

Because a piece grant is bound to the salt alone, it covers whatever piece carries that
salt, so a salt must be unique to one piece: always take it from `newSalt()` (16 random
bytes), and never reuse one. A reused salt serves the second piece's ciphertext to the
holder, though the key it derives from its own group still differs.

A delegate writing pieces should start from its grant rather than assembling the pieces by
hand. `writeTarget` takes the group key id from the grant, checks the group against what
the grant covers, and walks down to the right key:

```ts
const target = Keysmith.writeTarget(grant, key, 'admin/finance/clerks')
const salt = Keysmith.newSalt()
const pieceKey = Keysmith.pieceKey(target.key, salt)
const metadata = Keysmith.pieceMetadata(target.ref, { salt, group: target.group })
```

ℹ️ NOTE: A piece written without a group is readable only with the group key,
or by directly sharing its piece key.

## Authenticated grants: claim chains

A grant hands over a key. It says nothing about who may *fetch* the ciphertext and
does not identify stolen grants (noting that once a key is out, it is out).
Claim chains add a layer of authenticity on top of grants to allow relying parties
(e.g. SPs implementing gated retrieval) to verify that the presenter is the true delegate.

So a share is split in two, using the same node structure and group names:

| | Claim chain | Grant |
| --- | --- | --- |
| Says | bearer B may fetch node N of group key K, and delegate D more levels | the node key, wrapped to B |
| Seen by | the provider, on every gated request | B only, once |
| Lifetime | until the root's `expires` | permanent |

The **root** is an EIP-712 `ReadGrant` signed by the owner's wallet.
Each **later link** is signed by the previous bearer (e.g. a session key) and
can only keep or narrow the group.
The end of the claim chain is a **request** signed by the final bearer to prove
they are the legitimate holder of the grant.

Relying parties can check the claim chain against the piece's FEE metadata (`foc/own`, `foc/gkid`,
`foc/group`, `foc/salt`) with **no on-chain lookups required**.

### Example flows

#### Issuing

The owner, delegating to a session key (one extra wallet prompt beyond group key derivation):

```ts
const { chain, nodeKey } = await Keysmith.rootClaim(wallet, {
  owner, groupKeyId, chainId,
  groupKey, // from deriveGroupKey(): the node key and the group key commitment are derived from it
  node: 'group:agent-memory',
  bearer: sessionKeyAddress,
  maxDepth: 1, // the bearer may delegate one more level
  expires: sessionKeyExpiry, // required; unix seconds
})
const grant = await Keysmith.wrapTo(theirPublicKey, nodeKey, Keysmith.grantDescriptor(ref, 'group:agent-memory'))
const delivery = Keysmith.encodeDelivery(chain, grant) // one blob: send it like a grant
```

`rootClaim` derives the bearer's key itself, so the root cannot commit to a wrong one;
wrap exactly the `nodeKey` it returns. A root for one piece also takes the piece's
labels as `piece`.

#### Receiving

```ts
const { key, claim, chain, grant, expired } = await Keysmith.openDelivery(myPrivateKey, delivery)
```

`openDelivery` checks:

- basic integrity of the claim chain (signatures, group narrowing)
- that it targets the correct key
- that the unwrapped key matches the commitment in its own link, which the
link's issuer signed
- the owner, for a root.

ℹ️ NOTE: It does not know which owner you expect, so the application must check
`claim.owner` and `claim.groupKeyId` itself, based on either the piece being read,
or the dataset being written to.

ℹ️ NOTE: **Keys don't expire; claims do.** An expired delivery still opens, because
the key it wraps decrypts forever whatever the claim says, and `expired` reports it.
Expiry is enforced where the claim is *used*: a gating provider refuses an expired
chain, and so do `signRequest`, `delegateClaim` and `rootClaim`, with "get a new
grant". So an application can keep reading what it already holds, but cannot
fetch from a gating provider, or share onward, on an old claim. Show `expired` to
the user rather than ignoring it: they will need a new grant before fetching.

##### Inspecting before fetching a piece's labels

When a group grant was narrowed to a single piece, `openDelivery` needs the piece's
envelope labels (`{ piece }`) to check that the parent group reaches the piece. A
reader opening a share link before downloading the piece can check everything else
first with `inspectDelivery`:

```ts
const inspected = await Keysmith.inspectDelivery(myAccount.address, delivery)
// inspected.owner: verified claim chain lookup hint for finding providers
// inspected.expired: whether the claim has expired
// inspected.uncheckedLinks: link indexes that still need the piece's labels

// After fetching the piece and reading its envelope labels, verify piece coverage and unwrap:
const { key, grant, claim } = await Keysmith.openDelivery(myPrivateKey, delivery, { piece: labels })

// Decrypt the piece with the unwrapped key and grant so FEE authenticates the envelope labels:
await encrypted.pipeThrough(fee.decrypt(Keysmith.keyResolver(key, grant))).pipeTo(sink)
```

`inspectDelivery` decodes the delivery strictly and verifies every signature,
`maxDepth`, every narrowing step decidable without labels, the final bearer, and
that the wrapped grant names the final claim. It does not unwrap or return any key,
and does not return a `VerifiedClaim`.

ℹ️ NOTE: `inspected.owner` is a verified claim chain lookup hint (for discovering
storage providers before downloading), **not proof that the delivery applies to a
specific piece** until `openDelivery` completes with the piece's envelope labels
(checking deferred narrowing, owner, group key id, and coverage) and authenticated
decryption succeeds on the envelope.

#### Sub-delegating a narrower node

An application holding a suitably delegated session key can create onward grants:

```ts
const { chain: next, nodeKey } = await Keysmith.delegateClaim(myAccount, chain, {
  parentKey: key, // the key openDelivery() returned
  node: 'group:agent-memory/notes', bearer: agentAddress, maxDepth: 0,
})
const theirs = Keysmith.encodeDelivery(next, await Keysmith.wrapTo(agentPublicKey, nodeKey, Keysmith.grantDescriptor(ref, 'group:agent-memory/notes')))
```

`delegateClaim` checks `parentKey` against the delegator's own link and derives the
child's key from it, so an honest delegate cannot hand on a key that is not really below
its own. (A dishonest one can still wrap whatever it likes: the recipient's checks are
only as good as the delegate who signed its link.)

A link narrowing to a single piece (`node: 'piece:<salt>'`) also needs the piece's labels as
`piece`, to check the parent reaches it, and can carry its CID as `pieceCid` (re-delegating
an existing `piece:<salt>` link for the same salt needs no labels).

#### Asserting, as the final bearer

```ts
const { chain } = await Keysmith.openDelivery(myPrivateKey, delivery)
const header = await Keysmith.authorizationHeader(myAccount, chain, { pieceCid: CID.parse(cid).bytes })
const response = await fetch(`${serviceURL}/download/${cid}`, { headers: { Authorization: header } })
```

Make a fresh header for each fetch: it expires after `expiresIn` seconds (default 240; at most
`MAX_REQUEST_LIFETIME` plus 60 seconds of clock skew, so 360). `signRequest` and `encodePresentation` are its parts, for a caller that
needs them separately.

#### Scope requests

`scopeAuthorizationHeader(signer, chain, { expiresIn?, now? })` makes a scope request: one header that serves every
piece the chain reaches until it expires, signed as a `ReadScopeRequest` bound to that chain. It saves a signature per piece where many pieces move at
once, such as one provider copying a data set from another.

It is also a bearer token for the chain's whole scope. Anyone who sees it, including the provider it is sent to, can
read any piece the chain reaches until it expires, not only the pieces you meant. Use it sparingly: only where the
recipient may read all of that scope anyway, with the narrowest chain that covers the job and a short `expiresIn`.
Name the piece everywhere else.

#### Holding multiple grants

A bearer may have many grants if they interact with several, disjoint groups. `pickGrant` takes a bundle of grants and picks the narrowest valid grant that reaches the target requested.

```ts
const held = await Promise.all(deliveries.map((bytes) => Keysmith.openDelivery(myPrivateKey, bytes)))
const forRead = Keysmith.pickGrant(held, { piece: labels }, { chainId })               // labels: the envelope's foc/* metadata
const forWrite = Keysmith.pickGrant(held, { owner, groupKeyId, group: 'users/finance' }, { chainId })
// undefined: no grant reaches it; ask for one
```

A grant's owner and group key id are public, so anyone can root a grant under another wallet's
group key id. `pickGrant` therefore matches one owner, never any owner. A group target names it
(`owner` is required, and a missing or invalid one throws). A piece target takes it from the piece's
`foc/own`; for a piece without one (not gated) pass the expected owner as `options.owner`, or it throws.
When both are present they must match.

```ts
const ungated = Keysmith.pickGrant(held, { piece: labels }, { chainId, owner: expectedOwner })
```

#### Verifying, as a relying party

For a provider implementing gated retrieval, `verifyPresentation` defines the
checks and throws with the reason for rejecting a presentation.

```ts
const claim = await Keysmith.verifyPresentation(bytes, { pieceCid, piece: envelopeLabels, chainId })
```

#### Sharing with someone who has no key pair

A delivery is wrapped to a bearer's key, so a recipient with no key pair of their own (a
person opening a link in a browser, say) is given one: the sender makes a key pair T, wraps
the grant to T and names T as the bearer, and sends T's private key to the recipient
separately from the delivery:

```ts
const T = generatePrivateKey() // viem/accounts: sent to the recipient on its own channel
const { chain, nodeKey } = await Keysmith.rootClaim(wallet, {
  ...ref, chainId, groupKey, node: Keysmith.pieceNode(metadata), piece: metadata, pieceCid,
  bearer: privateKeyToAccount(T).address, maxDepth: 0, expires,
})
const descriptor = Keysmith.grantDescriptor(ref, Keysmith.pieceNode(metadata)) // the piece's node, not the group key's
const delivery = Keysmith.encodeDelivery(chain, await Keysmith.wrapTo(Keysmith.publicKeyOf(T), nodeKey, descriptor))

// recipient, with T:
const { key } = await Keysmith.openDelivery(T, delivery)
```

T also signs the recipient's requests to gating providers, so a share link fetches as well as
decrypts. When the delivery narrows a group grant to one piece, call
`inspectDelivery(privateKeyToAccount(T).address, delivery)` first to get the verified
`owner` lookup hint and `chain` for fetching the envelope, then call
`openDelivery(T, delivery, { piece: labels })` once you have the piece's labels.

### Claims on the wire

```text
delivery     = [2, chain, grant]           ; to a new bearer, once; grant = encodeGrant() bytes
presentation = [2, chain, request]         ; to a provider, with each gated request
chain        = [root-link, 0*7 link]       ; root first, at most 8 links

root-link = {
   0 => 2,                                 ; v
   1 => node,
   2 => bstr .size 20,                     ; owner
   3 => bstr .size 16,                     ; group key id
   4 => bstr .size 20,                     ; bearer
   5 => uint .le 255,                      ; maxDepth
   6 => uint .le 9007199254740991,         ; chainId
   7 => bstr .size 16,                     ; keyCommitment of the node key
   8 => signature,                         ; the owner's
 ? 9 => bstr,                              ; pieceCid: a locator only, never signed or checked
  10 => bstr .size 16,                     ; groupKeyCommitment: the dataset's foc/kc, without "v2."
  11 => uint .le 9007199254740991,         ; expires, unix seconds
}
link = {                                   ; every link after the root: no other keys
   0 => 2,
   1 => node,
   4 => bstr .size 20,                     ; bearer
   5 => uint .le 255,                      ; maxDepth
   7 => bstr .size 16,                     ; keyCommitment
   8 => signature,                         ; the previous link's bearer's
 ? 9 => bstr,                              ; pieceCid locator
}
request = {                                ; only these keys
 ? 0 => bstr .size (1..),                  ; pieceCid: the binary CID of the piece being fetched. Absent: a scope request
   1 => uint .le 9007199254740991,         ; expires, unix seconds
   2 => signature,                         ; the final bearer's, over ReadRequest, or ReadScopeRequest without key 0
}

node      = "groupKey" / tstr              ; or "group:" + canonical group path, or "piece:0x" + 32 lowercase hex digits
signature = bstr .size 65                  ; r ‖ s ‖ v, with s ≤ n/2 (low s) and v = 27 or 28
```

Decoders accept exactly one encoding of each value: the bytes must be core deterministic CBOR
(RFC 8949 §4.2.1), which `decodeDelivery` and `decodePresentation` check by re-encoding what they
decoded. So map keys must be in order and text must be well-formed UTF-8, besides the usual
minimal integers, definite lengths, no tags, no duplicate keys and no trailing bytes. Integers
must fit in 53 bits. Unknown keys are refused everywhere. A node must be in canonical form
(`canonicalNode(node) === node`). `rootClaim`, `delegateClaim` and `signRequest` normalize
whatever their signer returns to low s and v = 27 or 28.

The piece labels are compared in canonical form, never as raw text: `foc/own` as an address,
`foc/gkid` and `foc/salt` as lowercase hex, `foc/group` after `groupPath()`.
`foc/own` absent or falsy means the piece is not gated; a truthy value that is not a
string address is refused. `foc/salt` is exactly 16 bytes of hex, on the envelope side and the claim side alike.
Labels are read as own properties only, so a label inherited from a prototype, or from a polluted
`Object.prototype`, is not a label. The claim-side functions (`verifyPresentation`, `reaches`, `pickGrant`,
`openDelivery`) accept `foc/v` absent, `2` or `"2"`, so a provider may pass it as a string or leave it out.
They refuse 0.1.0 labels (`foc/v` 1 or `"1"`, or `foc/ks`) and any other `foc/v`. `reaches` reads only the
label the node's kind needs. For any gated piece, `verifyPresentation` refuses a bad `foc/salt` or a present
bad `foc/group` regardless of the claim node, as do `openDelivery` and `pickGrant` when given piece labels;
a piece link also checks `foc/salt`.

Every link's signature covers the fields it inherits from the root, so a link cannot be moved
under a root that differs in any of them, and nobody below the owner can change the root's
commitments or expiry. Links name their parent by its bearer's address, not by hash, so a parent
can be re-issued without invalidating the links beneath it. The EIP-712 domain is
`{ name: 'Filecoin Encryption', version: '2' }`; the types are exported as
`READ_GRANT_TYPES`, `READ_REQUEST_TYPES` and `READ_SCOPE_REQUEST_TYPES`. A `ReadScopeRequest` signs
`{ chainId, grant, expires }`, where `grant` is the `ReadGrant` hash of the chain's final link, so it holds for that
chain only.

## Reading a piece

The FEE envelope carries everything a reader needs, so there is no index to
keep in sync, and it does not matter which dataset or provider the copy came
from.

FEE reads the envelope, then asks for the key: give it a `keyResolver` for
whatever key you hold, and Keysmith derives the piece key from the envelope's
own metadata.

```ts
import * as fee from 'filecoin-encryption-envelope'

// the group key: walks down into whatever group the metadata names
await encrypted.pipeThrough(fee.decrypt(Keysmith.keyResolver(groupKey))).pipeTo(sink)

// a group's key: say which group it is, and it walks down from there
fee.decrypt(Keysmith.keyResolver(agentMemoryKey, { group: 'agent-memory' }))

// a piece key: nothing to derive, but it opens only the piece whose salt it names
fee.decrypt(Keysmith.keyResolver(pieceKey, { piece: salt }))
```

A group key, a group's key and a piece key are all 32 bytes of HKDF output, so nothing in the
envelope says which one you are holding — you have to tell it. The grant that
delivered the key holds this information, so keep the whole grant when
receiving a share and pass it to the derivation. Given the grant, Keysmith also checks
the piece's `foc/own` and `foc/gkid` against it, so a key from the wrong group key fails with
a clear reason rather than as a FEE decryption error:

```ts
fee.decrypt(Keysmith.keyResolver(node, grant))
```

The metadata FEE hands the resolver is not yet authenticated: Keysmith checks it
as strictly as any envelope, and a tampered label yields a key the content tags
reject. For a range read, derive the key yourself and pass it to FEE:

```ts
const info = await fee.parse(source)
if (info.scheme !== 'chunked') throw new Error('Range reads need a chunked envelope')
const key = Keysmith.keyForEnvelope(node, info.appMetadata, grant)
const { stream } = await fee.decryptRange(source, key, { offset, length }, { params: info.params })
```

## Recovery

Recovery requires the owner's wallet, a compatible signer that can reproduce the
original signatures, and accessible encrypted pieces with their envelopes. It
cannot recover a lost wallet or missing stored data.

1. List the wallet's datasets, and fetch their pieces. `groupKeyIdOf(dataSetMetadata)`
   says which group key id a dataset expects, but **each envelope is the source of truth**:
   read the id from it with `readPieceMetadata`.
2. Call `deriveGroupKey` once per distinct group key id. Pass a recorded commitment only
   when the dataset's group key id matches the envelope's group key id. With that commitment,
   it signs once and throws before anything is decrypted if the key does not match.
   For matching dataset metadata:

   ```ts
   const { groupKey } = await Keysmith.deriveGroupKey(
     wallet,
     { owner, groupKeyId: Keysmith.groupKeyIdOf(datasetMetadata) }, // defined: this dataset records one
     { commitment: datasetMetadata[Keysmith.COMMITMENT_KEY] } // wrong wallet, or a signer that is not deterministic, throws
   )
   ```

   Where a dataset recorded no matching commitment, leave it out: `deriveGroupKey`
   signs twice instead. Successful FEE decryption confirms that the derived key
   opens the piece.
3. Derive each piece key from the metadata in its own envelope.

A copy found in a dataset other than the one it was written to opens exactly the same way:
the envelope, not the dataset, names its group key id. Because the commitment is derived from
the group key, anything holding it — an agent replicating data, say — can record it in
a new dataset's metadata too.

## API

| Function | Purpose |
| --- | --- |
| `newGroupKeyId()` | A fresh group key id |
| `groupKeyId(id)` | A group key id in canonical form (lowercase `0x` + 32 hex digits), or a thrown error |
| `groupKeyMessage(ref)` | The EIP-712 message an owner signs for a group key: `{ owner, groupKeyId }` |
| `deriveGroupKey(signer, ref, { commitment?, verifySigner?, password? })` | One owner signature per group key (two without a recorded commitment) → `{ groupKey, commitment, descriptor }` |
| `keyForGroup(groupKey, path)` | The key for a group, e.g. `'super-secret/secret'` |
| `groupName(name)` / `groupPath(path)` | The name or path unchanged if it is within the rules (`MAX_GROUP_DEPTH`, `MAX_GROUP_PATH_LENGTH`), or a `bad-group` error |
| `pieceKey(node, salt)` | The key for one piece — hand this to FEE |
| `keyForEnvelope(node, metadata, grant or holding?)` | Derive a piece key from whatever node you hold; given the grant, also checks the piece's owner and group key |
| `keyResolver(node, grant or holding?)` | The same, as a FEE key resolver: `fee.decrypt(keyResolver(node, grant))` |
| `writeTarget(grant, key, group?)` | For a delegate: the ref, group and key to write a piece, refusing groups its grant does not cover, and piece grants |
| `holdingOf(grant)` | Which node a grant carries — group key, group or piece — for `keyForEnvelope` |
| `pieceMetadata(ref, { salt, group? })` | What the envelope must record, as `PieceMetadata` |
| `readPieceMetadata(metadata)` | An envelope's labels as `{ owner?, groupKeyId, group?, salt }`; refuses any other `foc/v` |
| `canonicalNode(node)` | A grant node in canonical form, or a thrown error |
| `pieceNode(metadata)` | The grant node for one piece, `piece:<salt>`, from its envelope metadata |
| `commitment(groupKey)` | The non-secret check value, recomputable by any group key holder |
| `matchesCommitment(groupKey, recorded)` | Whether a key matches a recorded commitment |
| `dataSetMetadata(ref, commitment)` | The metadata to record on a data set for a group key: the id and the commitment |
| `groupKeyIdOf(dataSetMetadata)` | The group key id a data set records (`foc/gkid`), canonical, or `undefined`; use it instead of reading the key |
| `COMMITMENT_KEY` | The FWSS metadata key for the commitment (`foc/kc`) |
| `grantDescriptor(ref, node)` | Name what a grant unlocks: `'groupKey'`, `'group:<path>'` or `'piece:<salt>'` |
| `wrapTo(publicKey, key, descriptor)` | Wrap a node key for a recipient |
| `encodeGrant(grant)` / `decodeGrant(bytes)` | A grant to and from its CBOR bytes, for delivery or storage |
| `unwrapWith(privateKey, grant)` | Open a grant, as bytes or decoded |
| `publicKeyOf(privateKey)` | The key-agreement key to publish, derived from a private key |
| `newSalt()` | A fresh per-piece salt: 16 random bytes. Always use it; a piece grant covers any piece carrying the salt |
| `rootClaim(wallet, { owner, groupKeyId, chainId, groupKey, node, bearer, maxDepth, expires, piece?, pieceCid?, now? })` | The owner-signed root of a claim chain → `{ chain, nodeKey }`; refuses an `expires` already past |
| `delegateClaim(signer, chain, { parentKey, node, bearer, maxDepth, piece?, pieceCid?, now? })` | A narrower link, signed by the chain's final bearer, with its key derived from `parentKey` → `{ chain, nodeKey }`; refuses an expired chain |
| `encodeDelivery(chain, grant)` / `decodeDelivery(bytes)` | A claim chain and its grant, as one blob for the new bearer |
| `inspectDelivery(bearer, bytes, { now? })` | Verify a delivery's signatures, bearer, depth, non-piece narrowing and grant binding without unwrapping the key → `{ chain, owner, expired, uncheckedLinks }`; `owner` is a lookup hint (call `openDelivery(..., { piece })` for deferred chain/label checks and `keyResolver` for authenticated FEE decryption) |
| `openDelivery(privateKey, bytes, { now?, piece? })` | Verify a delivery and unwrap its key, checked against the owner-signed commitment; opens an expired one, reporting `expired` |
| `signRequest(signer, chain, { pieceCid, expires, now? })` | A request for one piece, by the final bearer; any provider holding it may serve it. Refuses an expired chain, or an `expires` more than `MAX_REQUEST_LIFETIME` ahead or already past |
| `authorizationHeader(signer, chain, { pieceCid, expiresIn?, now? })` | `FOC-Grant <base64url presentation>`, the `Authorization` header for one gated request. Refuses as `signRequest` does |
| `signScopeRequest(signer, chain, { expires, now? })` / `scopeAuthorizationHeader(signer, chain, { expiresIn?, now? })` | The same for a [scope request](#scope-requests): every piece the chain reaches. Use sparingly |
| `encodePresentation(chain, request)` / `decodePresentation(bytes)` | The `Authorization: FOC-Grant` payload |
| `verifyChain(chain, { now?, piece? })` | Check a chain on its own: signatures, expiry, narrowing |
| `verifyPresentation(bytes, { pieceCid, piece, chainId, now? })` | What a gating provider checks; the reference verifier |
| `reaches(node, labels)` | Whether a node covers a piece, from its envelope labels |
| `pickGrant(grants, target, { chainId, now?, owner? })` | The narrowest live grant (anything with a `claim`, such as `openDelivery`'s result) reaching a piece or a group, for one owner. `owner` is required for a piece without `foc/own`: grant owners are public, so pin it |
| `keyCommitmentOf(key)` | The 16-byte key commitment a link carries |
| `KeysmithError` | Structured `Error` subclass thrown by Keysmith with a stable `.code` (`KeysmithErrorCode`), optional `.value`, optional `.linkIndex`, and `.cause` |

## Errors

Every Keysmith-originated failure throws a `KeysmithError` (subclass of `Error`, `name: 'KeysmithError'`) with a stable `code: KeysmithErrorCode` so callers can branch on `err.code` instead of matching message text. Errors thrown by caller-provided signers (for example, a user rejecting a wallet prompt) propagate unchanged.

Refused user-supplied values are not interpolated into `err.message`. When non-secret (never set for private keys, passwords, or caller-supplied recipient/owner/bearer arguments), the refused value is exposed on non-enumerable `err.value` so `console.error`, `util.inspect`, and `JSON.stringify` do not leak private group names or accidentally pasted secrets into logs. When a claim chain link fails validation, `err.linkIndex` holds its zero-based index. Underlying errors (such as CBOR decode or WebCrypto failures, excluding private-key validation) are preserved on `err.cause`.

| Code | Meaning |
| --- | --- |
| `bad-group` | Group name is not 1 to 32 of `a-z`, `0-9`, `.`, `_` and `-` starting with a letter or digit, or the path has more than 8 names or 128 bytes |
| `commitment-mismatch` | Derived, parent, unwrapped, or group key root key does not match its recorded or claimed commitment |
| `expired` | Claim chain or read request has expired (`openDelivery` still opens expired deliveries and reports `expired: true`) |
| `format-1` | Legacy keysmith 0.1.0 (format 1) grant, envelope label, commitment, delivery, presentation, or claim link |
| `invalid-signature` | Signature is malformed, wrong length, outside secp256k1 bounds, non-canonical (`s`/`v`), or unrecoverable |
| `malformed` | Invalid input, non-canonical CBOR or grant node, unsupported version (other than 1) or algorithm, unknown fields, mismatched delivery grant/claim descriptor, bad lengths/types, or stale option names |
| `needs-piece-labels` | Deriving a piece key or checking a group-to-piece claim link requires the piece's envelope labels |
| `non-deterministic-signer` | `deriveGroupKey` signed the same message twice and received different signatures (RFC 6979 required) |
| `not-covered` | Valid key, grant, or claim does not cover the requested piece, group, owner, group key, network, or write operation |
| `piece-mismatch` | Supplied piece labels do not match the requested or signed piece salt, a piece key is used on another piece, or a request names another piece CID |
| `unwrap-failed` | Grant AES-GCM unwrap failed (addressed to another key or altered) |
| `widens` | Claim link widens its parent's node or exceeds its parent's `maxDepth` (sets `linkIndex`) |
| `wrong-bearer` | Delivery is addressed to a different bearer than the bearer inspecting or opening it |
| `wrong-signer` | Valid signature was produced by the wrong account (not the owner, previous bearer, or final bearer) |

## Be aware

- **A signature is a bearer credential.** Anything that can elicit the `GroupKey`
  signature for a group key can derive that group key's keys. Narrowness is the defence: the
  message names one group key, so one careless approval costs one group key, not the client's
  whole estate. Day-to-day reads never sign, so a prompt is itself an anomaly.
  For more, pass a `password`: the key then also needs it, so a signature alone is not
  enough. It is stretched with Argon2id (m = 64 MiB, t = 3, p = 1, salted with the
  signed message's EIP-712 hash) and becomes the HKDF salt. The trade-off is recovery:
  forget the password and the group key is gone, and nothing can bring it back.
- **Determinism is checked by default**, because the whole scheme rests on it.
  Without a recorded commitment, `deriveGroupKey` signs the same message twice and
  refuses a signer that disagrees with itself. With a commitment in `foc/kc`, it
  verifies the derived key against that value and refuses a key that does not match.
- **Groups form a tree, not a graph.** Each group has exactly one parent, so a group cannot
  inherit from two (`finance-lead` over both `finance` and `audit`), and each piece carries
  one group. Both need keys wrapped per parent rather than derived — and somewhere to keep
  those wraps — which is not in this package yet.
- **A group's position is part of its key.** Moving or renaming a group changes the
  keys derived beneath it. Existing pieces retain their old labels and keys, so
  settle the shape of the tree before writing data under it.
- **Group names travel in the clear** inside the envelope, because the reader needs them to
  derive. For access labels that is a leak of *classification* — an observer learns which
  pieces are `super-secret`, and with a tree, the shape of the hierarchy too. Prefer opaque
  group ids, and keep display names in your app.
- **Sharing cannot be undone.** A grant hands over a symmetric key; ending future delivery
  does not recall it. To exclude a recipient from new versions, create a new group key
  and re-encrypt with keys that have not been shared with them. A child group does not
  exclude an ancestor-key holder. Previously shared keys and copies remain usable.
- **Claim chains can expire but they cannot be revoked early.** Relying parties check
  them without on-chain lookups, so revoking the bearer's session key stops its writes but
  not its fetching until the root's `expires`. Keep claims short-lived if that window
  matters, and set their expiry no later than the related session key's expiry. Expiry
  ends fetching from gating providers, never decryption: a key already delivered keeps working.
- **Beware grant spoofing.** A grant alone proves nothing about who made it. Anyone can
  send one to anyone, with any key inside, which could trick an application into writing
  data encrypted under a key that the attacker holds and real users can't access. A
  delivery narrows this: `openDelivery` checks the key against the commitment its issuer
  signed, so check `claim.owner` and `claim.groupKeyId` against the owner and group key id
  you expect. A delegated key is only as honest as the delegate who signed its link.
  For a bare grant, check the key before writing with it: a group key against the
  dataset's `foc/kc` with `matchesCommitment`, and a group’s key by opening a known piece.
- **Receiving a grant needs a private key in hand.** Session keys and services can
  unwrap; browser wallets, hardware wallets and contract accounts cannot, because none of
  them expose a key to do ECDH with. They need a signature-derived encryption key, which
  is not in this package yet.

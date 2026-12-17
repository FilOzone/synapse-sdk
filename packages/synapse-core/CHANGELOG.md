# Changelog

## [0.13.5](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.13.4...synapse-core-v0.13.5) (2026-12-17)


### Bug Fixes

* larger multi-copy deposit buffer and keep the commit error cause ([#1206](https://github.com/FilOzone/synapse-sdk/issues/1206)) ([5813dac](https://github.com/FilOzone/synapse-sdk/commit/5813dac65f583cb03d0036e6e07730aefcb67701))


### Documentation

* update streaming fetch browser support comments and docs ([#1228](https://github.com/FilOzone/synapse-sdk/issues/1228)) ([abf35d7](https://github.com/FilOzone/synapse-sdk/commit/abf35d7cccc797e1af42531e249edc0cd394dea6))

## [0.13.4](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.13.3...synapse-core-v0.13.4) (2026-12-16)


### Bug Fixes

* **synapse-core:** lower MIN_UPLOAD_SIZE from 127 to 1 byte ([393a2b1](https://github.com/FilOzone/synapse-sdk/commit/393a2b12a0535a009621dfce9967f36abbae5a36)), refs [#1151](https://github.com/FilOzone/synapse-sdk/issues/1151)
* **synapse-core:** validate known upload size before creating session ([df6ad36](https://github.com/FilOzone/synapse-sdk/commit/df6ad36f9fd0f52fc4d7f6603ba93d706c8051b2))

## [0.13.3](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.13.2...synapse-core-v0.13.3) (2026-12-16)


### Features

* **synapse-core:** restricted data sets and pull authorization ([112b94c](https://github.com/FilOzone/synapse-sdk/commit/112b94c545129b535f28d739582602b3bce74dc8))


### Bug Fixes

* **core:** detect streaming fetch body support on Deno and Bun ([#1223](https://github.com/FilOzone/synapse-sdk/issues/1223)) ([ce09179](https://github.com/FilOzone/synapse-sdk/commit/ce0917949faee78936d785a555363baa3dcba494)), refs [#1218](https://github.com/FilOzone/synapse-sdk/issues/1218)

## [0.13.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.13.1...synapse-core-v0.13.2) (2026-12-15)


### Bug Fixes

* **core:** include type-fest for published declarations ([00f7bef](https://github.com/FilOzone/synapse-sdk/commit/00f7bef312b0cd4af430d267d7f1bf5256ab9b19))


### Chores

* **core:** bump multiformats to ^14.0.8 ([e8c4b03](https://github.com/FilOzone/synapse-sdk/commit/e8c4b034d0740522b431d274b7d832360a3dbd12))
* **core:** bump type-fest to ^6.0.3 ([53b60d8](https://github.com/FilOzone/synapse-sdk/commit/53b60d8305fb69a6913c13657899ec57df1fa73e))

## [0.13.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.13.0...synapse-core-v0.13.1) (2026-12-11)


### Bug Fixes

* **synapse-core:** keep the deposit buffer when creating several data sets ([8de995d](https://github.com/FilOzone/synapse-sdk/commit/8de995d9169957b5f88c47ab0972b379ae4a98a2))

## [0.13.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.12.0...synapse-core-v0.13.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* **synapse-core:** the regenerated ABIs drop `MAX_ENQUEUED_REMOVALS` and the `CacheMissPaymentAlreadyTerminated` error from the exported ABIs and change the `pdpVerifier` constructor inputs. On upgraded registries, the no-argument `removeProvider()` requires the signer to be both the provider and its payee.

### Features

* **synapse-core:** accept a payee signature when removing a provider by ID ([387a355](https://github.com/FilOzone/synapse-sdk/commit/387a3558bf9dd9d8d5ce06e0b6cea06182da7232))
* **synapse-core:** update filecoin-services ref to v1.7.0 ([3bcb12e](https://github.com/FilOzone/synapse-sdk/commit/3bcb12e3a960b1806fd404d9cd7f8061d7345f03))


### Bug Fixes

* **synapse-core:** preserve streaming upload size errors ([#1175](https://github.com/FilOzone/synapse-sdk/issues/1175)) ([94171e6](https://github.com/FilOzone/synapse-sdk/commit/94171e6a83fccfb518b4d7e4ee9cad3ed24a1a85))
* **synapse-core:** reject PieceCIDs with invalid tree size ([#1174](https://github.com/FilOzone/synapse-sdk/issues/1174)) ([8f9653c](https://github.com/FilOzone/synapse-sdk/commit/8f9653cedf3b5857562cd49a9eab16ad25786a1f))
* **synapse-core:** reject zero address in login ([#1192](https://github.com/FilOzone/synapse-sdk/issues/1192)) ([bc2635f](https://github.com/FilOzone/synapse-sdk/commit/bc2635ff10eb08a0dd63b36612f5b356aae7af40))
* **synapse-core:** support payee deregistration by provider ID ([a978d52](https://github.com/FilOzone/synapse-sdk/commit/a978d52f07ca889a91cc66b1e57f20f4241a791e))


### Chores

* **deps:** bump multiformats from 14.0.5 to 14.0.7 ([#1184](https://github.com/FilOzone/synapse-sdk/issues/1184)) ([780e40f](https://github.com/FilOzone/synapse-sdk/commit/780e40fd6aaeba29407d03a2c23b6a9343188c9d))
* **deps:** bump p-some to 8 and cborg to 7 ([#1164](https://github.com/FilOzone/synapse-sdk/issues/1164)) ([7da7c53](https://github.com/FilOzone/synapse-sdk/commit/7da7c53b75f579154cea728f14809393449d5909))

## [0.12.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.11.1...synapse-core-v0.12.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* **core:** these are no longer exported from `@filoz/synapse-core/piece`: `merkle` (`computeNode`, `truncate`, `zeroRoot`), `fr32` (`expand`, `reduce`), `paddedSizeFor`, `heightFor`, `paddedSizeAtHeight`, `MIN_SIZE`, `MAX_SIZE`, `MAX_HEIGHT` and `BYTES_PER_QUAD`.

### Features

* **core:** remove unused Piece merkle, fr32 and sizing exports ([#1163](https://github.com/FilOzone/synapse-sdk/issues/1163)) ([1c7fc53](https://github.com/FilOzone/synapse-sdk/commit/1c7fc53c873df847227586e27e0f248a68228869))
* **core:** retrieve pieces from /public and send read: public on upload ([#1161](https://github.com/FilOzone/synapse-sdk/issues/1161)) ([60e4d2f](https://github.com/FilOzone/synapse-sdk/commit/60e4d2f8ae97b816b1159c55b46919d6e56c4dbe))


### Bug Fixes

* **core:** drop sync-multihash-sha2 and align piece size limits with commp-wasm ([#1152](https://github.com/FilOzone/synapse-sdk/issues/1152)) ([873945b](https://github.com/FilOzone/synapse-sdk/commit/873945b3a3a113c0829c7f08c7789f02afa3e063))
* **sdk:** sign data set creation with the registered payee ([#1180](https://github.com/FilOzone/synapse-sdk/issues/1180)) ([0c8da60](https://github.com/FilOzone/synapse-sdk/commit/0c8da60c746c3fb7b36b705db704a5486a248ec4))


### Chores

* **deps:** bump minor and patch dependencies ([#1155](https://github.com/FilOzone/synapse-sdk/issues/1155)) ([63f145e](https://github.com/FilOzone/synapse-sdk/commit/63f145ea9bbb316093bc7fed6669de9f9bc64bc9))
* **synapse-core:** update filecoin-services ref to v1.6.0 ([#1153](https://github.com/FilOzone/synapse-sdk/issues/1153)) ([5cbd3fd](https://github.com/FilOzone/synapse-sdk/commit/5cbd3fde531bb100091fdc813a4d7663afba215e))

## [0.11.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.11.0...synapse-core-v0.11.1) (2026-11-17)


### Features

* **core:** deprecate withSignal in favor of viem's client.scope ([7965d96](https://github.com/FilOzone/synapse-sdk/commit/7965d96f822635dabc35c348485885d1c682725c))
* **core:** keep HTTP status and HttpError on SP action errors ([0b89200](https://github.com/FilOzone/synapse-sdk/commit/0b89200a2d27a9205cc3833422f0b0eedb6d32b5))
* **core:** say why a piece download failed in DownloadPieceError ([e60f879](https://github.com/FilOzone/synapse-sdk/commit/e60f87906656d637ced647b773e83dfe357971b6)), closes [#1141](https://github.com/FilOzone/synapse-sdk/issues/1141)


### Bug Fixes

* **core:** accept FWSS dispatcher deployment addresses ([#1135](https://github.com/FilOzone/synapse-sdk/issues/1135)) ([f57ff11](https://github.com/FilOzone/synapse-sdk/commit/f57ff119966b483205263b513b1220dd869415b6))
* **core:** import zod as a namespace so bundlers can drop its locales ([#1147](https://github.com/FilOzone/synapse-sdk/issues/1147)) ([348d488](https://github.com/FilOzone/synapse-sdk/commit/348d488cfe83453a50f5ef1adc6ff7882a5db83e))
* **core:** report finalize failures and serialize error reasons ([838577e](https://github.com/FilOzone/synapse-sdk/commit/838577e682e2428a073295cfc7c155052051768f))
* **core:** require viem ^2.58.0 as a peer dependency ([5994d02](https://github.com/FilOzone/synapse-sdk/commit/5994d02aa0410ad57c8e7479a8e98ede70b0e3bb))
* **core:** stop receipt polling when a submission wait is aborted ([46d5f99](https://github.com/FilOzone/synapse-sdk/commit/46d5f9942b95e821428e5d8b9b8f6b21c998085f)), closes [#1114](https://github.com/FilOzone/synapse-sdk/issues/1114)


### Chores

* **synapse-core:** update filecoin-services ref to v1.5.0 ([#1144](https://github.com/FilOzone/synapse-sdk/issues/1144)) ([1af52e4](https://github.com/FilOzone/synapse-sdk/commit/1af52e4e1571f97fff874d093e586b2ba01acf2a))

## [0.11.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.10.3...synapse-core-v0.11.0) (2026-11-13)


### ⚠ BREAKING CHANGES

* **core:** deletePieces, schedulePieceDeletions, deletePiece and schedulePieceDeletion return `{ txHash, dataSetId, pieceIds }` instead of `{ hash }`.
* **core:** `SP.ping` resolves to `undefined` instead of the `Response`, and discards the body. `findPiece` without `poll` throws on the first 404 instead of retrying it, and `findPiece.ErrorType` no longer lists `TimeoutError` (timeouts were already thrown as FindPieceError).
* **core:** align epoch helpers on bigint and expose fundedUntilEpoch
* **core:** convert runway in epochs to a date
* **core:** batch createPieceBatcher pulls into one pull request ([#1051](https://github.com/FilOzone/synapse-sdk/issues/1051))
* **core:** wait for SP-submitted transactions on chain instead of statusUrl

### Features

* **core:** add findAuthorizers to find the wallets that authorized a session key ([#1121](https://github.com/FilOzone/synapse-sdk/issues/1121)) ([873b519](https://github.com/FilOzone/synapse-sdk/commit/873b51907486c2e739bb6d86acc45115dceacb1f))
* **core:** add hasPiece and isReachable boolean checks ([#1123](https://github.com/FilOzone/synapse-sdk/issues/1123)) ([485b20d](https://github.com/FilOzone/synapse-sdk/commit/485b20d229dda85c5bb5a6103a8b26cf2e71e055))
* **core:** add input index to pull results and opt-in PieceCID dedupe ([#1052](https://github.com/FilOzone/synapse-sdk/issues/1052)) ([942aed2](https://github.com/FilOzone/synapse-sdk/commit/942aed2a44cec4c4d301ae45b23f40686b7eef34))
* **core:** add streaming piece downloads with PieceCID validation ([17c4004](https://github.com/FilOzone/synapse-sdk/commit/17c40047fbc0e10b0c723b617cb2b14017d1db9c)), closes [#699](https://github.com/FilOzone/synapse-sdk/issues/699)
* **core:** align epoch helpers on bigint and expose fundedUntilEpoch ([3adbd76](https://github.com/FilOzone/synapse-sdk/commit/3adbd76929dfd71551901a138ef177678f492456))
* **core:** batch createPieceBatcher pulls into one pull request ([#1051](https://github.com/FilOzone/synapse-sdk/issues/1051)) ([828daa5](https://github.com/FilOzone/synapse-sdk/commit/828daa50098e08b0dcd20a25d5f37c7497032b92))
* **core:** convert runway in epochs to a date ([3a850f4](https://github.com/FilOzone/synapse-sdk/commit/3a850f4134845c524513d5c4eb13b11e82b43cde)), closes [#1102](https://github.com/FilOzone/synapse-sdk/issues/1102)
* **core:** export abort helpers and accept a signal in getTransport ([a4a9919](https://github.com/FilOzone/synapse-sdk/commit/a4a9919979e2e66f3af27c972cced5f2fc0df521))
* **core:** export FwssPermissions map from console scope IDs ([#1107](https://github.com/FilOzone/synapse-sdk/issues/1107)) ([f5b874b](https://github.com/FilOzone/synapse-sdk/commit/f5b874ba49a43ed3aa753de2200b8e7772fdfb93)), closes [#1104](https://github.com/FilOzone/synapse-sdk/issues/1104)
* **core:** non-throwing addPiecesFits and maxFittingPieces helper ([#1056](https://github.com/FilOzone/synapse-sdk/issues/1056)) ([4a8ea2c](https://github.com/FilOzone/synapse-sdk/commit/4a8ea2ca93656faeabbd6eab5ed5e6718e77a6ca))
* **core:** prepare a commit as data and submit it later ([725141c](https://github.com/FilOzone/synapse-sdk/commit/725141ce296352f139978bbb35441a60829fdb53)), closes [#1116](https://github.com/FilOzone/synapse-sdk/issues/1116)
* **core:** price an existing data set by ID in getUploadCosts ([3c8f630](https://github.com/FilOzone/synapse-sdk/commit/3c8f6301292f0bbb270b66ff5af11b932a8bad69)), closes [#1117](https://github.com/FilOzone/synapse-sdk/issues/1117)
* **core:** return clientDataSetId from selectProviders ([#1097](https://github.com/FilOzone/synapse-sdk/issues/1097)) ([d9ac672](https://github.com/FilOzone/synapse-sdk/commit/d9ac672060e238fb3481facb6a7b24fded809295))
* **core:** select reachable providers and resolve explicit providers in one call ([10d7cb9](https://github.com/FilOzone/synapse-sdk/commit/10d7cb954663c03ca55cb0b520d48dee2f3ab841)), closes [#1118](https://github.com/FilOzone/synapse-sdk/issues/1118)
* **core:** wait for parking and accept async iterables in uploadPieceStreaming ([f94478c](https://github.com/FilOzone/synapse-sdk/commit/f94478c45d0dba23bb51b90087da0c4324185aea)), closes [#1120](https://github.com/FilOzone/synapse-sdk/issues/1120)
* **core:** wait for SP-submitted transactions on chain instead of statusUrl ([5203d91](https://github.com/FilOzone/synapse-sdk/commit/5203d9125c4d117e5f5891d664952cb6cf271875)), closes [#1049](https://github.com/FilOzone/synapse-sdk/issues/1049)


### Bug Fixes

* **core:** keep the serviceURL path when building provider URLs ([#1106](https://github.com/FilOzone/synapse-sdk/issues/1106)) ([0c4cf8e](https://github.com/FilOzone/synapse-sdk/commit/0c4cf8ea644beed10b5c688f6152eeb0df1cfab1)), closes [#1101](https://github.com/FilOzone/synapse-sdk/issues/1101)
* **core:** reject getPDPProvidersByIds on RPC failure or abort ([#1113](https://github.com/FilOzone/synapse-sdk/issues/1113)) ([029cb2a](https://github.com/FilOzone/synapse-sdk/commit/029cb2a2acb7437c9862bb37c48ce5c7596c9397))
* **core:** return null from epochToDate and document migration ([0754dc1](https://github.com/FilOzone/synapse-sdk/commit/0754dc1c1d44d7a93c6b80e4dabcd40360eb78e6))
* **core:** return txHash from schedulePieceDeletions and deletePieces ([d546b84](https://github.com/FilOzone/synapse-sdk/commit/d546b840dc43fb6d253082c3dbbb6d6d3372d521)), closes [#1091](https://github.com/FilOzone/synapse-sdk/issues/1091)
* **core:** set Filecoin block time on chain definitions ([#1064](https://github.com/FilOzone/synapse-sdk/issues/1064)) ([9ecb970](https://github.com/FilOzone/synapse-sdk/commit/9ecb97012e01514c13aaa2fdc8b9533fb97e7ce0))
* **core:** stop streamed downloads once the body exceeds the PieceCID size ([e817c92](https://github.com/FilOzone/synapse-sdk/commit/e817c924bea3ff96e6737b305623bb5e3e4cf483)), closes [#699](https://github.com/FilOzone/synapse-sdk/issues/699)
* **core:** stream piece uploads without buffering ([#1067](https://github.com/FilOzone/synapse-sdk/issues/1067)) ([daa2db5](https://github.com/FilOzone/synapse-sdk/commit/daa2db53f9a493df95850b8ebc81e0a5e570670a))
* **core:** tolerate Filecoin null rounds while waiting for receipts ([#1096](https://github.com/FilOzone/synapse-sdk/issues/1096)) ([6469a03](https://github.com/FilOzone/synapse-sdk/commit/6469a0342279c19df9895a38eedb309a9bbee836))


### Chores

* **deps:** bump playwright-test to 15 for ubuntu 26.04 runners ([#1086](https://github.com/FilOzone/synapse-sdk/issues/1086)) ([c937823](https://github.com/FilOzone/synapse-sdk/commit/c93782351b4bdc5be4f1308bba06e26407d6946f))
* **deps:** update iso-web to 4.0.0 ([#1065](https://github.com/FilOzone/synapse-sdk/issues/1065)) ([7c8086b](https://github.com/FilOzone/synapse-sdk/commit/7c8086bf51b0f1604be044cf98276b87e3943a85))
* **synapse-core:** update filecoin-services ref to v1.5.0 ([#1034](https://github.com/FilOzone/synapse-sdk/issues/1034)) ([16ed590](https://github.com/FilOzone/synapse-sdk/commit/16ed5906560b54d16b2321c9a968e2cd839f942f))


### Documentation

* **core:** say that only an unlimited FWSS approval counts as approved ([#1122](https://github.com/FilOzone/synapse-sdk/issues/1122)) ([61122e0](https://github.com/FilOzone/synapse-sdk/commit/61122e0b79b6d079f7349bcc4b15a4a5f07df9fe))
* piece metadata is not readable from chain; fetch it from the Filecoin API ([#1133](https://github.com/FilOzone/synapse-sdk/issues/1133)) ([8cccb89](https://github.com/FilOzone/synapse-sdk/commit/8cccb895f73d794fd256d366fc3ff69b592fdabc))
* price an existing data set with dataSetId in getUploadCosts ([7ef0988](https://github.com/FilOzone/synapse-sdk/commit/7ef0988d39304a2252950971318b61c0241d2912))
* refresh AGENTS.md and contributing guide ([#1115](https://github.com/FilOzone/synapse-sdk/issues/1115)) ([08eeb8d](https://github.com/FilOzone/synapse-sdk/commit/08eeb8dbd781465c3072c898891b40963172f3ef))

## [0.10.3](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.10.2...synapse-core-v0.10.3) (2026-10-23)


### Features

* **core:** add wallet-free storage cost estimators ([#1031](https://github.com/FilOzone/synapse-sdk/issues/1031)) ([e7ccd77](https://github.com/FilOzone/synapse-sdk/commit/e7ccd7763d01c64469beeb64e7ba046ce7d9b7dc))

## [0.10.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.10.1...synapse-core-v0.10.2) (2026-10-16)


### Features

* **core:** use @hugomrdias/commp-wasm for PieceCID hashing ([#1018](https://github.com/FilOzone/synapse-sdk/issues/1018)) ([d9bf76e](https://github.com/FilOzone/synapse-sdk/commit/d9bf76e0bd3c71967f97577a45924fd5456e6d1a))


### Bug Fixes

* **core:** default the data set payer to a session key's root wallet ([b5aa6c8](https://github.com/FilOzone/synapse-sdk/commit/b5aa6c8e93f8ff4710e548824ce9811c66a00d00)), closes [#1025](https://github.com/FilOzone/synapse-sdk/issues/1025)
* **core:** keep confirmed pieces when another add-pieces tx fails ([f218706](https://github.com/FilOzone/synapse-sdk/commit/f2187065eee76b2a6484ff0e19807a7d29d48d89))
* **core:** stop polling add-pieces/create-dataset status on rejected tx ([#1020](https://github.com/FilOzone/synapse-sdk/issues/1020)) ([96235c1](https://github.com/FilOzone/synapse-sdk/commit/96235c127de5891a4fa7b198bd3ebb883f161c57))


### Chores

* **synapse-core:** align ox with viem and drop ox from mocks ([#1021](https://github.com/FilOzone/synapse-sdk/issues/1021)) ([a830d0d](https://github.com/FilOzone/synapse-sdk/commit/a830d0d4356f2493c1948f90874a0ae4413ef4a5))
* **synapse-core:** update commp-wasm to 0.1.4 ([#1030](https://github.com/FilOzone/synapse-sdk/issues/1030)) ([91b8502](https://github.com/FilOzone/synapse-sdk/commit/91b8502635d22fdb31ae2efe9c6bfe2d5379117a))

## [0.10.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.10.0...synapse-core-v0.10.1) (2026-10-09)


### Features

* **core:** accept AbortSignal in legacy uploadPiece ([#1009](https://github.com/FilOzone/synapse-sdk/issues/1009)) ([596f768](https://github.com/FilOzone/synapse-sdk/commit/596f768be0b67b9f1b80638eefa41eb9b88abc56))
* **core:** accept AbortSignal in sp actions and forward timeout in waitForCreateDataSetAddPieces ([#998](https://github.com/FilOzone/synapse-sdk/issues/998)) ([603403a](https://github.com/FilOzone/synapse-sdk/commit/603403a5c4bb6b1baf0f95e20ad0825ff08ff8ea))


### Bug Fixes

* **core:** add is() type guard to WaitForCreateDataSetRejectedError ([#1001](https://github.com/FilOzone/synapse-sdk/issues/1001)) ([b85f512](https://github.com/FilOzone/synapse-sdk/commit/b85f5122188781bba2501befa0b5c970e1ee27aa))
* **core:** cancel sibling uploads when one fails in upload() ([#1013](https://github.com/FilOzone/synapse-sdk/issues/1013)) ([57d84c2](https://github.com/FilOzone/synapse-sdk/commit/57d84c2f3de3faf5fd638c89ddeed1e13f639a6c))
* **core:** skip signing in pullPieces when the abort signal already fired ([#1012](https://github.com/FilOzone/synapse-sdk/issues/1012)) ([47d5e64](https://github.com/FilOzone/synapse-sdk/commit/47d5e64b84f91b095803c46f6d2cce2b9d58f0bd))
* increase max upload size to 64 GiB padded ([#997](https://github.com/FilOzone/synapse-sdk/issues/997)) ([290ed9e](https://github.com/FilOzone/synapse-sdk/commit/290ed9e73704908fba380ed1cede060b11409d7e))

## [0.10.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.9.1...synapse-core-v0.10.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* **synapse-core:** PdpDataSet.provider and Piece.url can now be null. Callers must check these fields before using them.

### Bug Fixes

* remove the temporary 40-piece batch limit ([#975](https://github.com/FilOzone/synapse-sdk/issues/975)) ([e03a00c](https://github.com/FilOzone/synapse-sdk/commit/e03a00cb7abd64fdba9bd7227a33b41fff2e30b2))
* **synapse-core:** handle inactive PDP providers ([44fee17](https://github.com/FilOzone/synapse-sdk/commit/44fee17978cc5da1790919e226ce7cb9c1e46ab5))


### Chores

* fix root lint command issues and clean up unused exports ([#980](https://github.com/FilOzone/synapse-sdk/issues/980)) ([28bd4b2](https://github.com/FilOzone/synapse-sdk/commit/28bd4b2486dd85560a8b9ff8c8fdb384722f8bda))

## [0.9.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.9.0...synapse-core-v0.9.1) (2026-09-22)


### Bug Fixes

* remove delete piece batch size limits ([#971](https://github.com/FilOzone/synapse-sdk/issues/971)) ([87cda5d](https://github.com/FilOzone/synapse-sdk/commit/87cda5d53c50cd9bdd0203ebc16129c5b91a5c1a))
* **storage:** add legacy dataset batch limit ([#961](https://github.com/FilOzone/synapse-sdk/issues/961)) ([ce94aab](https://github.com/FilOzone/synapse-sdk/commit/ce94aab69478be67177ca370722d2029fa250aa5))
* **storage:** prefer compact data sets over legacy ones ([#960](https://github.com/FilOzone/synapse-sdk/issues/960)) ([6a9d43d](https://github.com/FilOzone/synapse-sdk/commit/6a9d43d8b4a8e7c426f72fee829862ac622006be))


### Chores

* **synapse-core:** remove FWSS StateView override ([#959](https://github.com/FilOzone/synapse-sdk/issues/959)) ([44fecae](https://github.com/FilOzone/synapse-sdk/commit/44fecae5af68754bae62be29dbaba89f3fc844a2))

## [0.9.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.8.1...synapse-core-v0.9.0) (2026-09-03)


### ⚠ BREAKING CHANGES

* correct storage cost and fee calculations ([#946](https://github.com/FilOzone/synapse-sdk/issues/946))
* remove piece metadata getters ([#936](https://github.com/FilOzone/synapse-sdk/issues/936))

### Features

* compact empty piece metadata in add-pieces calldata ([#953](https://github.com/FilOzone/synapse-sdk/issues/953)) ([e570649](https://github.com/FilOzone/synapse-sdk/commit/e57064975d47491df715d96fe1e387320dacb6a2))
* correct storage cost and fee calculations ([#946](https://github.com/FilOzone/synapse-sdk/issues/946)) ([2be8ee5](https://github.com/FilOzone/synapse-sdk/commit/2be8ee57b5bec14b85ac1c6926a69e4006c63b08))
* remove piece metadata getters ([#936](https://github.com/FilOzone/synapse-sdk/issues/936)) ([8e0ee82](https://github.com/FilOzone/synapse-sdk/commit/8e0ee82a16a6a48c3680a14281cab3fd753d991f))
* **synapse-core:** add piece batcher with message-size addPieces limiter ([c63520a](https://github.com/FilOzone/synapse-sdk/commit/c63520a7385dbd2ebe9a06b1350975c79612f758))
* **synapse-sdk:** batch storage uploads by default ([#935](https://github.com/FilOzone/synapse-sdk/issues/935)) ([1af645a](https://github.com/FilOzone/synapse-sdk/commit/1af645a395a883a2239e951493a49084011ad42b))


### Bug Fixes

* enforce the 40-piece limit for addPieces operations ([#956](https://github.com/FilOzone/synapse-sdk/issues/956)) ([95707ac](https://github.com/FilOzone/synapse-sdk/commit/95707ac015f547ea1ba1181c87e2f66504cd4895))
* **synapse-core:** delay batch flush until parking settles ([08bcc60](https://github.com/FilOzone/synapse-sdk/commit/08bcc60fa13b67d813a067835c3dce9ca0c0757f))
* **synapse-core:** sign new dataset pulls correctly ([#955](https://github.com/FilOzone/synapse-sdk/issues/955)) ([b0cf4a7](https://github.com/FilOzone/synapse-sdk/commit/b0cf4a7dd0524a4085af9714b2b65f19da87a41b))


### Chores

* commit lockfile and update package dependencies ([#947](https://github.com/FilOzone/synapse-sdk/issues/947)) ([26bccbb](https://github.com/FilOzone/synapse-sdk/commit/26bccbbf1e84eaa42e40eeaddf7a7656ac9cf4d6))
* **synapse-core:** update FWSS StateView addresses ([#952](https://github.com/FilOzone/synapse-sdk/issues/952)) ([f41666e](https://github.com/FilOzone/synapse-sdk/commit/f41666e4484adf12b5d0c46bbaf772ed752df447))

## [0.8.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.8.0...synapse-core-v0.8.1) (2026-08-25)


### Bug Fixes

* deprecate piece metadata getters ([#938](https://github.com/FilOzone/synapse-sdk/issues/938)) ([4d15951](https://github.com/FilOzone/synapse-sdk/commit/4d15951b6a2e2f80f9d2bb5eb211236fc908c374))

## [0.8.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.7.1...synapse-core-v0.8.0) (2026-08-21)


### ⚠ BREAKING CHANGES

* actions pagination and active piece count removal (#914, #913)

### Features

* actions pagination and active piece count removal ([#914](https://github.com/FilOzone/synapse-sdk/issues/914), [#913](https://github.com/FilOzone/synapse-sdk/issues/913)) ([b1fdbe9](https://github.com/FilOzone/synapse-sdk/commit/b1fdbe98fefe3e16e56d70bb1d3db57d3444115a))
* add batch piece deletion ([#898](https://github.com/FilOzone/synapse-sdk/issues/898)) ([61169d1](https://github.com/FilOzone/synapse-sdk/commit/61169d1661f6f84c15a2db4c9e462a56dbc58e96))
* add support for Curios's confirmedTxHash ([#912](https://github.com/FilOzone/synapse-sdk/issues/912)) ([3b0af02](https://github.com/FilOzone/synapse-sdk/commit/3b0af02644a595ee427ab1bbcb534d717b6a9730))
* support custom client for reads ([#909](https://github.com/FilOzone/synapse-sdk/issues/909)) ([1b8b54e](https://github.com/FilOzone/synapse-sdk/commit/1b8b54e873bf28002fa045bf56940adbe10d44d3))


### Bug Fixes

* **synapse-core:** accept deployment contracts metadata ([#907](https://github.com/FilOzone/synapse-sdk/issues/907)) ([1247c3d](https://github.com/FilOzone/synapse-sdk/commit/1247c3d716006693117e3cacb298a661d52040da))


### Chores

* **synapse-core:** publish v1.3.1 Mainnet addresses ([#916](https://github.com/FilOzone/synapse-sdk/issues/916)) ([44ffc12](https://github.com/FilOzone/synapse-sdk/commit/44ffc12fd9b5390820d9642148f6a36b9b2baed4))
* **synapse-core:** update filecoin-services ref to v1.3.1 ([#911](https://github.com/FilOzone/synapse-sdk/issues/911)) ([466767d](https://github.com/FilOzone/synapse-sdk/commit/466767dddb963c69ede66b50eeb5f111e4d8a4ab))

## [0.7.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.7.0...synapse-core-v0.7.1) (2026-07-23)


### Bug Fixes

* omit sender from read-only contract calls ([#876](https://github.com/FilOzone/synapse-sdk/issues/876)) ([72eb93e](https://github.com/FilOzone/synapse-sdk/commit/72eb93e6c7de4ffadb7fb869fb3a3aa1215b5e7e))
* **sdk:** harden provider health checks ([#886](https://github.com/FilOzone/synapse-sdk/issues/886)) ([a80d308](https://github.com/FilOzone/synapse-sdk/commit/a80d308a872797bf84f333df1e5aa6bf30fb67ef))
* **synapse-core:** validate PDP verifier address checksum ([#897](https://github.com/FilOzone/synapse-sdk/issues/897)) ([ad518d5](https://github.com/FilOzone/synapse-sdk/commit/ad518d5f51dcff34a4e5e70ed9ebd0313659d9c9))

## [0.7.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.6.1...synapse-core-v0.7.0) (2026-06-11)


### ⚠ BREAKING CHANGES

* **costs:** per-operation pricing price list ([#823](https://github.com/FilOzone/synapse-sdk/issues/823))
* provider-relayed service termination as the default path ([#827](https://github.com/FilOzone/synapse-sdk/issues/827))

### Features

* **costs:** per-operation pricing price list ([#823](https://github.com/FilOzone/synapse-sdk/issues/823)) ([66af832](https://github.com/FilOzone/synapse-sdk/commit/66af8327430737437e96294a76210033efba9a45))
* provider-relayed service termination as the default path ([#827](https://github.com/FilOzone/synapse-sdk/issues/827)) ([06152d0](https://github.com/FilOzone/synapse-sdk/commit/06152d0124bbb829592f37d729e8fa34ffb2238a))


### Bug Fixes

* **synapse-core:** update filecoin-services ref to v1.3.0 ([#831](https://github.com/FilOzone/synapse-sdk/issues/831)) ([b500c44](https://github.com/FilOzone/synapse-sdk/commit/b500c4488f4b02900bd5abbdbf60eda50466676d))
* update termination service error handling and response schemas ([#842](https://github.com/FilOzone/synapse-sdk/issues/842)) ([71b300f](https://github.com/FilOzone/synapse-sdk/commit/71b300f16a439f0378c04b72433e0b94bb31da44))


### Chores

* **synapse-core:** update filecoin-services ref to final v1.3.0 deployments ([#844](https://github.com/FilOzone/synapse-sdk/issues/844)) ([94e2a0d](https://github.com/FilOzone/synapse-sdk/commit/94e2a0d4ca2b746b9be082208a0a359ed97a003f))
* update to pnpm 11 and dependencies across multiple packages ([95a620c](https://github.com/FilOzone/synapse-sdk/commit/95a620c619fcfcde3d575895b1c0ae99092a5e5a))

## [0.6.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.6.0...synapse-core-v0.6.1) (2026-06-09)


### Bug Fixes

* **synapse-core:** keep findPiece polling through transient 404s ([#828](https://github.com/FilOzone/synapse-sdk/issues/828)) ([fadc836](https://github.com/FilOzone/synapse-sdk/commit/fadc836e65804311aca3bd2276861acabe42313f))

## [0.6.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.5.2...synapse-core-v0.6.0) (2026-06-04)


### ⚠ BREAKING CHANGES

* **typehash:** DeleteDataSetPermission is replaced by TerminateServicePermission. Existing session keys must be re-minted; passing a stale session key to Synapse.create() fails because the default permission set no longer matches.
* **piece:** vendor PieceCID, redesign API ([#795](https://github.com/FilOzone/synapse-sdk/issues/795))

### Features

* cap addPieces batches at 40, tighten piece metadata limits ([#814](https://github.com/FilOzone/synapse-sdk/issues/814)) ([06b4f65](https://github.com/FilOzone/synapse-sdk/commit/06b4f65a4c02e689e7755868e559200983985161))
* **piece:** vendor PieceCID, redesign API ([#795](https://github.com/FilOzone/synapse-sdk/issues/795)) ([ec0c254](https://github.com/FilOzone/synapse-sdk/commit/ec0c2543834c2b833c91a33f5e5bdfaabbfb8b0e))


### Bug Fixes

* improve retry and poll logic ([#813](https://github.com/FilOzone/synapse-sdk/issues/813)) ([3eafe1f](https://github.com/FilOzone/synapse-sdk/commit/3eafe1f62e896bcdf288f007a74c24ac27b40200))
* remove left-over withIPNI metadata ([#822](https://github.com/FilOzone/synapse-sdk/issues/822)) ([2e40f83](https://github.com/FilOzone/synapse-sdk/commit/2e40f8376b148c7008f607cd0b0a815bbe8fc3ac))
* **session-key:** name missing permissions in Synapse.create error ([#805](https://github.com/FilOzone/synapse-sdk/issues/805)) ([000d276](https://github.com/FilOzone/synapse-sdk/commit/000d27622c36ab3989f4a6cf9bff98967ac522e7))
* **typehash:** rename DeleteDataSet auth to TerminateService ([#796](https://github.com/FilOzone/synapse-sdk/issues/796)) ([3d1729d](https://github.com/FilOzone/synapse-sdk/commit/3d1729da142b14dbca2eb3bac4d76528186e0a33))


### Chores

* **deps:** bump multiformats from 13.4.2 to 14.0.0 ([#787](https://github.com/FilOzone/synapse-sdk/issues/787)) ([54f2c92](https://github.com/FilOzone/synapse-sdk/commit/54f2c92d0e341404ecb40588e33f0a0d888fe3df))
* **devnet:** add new db shape to devnet schema check ([#821](https://github.com/FilOzone/synapse-sdk/issues/821)) ([d80aad3](https://github.com/FilOzone/synapse-sdk/commit/d80aad33aeaab51b177ec4fe514209a93f984355))
* **synapse-core:** update filecoin-services ref to v1.2.1 ([#812](https://github.com/FilOzone/synapse-sdk/issues/812)) ([6e34ee9](https://github.com/FilOzone/synapse-sdk/commit/6e34ee996adcb499f0ee317c4eff6c205869e216))
* updates deps and knip fixes ([#810](https://github.com/FilOzone/synapse-sdk/issues/810)) ([259cd5c](https://github.com/FilOzone/synapse-sdk/commit/259cd5cb323d6dae5c211707a83c6787500cb576))

## [Unreleased]


### ⚠ BREAKING CHANGES

* **typehash:** `DeleteDataSetPermission` has been replaced by `TerminateServicePermission`. Existing session keys must be re-minted. Passing a stale session key to `Synapse.create()` throws because the full default permission set no longer matches.


### Features

* **typehash:** rename DeleteDataSet typed data to TerminateService

## [0.5.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.5.1...synapse-core-v0.5.2) (2026-05-07)


### Bug Fixes

* **core:** make streaming upload reachable in Node ([#776](https://github.com/FilOzone/synapse-sdk/issues/776)) ([3236a27](https://github.com/FilOzone/synapse-sdk/commit/3236a27606ef337b70b4f1f6b85bf2405469dc19))

## [0.5.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.5.0...synapse-core-v0.5.1) (2026-05-06)


### Bug Fixes

* update README.md to provide an overview of the @filoz/synapse-core package and its utilities ([#773](https://github.com/FilOzone/synapse-sdk/issues/773)) ([59e439c](https://github.com/FilOzone/synapse-sdk/commit/59e439c2aef821968ba6496ef38502bb243e875a))

## [0.5.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.4.1...synapse-core-v0.5.0) (2026-05-05)


### ⚠ BREAKING CHANGES

* **synapse-core:** drop fundedUntilEpoch, add grossCoverageInEpochs ([#760](https://github.com/FilOzone/synapse-sdk/issues/760))
* **typehash:** existing session keys for DeleteDataSetPermission must be re-minted. Passing a stale session key to Synapse.create() throws because the permission hash no longer matches.

### Features

* enhance PDP provider handling with active product checks and add tests ([e20d2e5](https://github.com/FilOzone/synapse-sdk/commit/e20d2e541106d11194a66b443a481246d9fcb2d8))
* **synapse-core:** add epochsToHours and epochsToDays utilities ([32622ff](https://github.com/FilOzone/synapse-sdk/commit/32622ffbbcf1e8f1667e3f9bf4544f6600a048e6))
* **synapse-core:** add runwayInEpochs to account state resolution ([d6d566c](https://github.com/FilOzone/synapse-sdk/commit/d6d566c3fe64a051441eae2615e5077e19be65be))
* **synapse-core:** drop fundedUntilEpoch, add grossCoverageInEpochs ([#760](https://github.com/FilOzone/synapse-sdk/issues/760)) ([0b4772c](https://github.com/FilOzone/synapse-sdk/commit/0b4772c146f71590262025133ee958301b0f32fe))
* **synapse-core:** harden encodePDPCapabilities ([d5e49cd](https://github.com/FilOzone/synapse-sdk/commit/d5e49cd828e10e129844038c583ced7fc5379550))
* **synapse-core:** normalize sp-registry zero-state returns ([96b8f2a](https://github.com/FilOzone/synapse-sdk/commit/96b8f2ab4b5287ceba0f2634f6fdcb5819d8c25d))
* **synapse-core:** refactor PDP capability handling and improve validation ([4607b96](https://github.com/FilOzone/synapse-sdk/commit/4607b96a5ef3dd9e98f87affd0f437e30f1c4b98))
* **synapse-core:** validate sp-registry writes before simulate ([d14ca74](https://github.com/FilOzone/synapse-sdk/commit/d14ca748973051bfa514f5ef11908cc6dde8bdea))


### Bug Fixes

* adjust tsconfigs for TypeScript 6 compatibility ([a1dc9e5](https://github.com/FilOzone/synapse-sdk/commit/a1dc9e5ebb94856bb9a6a6a81375394919e82ba8))
* enhance pagination logic and add validation for batch size ([#750](https://github.com/FilOzone/synapse-sdk/issues/750)) ([cbe3bd6](https://github.com/FilOzone/synapse-sdk/commit/cbe3bd64b99c8a81c9ab05b10e6571aa76c80d9a))
* normalize empty outputs in fwss ([#752](https://github.com/FilOzone/synapse-sdk/issues/752)) ([52cd636](https://github.com/FilOzone/synapse-sdk/commit/52cd636ee7cefc00c9b5d4cb116c3917dfd90dca))
* normalize network error message ([#747](https://github.com/FilOzone/synapse-sdk/issues/747)) ([1b18451](https://github.com/FilOzone/synapse-sdk/commit/1b184516bcaafd9daabe86130f8a7bc0faff8d05))
* **synapse-core:** use FILECOIN_SERVICES_GIT_REF for the ref and add strict validation ([#762](https://github.com/FilOzone/synapse-sdk/issues/762)) ([79860d1](https://github.com/FilOzone/synapse-sdk/commit/79860d11b7a3cf3259249e81be6b4dcf834e092e))
* **typehash:** rename DeleteDataSet typehash param ([#757](https://github.com/FilOzone/synapse-sdk/issues/757)) ([5ce89d0](https://github.com/FilOzone/synapse-sdk/commit/5ce89d09fa717be5734283053749952e2f9b4ea6))


### Chores

* clarify `currentEpoch` in `resolveAccountState` ([ca589fa](https://github.com/FilOzone/synapse-sdk/commit/ca589fa17598943dd448ded20f5c721e4767c0b5))
* update dependencies and knip fixes ([#746](https://github.com/FilOzone/synapse-sdk/issues/746)) ([5e1dac8](https://github.com/FilOzone/synapse-sdk/commit/5e1dac868fa7baa52cf9c889b26cecc37df37fda))

## [0.4.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.4.0...synapse-core-v0.4.1) (2026-04-20)


### Features

* use PDPVerifier.findPieceIdsByCid for efficient CID→ID lookups ([#718](https://github.com/FilOzone/synapse-sdk/issues/718)) ([3ac48a9](https://github.com/FilOzone/synapse-sdk/commit/3ac48a93d1f1cdae4dd1498a5d90d7ebff0e4c4c))


### Bug Fixes

* capture error cause in serialisation ([#727](https://github.com/FilOzone/synapse-sdk/issues/727)) ([d0f3372](https://github.com/FilOzone/synapse-sdk/commit/d0f3372d1e998f2a714feb1dc8508a85b9d78897))
* fix out of gas problems with `getClientDataSets` ([#734](https://github.com/FilOzone/synapse-sdk/issues/734)) ([c49c18e](https://github.com/FilOzone/synapse-sdk/commit/c49c18e9dcd1fc2ec8fb42cb11eb12b5eb01827e))
* normalize empty outputs for pdp-verifier ([#723](https://github.com/FilOzone/synapse-sdk/issues/723)) ([187e8a4](https://github.com/FilOzone/synapse-sdk/commit/187e8a4152719c485f2d6f09e3f6c770752a78c3))
* remove custom fetch for pulled POSTs ([#732](https://github.com/FilOzone/synapse-sdk/issues/732)) ([9b63e7e](https://github.com/FilOzone/synapse-sdk/commit/9b63e7eb4bdae6c41474c94d64614735137cadaf))


### Chores

* update msw package version to 2.12.14 in workspace and mock service worker files ([4865ff7](https://github.com/FilOzone/synapse-sdk/commit/4865ff79d229ed29987c4b7fe27367f4aadddfcb))
* update to knip 6 ([c61d771](https://github.com/FilOzone/synapse-sdk/commit/c61d7711d439791fccf07acd6fc9b42f16592a28))

## [0.4.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.3.3...synapse-core-v0.4.0) (2026-04-02)


### ⚠ BREAKING CHANGES

* rename getProviderIds to getEndorsedProviderIds and getApprovedProviders to getApprovedProvidersIds
* cleanup sp entrypoint

### Features

* cleanup sp entrypoint ([9bb9f26](https://github.com/FilOzone/synapse-sdk/commit/9bb9f26d8a8f509f8d6f4825cc6f9724f65cb5d1))
* **core:** preserve non-standard SP registry capabilities in PDPOffering ([#687](https://github.com/FilOzone/synapse-sdk/issues/687)) ([716e309](https://github.com/FilOzone/synapse-sdk/commit/716e3090885418c4903bc30d454c2a03237cc66b))
* rename getProviderIds to getEndorsedProviderIds and getApprovedProviders to getApprovedProvidersIds ([eced30c](https://github.com/FilOzone/synapse-sdk/commit/eced30c1f0c5376cd4dfe52ca6fe8908ad5d9266))
* **synapse-core:** support paginated client dataset reads from FWSS ([#698](https://github.com/FilOzone/synapse-sdk/issues/698)) ([6435cc2](https://github.com/FilOzone/synapse-sdk/commit/6435cc2f23e7b078197923acfe902ef800926d90))


### Bug Fixes

* rename getApprovedProvidersIds to getApprovedProviderIds and update related imports ([2407514](https://github.com/FilOzone/synapse-sdk/commit/2407514f2d2a22829215519930b0af83a92054c2))


### Chores

* update providers ids new names and return type in more places ([80799c0](https://github.com/FilOzone/synapse-sdk/commit/80799c0579ef7c8f964cc7aac3bd123982770358))

## [0.3.3](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.3.2...synapse-core-v0.3.3) (2026-03-30)


### Bug Fixes

* remove unused storage cost calculation utility and export zod schemas ([1fd793b](https://github.com/FilOzone/synapse-sdk/commit/1fd793b9449e9c24387bed2905abe7899290920e))


### Chores

* update biome and fix issues ([f5e8abd](https://github.com/FilOzone/synapse-sdk/commit/f5e8abd4b006e4818717d16f1ede49cb80a2fc3f))

## [0.3.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.3.1...synapse-core-v0.3.2) (2026-03-30)


### Bug Fixes

* **core:** fall back to Blob fetch body when ReadableStream not supported ([#681](https://github.com/FilOzone/synapse-sdk/issues/681)) ([6142cc4](https://github.com/FilOzone/synapse-sdk/commit/6142cc4fa119b2e830c9217979ed52e780f3c1b6))


### Chores

* **abi:** update ABI for 1.2.0 filecoin-services release ([#688](https://github.com/FilOzone/synapse-sdk/issues/688)) ([0259413](https://github.com/FilOzone/synapse-sdk/commit/0259413b86dd31e09c7bbc5c0d2f93cf50daadd6))

## [0.3.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.3.0...synapse-core-v0.3.1) (2026-03-17)


### Features

* new usdfc dataset sybil fee ([#666](https://github.com/FilOzone/synapse-sdk/issues/666)) ([f1bfc44](https://github.com/FilOzone/synapse-sdk/commit/f1bfc44f946a0f6fbc5d4a80c4151e5e37c8824d))


### Bug Fixes

* pieceStatus confuses piece ownership. Closes [#296](https://github.com/FilOzone/synapse-sdk/issues/296) ([#655](https://github.com/FilOzone/synapse-sdk/issues/655)) ([be76ad1](https://github.com/FilOzone/synapse-sdk/commit/be76ad1e557dd48fe99c68060363e0c93574d7fd))
* support multi sp upload flow in react and demo ([#675](https://github.com/FilOzone/synapse-sdk/issues/675)) ([7f70914](https://github.com/FilOzone/synapse-sdk/commit/7f70914e301a6969d5a1a6d1f06e6866d62f48d5))

## [0.3.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.2.3...synapse-core-v0.3.0) (2026-03-10)


### ⚠ BREAKING CHANGES

* New synapse costs API ([#632](https://github.com/FilOzone/synapse-sdk/issues/632))

### Features

* New synapse costs API ([#632](https://github.com/FilOzone/synapse-sdk/issues/632)) ([ea2a6c3](https://github.com/FilOzone/synapse-sdk/commit/ea2a6c36f36486c598cb89903c0c394a9f3e6fcc))

## [0.2.3](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.2.2...synapse-core-v0.2.3) (2026-03-02)


### Bug Fixes

* **core:** replace getChain with asChain to preserve custom chain configs ([#643](https://github.com/FilOzone/synapse-sdk/issues/643)) ([fdc80bc](https://github.com/FilOzone/synapse-sdk/commit/fdc80bcb5291be64663f9b76315bc4ff25349028))
* **session-key:** use accountless client for getExpirations reads ([#645](https://github.com/FilOzone/synapse-sdk/issues/645)) ([268a736](https://github.com/FilOzone/synapse-sdk/commit/268a736a69b0c25185d03d1715d28600c804c69c))

## [0.2.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.2.1...synapse-core-v0.2.2) (2026-02-26)


### Features

* **storage:** extract provider selection to synapse-core and update docs for multi-copy ([ae0eea9](https://github.com/FilOzone/synapse-sdk/commit/ae0eea96956b958c4e9554edc8643f378cf4c15e))
* **synapse-core:** add SP-to-SP piece pull functionality ([#544](https://github.com/FilOzone/synapse-sdk/issues/544)) ([afe0ae0](https://github.com/FilOzone/synapse-sdk/commit/afe0ae0abc95f3589b8506bf6a06fa9a15556ebe))


### Chores

* **master:** release synapse-core 0.2.2 ([92fd0cb](https://github.com/FilOzone/synapse-sdk/commit/92fd0cb81f986e6dcee5b732324266bb00440eff))
* **master:** release synapse-sdk 0.37.2 ([c4396e1](https://github.com/FilOzone/synapse-sdk/commit/c4396e145160ffdf0591cecb6546f93af86e6c8e))

## [0.2.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.2.0...synapse-core-v0.2.1) (2026-02-25)


### Features

* new core piece url retriever ([#617](https://github.com/FilOzone/synapse-sdk/issues/617)) ([d1e7018](https://github.com/FilOzone/synapse-sdk/commit/d1e7018c93cb45bf2cfe0a5b2d81ed4a0ff3e72d))
* new session keys with viem ([#618](https://github.com/FilOzone/synapse-sdk/issues/618)) ([ad9ebe7](https://github.com/FilOzone/synapse-sdk/commit/ad9ebe7cc7792f42c980f1d1b9c51bd574fc674b))


### Bug Fixes

* **metadata:** validate metadata values are strings before length check ([#615](https://github.com/FilOzone/synapse-sdk/issues/615)) ([be6133f](https://github.com/FilOzone/synapse-sdk/commit/be6133f7c9a482ed9e06a0a45418160f13d88f65))
* **pay:** require explicit allowances when approving custom operators ([#616](https://github.com/FilOzone/synapse-sdk/issues/616)) ([b5820c9](https://github.com/FilOzone/synapse-sdk/commit/b5820c9d2b507bbb09d14bc11ad6866097c10b6e))


### Chores

* biome 2.4.4 ([#626](https://github.com/FilOzone/synapse-sdk/issues/626)) ([061d5b1](https://github.com/FilOzone/synapse-sdk/commit/061d5b15d0ad932cdc6621a3dd5030ee6e420e43))
* update biome ([#609](https://github.com/FilOzone/synapse-sdk/issues/609)) ([fe2b365](https://github.com/FilOzone/synapse-sdk/commit/fe2b3651ca17087a6f9ed31216aed64afaa756fa))
* update msw package version to 2.12.10 in workspace and mock service worker files ([#610](https://github.com/FilOzone/synapse-sdk/issues/610)) ([c046b7a](https://github.com/FilOzone/synapse-sdk/commit/c046b7a9e36a1f8e5de2fc70bab2cc203b5ebaa2))

## [0.2.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.1.4...synapse-core-v0.2.0) (2026-02-11)


### ⚠ BREAKING CHANGES

* change params to options object and remove withIpni ([#601](https://github.com/FilOzone/synapse-sdk/issues/601))
* reorganize sp actions
* transition from ethers to viem ([#555](https://github.com/FilOzone/synapse-sdk/issues/555))
* replace `getMaxProvingPeriod()` and `getChallengeWindow()` with `getPDPConfig()` ([#526](https://github.com/FilOzone/synapse-sdk/issues/526))
* use activePieceCount for accurate piece tracking ([#517](https://github.com/FilOzone/synapse-sdk/issues/517))

### refactor

* replace `getMaxProvingPeriod()` and `getChallengeWindow()` with `getPDPConfig()` ([#526](https://github.com/FilOzone/synapse-sdk/issues/526)) ([a4956c7](https://github.com/FilOzone/synapse-sdk/commit/a4956c7d3aa6f78573ed87153da2fcd4b8dc8254))


### Features

* add devnet support ([#527](https://github.com/FilOzone/synapse-sdk/issues/527)) ([773551b](https://github.com/FilOzone/synapse-sdk/commit/773551bf1e9cf4cdc49aeb63a47a81f8dc5cb9e1))
* add the json rpc mock modules ([370b6ed](https://github.com/FilOzone/synapse-sdk/commit/370b6ed02950658a8fe4975565cf91f0ba2d029b))
* change params to options object and remove withIpni ([#601](https://github.com/FilOzone/synapse-sdk/issues/601)) ([0d529e2](https://github.com/FilOzone/synapse-sdk/commit/0d529e269332dc83f0bd43e14fe68f6602c0b90f))
* Endorsements Service ([#553](https://github.com/FilOzone/synapse-sdk/issues/553)) ([fba3280](https://github.com/FilOzone/synapse-sdk/commit/fba328044ec926317f72075ba2dfe611ecd9ba64))
* **examples/cli:** add get-sp-peer-ids command ([#546](https://github.com/FilOzone/synapse-sdk/issues/546)) ([8aafdf1](https://github.com/FilOzone/synapse-sdk/commit/8aafdf1c0b8ba1b729898898aec4aeb47f5ac6a4))
* reorganize sp actions ([929eeaf](https://github.com/FilOzone/synapse-sdk/commit/929eeaf2a4fd5a148fc9fddd6d2846b9552e2016))
* transition from ethers to viem ([#555](https://github.com/FilOzone/synapse-sdk/issues/555)) ([3741241](https://github.com/FilOzone/synapse-sdk/commit/37412415eba0b1204b6b14d00bac68aaf35afca1))
* use activePieceCount for accurate piece tracking ([#517](https://github.com/FilOzone/synapse-sdk/issues/517)) ([59fd863](https://github.com/FilOzone/synapse-sdk/commit/59fd8634c48df588460cf67b8518d81c4c171e4a))


### Bug Fixes

* move default nonces to the sign functions ([9b3f73f](https://github.com/FilOzone/synapse-sdk/commit/9b3f73f5a3478e8757cc6f1898ab591c06ea8bda))
* namespace upload types ([d7b9661](https://github.com/FilOzone/synapse-sdk/commit/d7b9661c8a77f31eb51a6f6bd29a1f104cbfe53a))
* revert back uploads to uint8array and stream ([67a17ee](https://github.com/FilOzone/synapse-sdk/commit/67a17ee8190cf3574bf5f642fa277ff32e01a87e))
* simplify upload input to Blob ([908c042](https://github.com/FilOzone/synapse-sdk/commit/908c0429e0243e1cd4304506fe0f62244fbef494))
* treat status code 202 for findPiece as a retry ([6b9e03f](https://github.com/FilOzone/synapse-sdk/commit/6b9e03f06cd469a0f8365f725881cd87a71f41dc))


### Chores

* add docs build to packages ci ([810d7a8](https://github.com/FilOzone/synapse-sdk/commit/810d7a82a497bb9b2e788333d70a89a607e4db33)), closes [#468](https://github.com/FilOzone/synapse-sdk/issues/468)
* add msw to catalog and add update:msw script ([81f8aa4](https://github.com/FilOzone/synapse-sdk/commit/81f8aa4d4e2860d3a549718f1913c7a9830456b2))
* **docs:** fix code blocks ([b90b3fb](https://github.com/FilOzone/synapse-sdk/commit/b90b3fb0937f14670361e65760b8076f51e663d1))
* improve documentation ([3d536ac](https://github.com/FilOzone/synapse-sdk/commit/3d536acc636229c15351295a7b6cc92f4b3c9484))
* linter ([ac0e76e](https://github.com/FilOzone/synapse-sdk/commit/ac0e76eda0192fbb3be045374bbea2eb6ee63272))
* pnpm security and catalog ([123b89c](https://github.com/FilOzone/synapse-sdk/commit/123b89c178f2597a35168e7ebddb440d1dda0816))
* re-add `getMaxProvingPeriod` and `challengeWindow` function ([#550](https://github.com/FilOzone/synapse-sdk/issues/550)) ([62bb92a](https://github.com/FilOzone/synapse-sdk/commit/62bb92a27401b8fe9e874e124668e2cc0b8c45c4))
* remove outdated NETWORK_FEE mock ([#552](https://github.com/FilOzone/synapse-sdk/issues/552)) ([9f8ea3e](https://github.com/FilOzone/synapse-sdk/commit/9f8ea3ea2f3ebec8cd76b78d389d6f02c2837cb8))
* update docs and export missing types ([8061afb](https://github.com/FilOzone/synapse-sdk/commit/8061afb2ab980b8a25162442f82a047108fd10cc))
* update msw ([#465](https://github.com/FilOzone/synapse-sdk/issues/465)) ([ea02a6d](https://github.com/FilOzone/synapse-sdk/commit/ea02a6dba86ad91a012c4ef6bb167c5fa774cc67))
* update viem/wagmi and markdown lint ([#478](https://github.com/FilOzone/synapse-sdk/issues/478)) ([3f023f6](https://github.com/FilOzone/synapse-sdk/commit/3f023f6bb426a67afca917b73d41ac063d158487))

## [0.1.4](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.1.3...synapse-core-v0.1.4) (2025-12-02)


### Features

* auctionPriceAt ([#454](https://github.com/FilOzone/synapse-sdk/issues/454)) ([b38d81f](https://github.com/FilOzone/synapse-sdk/commit/b38d81fb912c6388804ba917154be8e2d61151b3))


### Chores

* **deps-dev:** bump @biomejs/biome from 2.3.5 to 2.3.6 ([#448](https://github.com/FilOzone/synapse-sdk/issues/448)) ([ebcab4e](https://github.com/FilOzone/synapse-sdk/commit/ebcab4ea166aa69c35d988ff2356b3f5972af351))
* **deps-dev:** bump @biomejs/biome from 2.3.6 to 2.3.7 ([#459](https://github.com/FilOzone/synapse-sdk/issues/459)) ([d3c65a8](https://github.com/FilOzone/synapse-sdk/commit/d3c65a806e4819bbc560f5a7087f79eec31417a5))
* **deps-dev:** bump @biomejs/biome from 2.3.7 to 2.3.8 ([#476](https://github.com/FilOzone/synapse-sdk/issues/476)) ([d95f812](https://github.com/FilOzone/synapse-sdk/commit/d95f812d7752a9b1dcb46219a4857eb99b54ebf0))

## [0.1.3](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.1.2...synapse-core-v0.1.3) (2025-11-17)


### Features

* streaming upload support ([9510752](https://github.com/FilOzone/synapse-sdk/commit/95107525d2dc71590cfbe07ab9d53f59fe44252f))


### Bug Fixes

* error outputs out of lotus are weird ([#411](https://github.com/FilOzone/synapse-sdk/issues/411)) ([341eeff](https://github.com/FilOzone/synapse-sdk/commit/341eeff0692b768e7a8cf99c74511df58e719192))


### Chores

* plumb AbortSignal through upload flow, address feedback ([077fc92](https://github.com/FilOzone/synapse-sdk/commit/077fc921a9522e6aafd8625c4b415f0031ad1a23))
* update calibnet SessionKeyRegistry address ([#431](https://github.com/FilOzone/synapse-sdk/issues/431)) ([3137130](https://github.com/FilOzone/synapse-sdk/commit/3137130d2daf816739f51c30df372b31ba62668f))
* update deps ([#432](https://github.com/FilOzone/synapse-sdk/issues/432)) ([6a9205b](https://github.com/FilOzone/synapse-sdk/commit/6a9205beede7b425469608980d2500c16884aa08))

## [0.1.2](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.1.1...synapse-core-v0.1.2) (2025-11-04)


### Features

* update FWSS Mainnet addresses ([2b9a17c](https://github.com/FilOzone/synapse-sdk/commit/2b9a17c1e035fa5d7896d42e3d84e34fc33b319d))
* update FWSS Mainnet addresses ([#391](https://github.com/FilOzone/synapse-sdk/issues/391)) ([2b9a17c](https://github.com/FilOzone/synapse-sdk/commit/2b9a17c1e035fa5d7896d42e3d84e34fc33b319d))


### Chores

* fix docs ([#397](https://github.com/FilOzone/synapse-sdk/issues/397)) ([196e735](https://github.com/FilOzone/synapse-sdk/commit/196e7352c982d90553f5b186acfdb724077b8a26))
* simplify linting and make sure git hook works ([#394](https://github.com/FilOzone/synapse-sdk/issues/394)) ([ee8a83d](https://github.com/FilOzone/synapse-sdk/commit/ee8a83d5b737eabb6dec5d9c0f821ea6370f2496))

## [0.1.1](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.1.0...synapse-core-v0.1.1) (2025-11-03)


### Bug Fixes

* core abis in sdk ([#372](https://github.com/FilOzone/synapse-sdk/issues/372)) ([2b70909](https://github.com/FilOzone/synapse-sdk/commit/2b709094ae4a6b96c2fd7e5d6400ff79ecd5bb7f))


### Chores

* convert fwss tests to jsonrpc mocks ([#384](https://github.com/FilOzone/synapse-sdk/issues/384)) ([947c25e](https://github.com/FilOzone/synapse-sdk/commit/947c25e83d4f66709e4b2c7e6a4500c029257a8c))
* **deps-dev:** bump @biomejs/biome from 2.2.7 to 2.3.1 ([#352](https://github.com/FilOzone/synapse-sdk/issues/352)) ([ed8cee6](https://github.com/FilOzone/synapse-sdk/commit/ed8cee6ec505fa188d10d6ae668da24b8d087c08))

## [0.1.0](https://github.com/FilOzone/synapse-sdk/compare/synapse-core-v0.0.1...synapse-core-v0.1.0) (2025-10-29)


### ⚠ BREAKING CHANGES

* create dataset and add pieces ([#357](https://github.com/FilOzone/synapse-sdk/issues/357))

### Features

* better curio error and polling ([#344](https://github.com/FilOzone/synapse-sdk/issues/344)) ([d4d44c6](https://github.com/FilOzone/synapse-sdk/commit/d4d44c6de5001e4f58eb36753b95904971492ce1)), closes [#331](https://github.com/FilOzone/synapse-sdk/issues/331)
* create dataset and add pieces ([#357](https://github.com/FilOzone/synapse-sdk/issues/357)) ([662904d](https://github.com/FilOzone/synapse-sdk/commit/662904d83ca1e2eac706b9e1ec6d6d0299dbbbba)), closes [#264](https://github.com/FilOzone/synapse-sdk/issues/264)
* delete piece errors ([#354](https://github.com/FilOzone/synapse-sdk/issues/354)) ([f57cc6a](https://github.com/FilOzone/synapse-sdk/commit/f57cc6af41086694b21289cba78ed1c11ae7360a))
* reset versioning to continue 0.x development ([ce58d21](https://github.com/FilOzone/synapse-sdk/commit/ce58d215492a8a80f836d9451655b8b70d680f2a))
* **ServiceProviderRegistry:** support latest ABI ([#364](https://github.com/FilOzone/synapse-sdk/issues/364)) ([a34dacc](https://github.com/FilOzone/synapse-sdk/commit/a34dacc0ecd470a06bc98148ea9f72cf85caf5ab))
* update to latest abi, including SP registry changes ([#361](https://github.com/FilOzone/synapse-sdk/issues/361)) ([a2c2dea](https://github.com/FilOzone/synapse-sdk/commit/a2c2dea1adc12281d68668e57b4deee22a9827e1))
* use random nonce for AddPieces operations ([80eebea](https://github.com/FilOzone/synapse-sdk/commit/80eebea0c148bbdec9d6e485cf07c40d88009e82))


### Chores

* merge core and react ([#335](https://github.com/FilOzone/synapse-sdk/issues/335)) ([0e0262b](https://github.com/FilOzone/synapse-sdk/commit/0e0262b5a0f5aa7d41b907b5a81dfd7d53c51905))

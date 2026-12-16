# Changelog

## [0.3.1](https://github.com/FilOzone/synapse-sdk/compare/keysmith-v0.3.0...keysmith-v0.3.1) (2026-12-16)


### Features

* **keysmith:** scope requests that cover every piece under a group key ([dc84215](https://github.com/FilOzone/synapse-sdk/commit/dc84215f6dacc04807d389d1d0bfc9f23effa735))

## [0.3.0](https://github.com/FilOzone/synapse-sdk/compare/keysmith-v0.2.1...keysmith-v0.3.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* **keysmith:** group names outside the new charset or limits, including non-ASCII and uppercase names, are refused on write and on read.

### Features

* **keysmith:** restrict group names to lowercase ASCII and cap path length ([#1204](https://github.com/FilOzone/synapse-sdk/issues/1204)) ([537da34](https://github.com/FilOzone/synapse-sdk/commit/537da349f052deb54e3406ee1f47b2c43cb86e91))

## [0.2.1](https://github.com/FilOzone/synapse-sdk/compare/keysmith-v0.2.0...keysmith-v0.2.1) (2026-12-01)


### Features

* **keysmith:** add stable error codes, inspectDelivery, and harden key handling ([#1188](https://github.com/FilOzone/synapse-sdk/issues/1188)) ([366637e](https://github.com/FilOzone/synapse-sdk/commit/366637e758430ae2869ac69c01a9833e68b43ed9))


### Chores

* **deps:** bump minor and patch dependencies ([#1155](https://github.com/FilOzone/synapse-sdk/issues/1155)) ([63f145e](https://github.com/FilOzone/synapse-sdk/commit/63f145ea9bbb316093bc7fed6669de9f9bc64bc9))
* **deps:** bump p-some to 8 and cborg to 7 ([#1164](https://github.com/FilOzone/synapse-sdk/issues/1164)) ([7da7c53](https://github.com/FilOzone/synapse-sdk/commit/7da7c53b75f579154cea728f14809393449d5909))

## [0.2.0](https://github.com/FilOzone/synapse-sdk/compare/keysmith-v0.1.0...keysmith-v0.2.0) (2026-11-19)


### ⚠ BREAKING CHANGES

* **keysmith:** rename keyspace to group key and scope to group ([#1130](https://github.com/FilOzone/synapse-sdk/issues/1130))
* **keysmith:** language-neutral parsing  ([#1041](https://github.com/FilOzone/synapse-sdk/issues/1041))

### Features

* add encryption guides ([#1043](https://github.com/FilOzone/synapse-sdk/issues/1043)) ([a66f409](https://github.com/FilOzone/synapse-sdk/commit/a66f409ca256af5ee02ec09701ee4aabf8e8d9eb))
* **keysmith:** authorizationHeader and pickGrant helpers ([#1083](https://github.com/FilOzone/synapse-sdk/issues/1083)) ([9954e95](https://github.com/FilOzone/synapse-sdk/commit/9954e954b6eeacb2ded89a119201a509a0b6bcf7))
* **keysmith:** language-neutral parsing  ([#1041](https://github.com/FilOzone/synapse-sdk/issues/1041)) ([ab1caaf](https://github.com/FilOzone/synapse-sdk/commit/ab1caaf41a88c3155e6e669cd524c41e010c80fb))
* **keysmith:** optional password for the keyspace key ([#1111](https://github.com/FilOzone/synapse-sdk/issues/1111)) ([db67b1a](https://github.com/FilOzone/synapse-sdk/commit/db67b1a0a82f44a85ffbccddf5a1c418fe82834b)), closes [#1110](https://github.com/FilOzone/synapse-sdk/issues/1110)
* **keysmith:** rename keyspace to group key and scope to group ([#1130](https://github.com/FilOzone/synapse-sdk/issues/1130)) ([061b111](https://github.com/FilOzone/synapse-sdk/commit/061b1110f2d1461666874eebff3448a0fa7ff474))


### Chores

* **deps:** bump playwright-test to 15 for ubuntu 26.04 runners ([#1086](https://github.com/FilOzone/synapse-sdk/issues/1086)) ([c937823](https://github.com/FilOzone/synapse-sdk/commit/c93782351b4bdc5be4f1308bba06e26407d6946f))
* fix root biome and markdownlint errors ([#1069](https://github.com/FilOzone/synapse-sdk/issues/1069)) ([858c8ba](https://github.com/FilOzone/synapse-sdk/commit/858c8ba604bdb7b24d48346e536bac8aa60b6d0c))

## 0.1.0 (2026-10-22)


### Features

* **keysmith:** per-dataset key derivation package ([#983](https://github.com/FilOzone/synapse-sdk/issues/983)) ([43d9d61](https://github.com/FilOzone/synapse-sdk/commit/43d9d6157acd61a8e51c65ee3bb47a590705f0d4))

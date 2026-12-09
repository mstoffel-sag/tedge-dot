# Changelog

## [0.0.23](https://github.com/thin-edge/tedge-dot/compare/0.0.22...0.0.23) (2026-12-09)


### Features

* build OPC UA points from an address-space scan in the OT connectors plugin ([c8f6591](https://github.com/thin-edge/tedge-dot/commit/c8f6591c42d0d6b963ba1d87c6ad4319779ed577))
* build OPC UA points from an address-space scan in the OT connectors plugin ([ac62aa3](https://github.com/thin-edge/tedge-dot/commit/ac62aa3823fc1b6073e9d346f2f9fb4a18dde460)), closes [#149](https://github.com/thin-edge/tedge-dot/issues/149)
* keep one namespace file per device ([603f8f5](https://github.com/thin-edge/tedge-dot/commit/603f8f5dc7e1e47d2fc54153153583cde3c4390f))
* mark registered OT devices with c8y_IsDevice, configurable per device ([7c11633](https://github.com/thin-edge/tedge-dot/commit/7c1163312aa646659e4fcb4806fb7d1d4622fd25))
* pause the connector for a scan, Save and send, hide passwords on screen ([4a3a55c](https://github.com/thin-edge/tedge-dot/commit/4a3a55c5713194a2b0cc16c38583ca6a3614ad93))
* **sdk:** per-device meta on the link status; device_marker override ([04e9607](https://github.com/thin-edge/tedge-dot/commit/04e9607874e0435afa360eef45595b87ae2bb30f))
* **ui:** add, create and register connector files from the OT connectors tab ([#147](https://github.com/thin-edge/tedge-dot/issues/147)) ([5aef531](https://github.com/thin-edge/tedge-dot/commit/5aef5319062957a4ef41d5f866a2d0579fd667a2))
* **ui:** reach Create from namespace from the editor, and preselect the scan's target ([fec667d](https://github.com/thin-edge/tedge-dot/commit/fec667dbf7a97f71a9223ae3da211dffb3351277))
* **ui:** say when a device already has a namespace file before scanning it ([4885ff2](https://github.com/thin-edge/tedge-dot/commit/4885ff2c4ab31335efeb3248f158032f68e5bccc))
* **ui:** show each namespace file's protocol, and match targets by protocol ([6c69876](https://github.com/thin-edge/tedge-dot/commit/6c6987639fb42a6d54cb53055ac9a1264a6feddd))
* **ui:** show the protocol address first and offer OPC UA security dropdowns ([#148](https://github.com/thin-edge/tedge-dot/issues/148)) ([eb2777e](https://github.com/thin-edge/tedge-dot/commit/eb2777e892581d0df071e31bba5467d2cf9d12ec))


### Bug Fixes

* **flows:** mark registered OT devices with c8y_IsDevice ([cde1908](https://github.com/thin-edge/tedge-dot/commit/cde190883127428cc7d4a6c41fb21e691d335c36))
* keep method points free of value settings, in the picker and the editor check ([65f6bd8](https://github.com/thin-edge/tedge-dot/commit/65f6bd88146c9677573b2cdad197372d4aaa17d7))
* scan results reach the operation, found by the plugin, after a gateway test ([624ea7d](https://github.com/thin-edge/tedge-dot/commit/624ea7d0a5a2add6cfd902039208733726e093d8))
* **sdk:** only a pushed reading pulls the reporting bound in (Rust) ([2138805](https://github.com/thin-edge/tedge-dot/commit/21388054884aa09e279695ac7abb6a9f9a4f9639)), closes [#88](https://github.com/thin-edge/tedge-dot/issues/88)
* **ui:** bring back Save and send… for an editor opened without a gateway ([7ace577](https://github.com/thin-edge/tedge-dot/commit/7ace57773a1b715044427e72b97b069a21632aaf))
* **ui:** label the checked points and the change of several points ([7f34a2a](https://github.com/thin-edge/tedge-dot/commit/7f34a2aaf2a29b4b6770958fd1c1550f37a62c32))
* **ui:** name the preset gateway in the send dialog; Save is the secondary button ([74b6e96](https://github.com/thin-edge/tedge-dot/commit/74b6e9692d4f830d31a81270ce21930d570e9707))
* **ui:** tidy proposed points and texts after a tenant test of Create from namespace ([c8e4cbe](https://github.com/thin-edge/tedge-dot/commit/c8e4cbe1c7d7e5b630c56a13e0c6d732e9ef9383))


### Performance

* **sdk:** skip the reporting pass until something is due (C and Rust) ([656619f](https://github.com/thin-edge/tedge-dot/commit/656619f1d091972fb03b08323880d0fb96803bb1))
* **sdk:** skip the reporting pass until something is due (C) ([cb06d75](https://github.com/thin-edge/tedge-dot/commit/cb06d75b524f17754a93405fe33a04174121cd82)), closes [#88](https://github.com/thin-edge/tedge-dot/issues/88)
* **sdk:** skip the reporting pass until something is due (Rust) ([31ee614](https://github.com/thin-edge/tedge-dot/commit/31ee61470af0b0ef00b73d782dde2e5fcf81391a)), closes [#88](https://github.com/thin-edge/tedge-dot/issues/88)

## [0.0.22](https://github.com/thin-edge/tedge-dot/compare/0.0.21...0.0.22) (2026-11-26)


### Features

* call device methods from Cumulocity with c8y_CallMethod ([#130](https://github.com/thin-edge/tedge-dot/issues/130)) ([f6d1c42](https://github.com/thin-edge/tedge-dot/commit/f6d1c4235182026d5729a454d51ca1e55820a222))
* manage OT connector files from Cumulocity (c8y-connector-files) ([#134](https://github.com/thin-edge/tedge-dot/issues/134)) ([94b52c0](https://github.com/thin-edge/tedge-dot/commit/94b52c0c6d7d1561adeea61c4671a4a5d363f982))


### Bug Fixes

* **bench:** let mosquitto read the stack config under AppArmor on Ubuntu 26.04 ([#133](https://github.com/thin-edge/tedge-dot/issues/133)) ([a3e7bff](https://github.com/thin-edge/tedge-dot/commit/a3e7bffcbfe0d9ee170f7dea5d332790920feda8))

## [0.0.21](https://github.com/thin-edge/tedge-dot/compare/0.0.20...0.0.21) (2026-11-17)


### Features

* measurement type and fragments, single/group output, grouping table ([#129](https://github.com/thin-edge/tedge-dot/issues/129)) ([7b27332](https://github.com/thin-edge/tedge-dot/commit/7b27332f6c1c7e2576718d632237ef3b885f944a))


### Bug Fixes

* **c:** write each log line in one call so parallel connectors no longer interleave ([#127](https://github.com/thin-edge/tedge-dot/issues/127)) ([6e3fe61](https://github.com/thin-edge/tedge-dot/commit/6e3fe6139137250b2752117406c0f2eec8eb692e))
* **docs:** keep site links when syncing repository pages ([#125](https://github.com/thin-edge/tedge-dot/issues/125)) ([7454ece](https://github.com/thin-edge/tedge-dot/commit/7454ece6287adfd2e4e2c3910659e51d89b56a31)), closes [#122](https://github.com/thin-edge/tedge-dot/issues/122)

## [0.0.20](https://github.com/thin-edge/tedge-dot/compare/0.0.19...0.0.20) (2026-11-11)


### Bug Fixes

* ignore .zig-cache again ([#119](https://github.com/thin-edge/tedge-dot/issues/119)) ([ee79901](https://github.com/thin-edge/tedge-dot/commit/ee799014b99fc1464b1626694afc41fe13ffce1f))

## [0.0.19](https://github.com/thin-edge/tedge-dot/compare/0.0.18...0.0.19) (2026-11-11)


### Features

* **opcua:** structured values in the C build (opcua-structures-c) ([#112](https://github.com/thin-edge/tedge-dot/issues/112)) ([ed813af](https://github.com/thin-edge/tedge-dot/commit/ed813afbe8e798b606b6afaf81fb46ece51b9a7b))

## [0.0.18](https://github.com/thin-edge/tedge-dot/compare/0.0.17...0.0.18) (2026-11-09)


### Features

* AVEVA PI Web API connector (aveva-pi) ([#107](https://github.com/thin-edge/tedge-dot/issues/107)) ([462c9cd](https://github.com/thin-edge/tedge-dot/commit/462c9cd6bb898f2b94fdd6812246c913fe2f79c3))
* batched measurement output from the connector, and a performance harness ([#103](https://github.com/thin-edge/tedge-dot/issues/103)) ([f1f0e45](https://github.com/thin-edge/tedge-dot/commit/f1f0e45940bb8710cedbb59e665a7984a4b9729e))
* **docs:** config workbench, and the site keeps up with the product ([#108](https://github.com/thin-edge/tedge-dot/issues/108)) ([5f61fb3](https://github.com/thin-edge/tedge-dot/commit/5f61fb393c628dcddeb192800bdac6f3557b9a0e))
* **docs:** documentation site (Astro + Starlight) on GitHub Pages ([#77](https://github.com/thin-edge/tedge-dot/issues/77)) ([1452296](https://github.com/thin-edge/tedge-dot/commit/145229611a970320db8005b52becd1b3ef1fe8dd))
* frame layers and per-period aggregates in measurement output ([#105](https://github.com/thin-edge/tedge-dot/issues/105)) ([0c4d61f](https://github.com/thin-edge/tedge-dot/commit/0c4d61f34eee522dd666d5087ebef9bb1510faf2))
* read devices concurrently within a per-endpoint budget ([#106](https://github.com/thin-edge/tedge-dot/issues/106)) ([dddc707](https://github.com/thin-edge/tedge-dot/commit/dddc707d07d52d033230b6edf339b27febdab358))


### Bug Fixes

* **c:** release resources on configuration and CLI errors ([#111](https://github.com/thin-edge/tedge-dot/issues/111)) ([88cd602](https://github.com/thin-edge/tedge-dot/commit/88cd60240ae287b3c8190d8978d31d88ceb46514))
* **deps:** bump rustls, webpki and site deps for security advisories ([#110](https://github.com/thin-edge/tedge-dot/issues/110)) ([671987e](https://github.com/thin-edge/tedge-dot/commit/671987efdbbe52822a3343bf0ef11d2d428de6c9))
* **opcua:** a link lost mid-pass takes the link down at once (Rust) ([24f9c2a](https://github.com/thin-edge/tedge-dot/commit/24f9c2added4dc7e74c0dd6dd4c421bb89a59eac)), closes [#97](https://github.com/thin-edge/tedge-dot/issues/97)
* **opcua:** check the retry interval before scanning every point (C) ([8a471e9](https://github.com/thin-edge/tedge-dot/commit/8a471e9112728faf6ad9ef2f98fb30c25e0b8e60))
* **opcua:** check the retry interval before scanning every point (C) ([fa0e018](https://github.com/thin-edge/tedge-dot/commit/fa0e018f0b28dd1fc8e0acfb08ee22de7d3a3967))
* **sdk:** resolve a point library in linear time (C and Rust) ([#87](https://github.com/thin-edge/tedge-dot/issues/87)) ([4843b25](https://github.com/thin-edge/tedge-dot/commit/4843b2595a0ccafc4d33c919a9e90461886cb100))
* **sdk:** stamp the stall heartbeat after every read (C) ([93dd44f](https://github.com/thin-edge/tedge-dot/commit/93dd44f728ea303ab8e949d29b343cdf263c0463)), closes [#97](https://github.com/thin-edge/tedge-dot/issues/97)


### Performance

* **opcua:** poll in blocks of at most MaxNodesPerRead (C and Rust) ([9c1254d](https://github.com/thin-edge/tedge-dot/commit/9c1254d267869d02c21e74bf8a74ddaa11d239ef))
* **opcua:** poll in blocks of at most MaxNodesPerRead (C) ([a0add82](https://github.com/thin-edge/tedge-dot/commit/a0add82256590bc02eed7989235dd1471c3aa568)), closes [#97](https://github.com/thin-edge/tedge-dot/issues/97)
* **opcua:** poll in blocks of at most MaxNodesPerRead (Rust) ([8858e5f](https://github.com/thin-edge/tedge-dot/commit/8858e5f2543710cb54456b7e35d4b3b56b0a776a)), closes [#97](https://github.com/thin-edge/tedge-dot/issues/97)

## [0.0.17](https://github.com/thin-edge/tedge-dot/compare/0.0.16...0.0.17) (2026-10-13)


### Bug Fixes

* **sdk:** log link changes, failed writes and unreadable points ([#74](https://github.com/thin-edge/tedge-dot/issues/74)) ([2d6efe4](https://github.com/thin-edge/tedge-dot/commit/2d6efe423b5a320b2fb79345caca20cbf30451b3))

## [0.0.16](https://github.com/thin-edge/tedge-dot/compare/0.0.15...0.0.16) (2026-10-12)


### Bug Fixes

* ignore local .zig-cache ([#72](https://github.com/thin-edge/tedge-dot/issues/72)) ([6b265be](https://github.com/thin-edge/tedge-dot/commit/6b265beb03fffb126e5d3f21124994e32a18eed5))

## [0.0.15](https://github.com/thin-edge/tedge-dot/compare/0.0.14...0.0.15) (2026-10-12)


### Features

* **opcua:** call OPC UA methods (opcua-method-calls) ([#71](https://github.com/thin-edge/tedge-dot/issues/71)) ([39c205f](https://github.com/thin-edge/tedge-dot/commit/39c205ff6c8fbc80e9a48c684d4e7d70f34a77a1))
* **opcua:** namespace tables for numeric node ids (opcua-namespace-table) ([#69](https://github.com/thin-edge/tedge-dot/issues/69)) ([fed70e7](https://github.com/thin-edge/tedge-dot/commit/fed70e71f5f1c4ca3b8409e8bbcfff98aae77f8d))

## [0.0.14](https://github.com/thin-edge/tedge-dot/compare/0.0.13...0.0.14) (2026-10-09)


### Features

* performance fixes from the OPC UA load test, in both builds (load-test-performance) ([#66](https://github.com/thin-edge/tedge-dot/issues/66)) ([ad45fe8](https://github.com/thin-edge/tedge-dot/commit/ad45fe8d5f546ea35cb4b7e2e51927d7e621b1e8))

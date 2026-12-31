# Changelog

## [3.2.0](https://github.com/osztenkurden/cs2parser/compare/v3.1.3...v3.2.0) (2026-12-31)


### Features

* add a properties option that stores only the listed entity fields ([f5ebb6e](https://github.com/osztenkurden/cs2parser/commit/f5ebb6e9ec48fb6cbfecf48ec323ae8dfc2eedef))

## [3.1.3](https://github.com/osztenkurden/cs2parser/compare/v3.1.2...v3.1.3) (2026-12-31)


### Performance Improvements

* parse demos about twice as fast ([6986622](https://github.com/osztenkurden/cs2parser/commit/6986622d5157d11e704b8cd6054cb8fbb9fbfdb4))

## [3.1.2](https://github.com/osztenkurden/cs2parser/compare/v3.1.1...v3.1.2) (2026-12-31)


### Bug Fixes

* deliver broadcast tick events before the next packet ([6825817](https://github.com/osztenkurden/cs2parser/commit/6825817212d1d4c8cf5bcea793acec3446614139))

## [3.1.1](https://github.com/osztenkurden/cs2parser/compare/v3.1.0...v3.1.1) (2026-12-08)


### Bug Fixes

* apply delta to the previous command's element at the same index ([dabab7b](https://github.com/osztenkurden/cs2parser/commit/dabab7b260b1af4bd95dd4e68d9e1fce23972858))

## [3.1.0](https://github.com/osztenkurden/cs2parser/compare/v3.0.1...v3.1.0) (2026-12-04)


### Features

* expose additional utilities ([7e61ce4](https://github.com/osztenkurden/cs2parser/commit/7e61ce44da127ecbe620f9c6ac8a8a3be73ef30f))

## [3.0.1](https://github.com/osztenkurden/cs2parser/compare/v3.0.0...v3.0.1) (2026-12-04)


### Bug Fixes

* entity mask ([1589d72](https://github.com/osztenkurden/cs2parser/commit/1589d720a25771c4de20edf7293a10065431bf23))

## [3.0.0](https://github.com/osztenkurden/cs2parser/compare/v2.8.0...v3.0.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* reader options in the constructor and mode-typed DemoReader

### Features

* opt-in Web Worker entity pipeline ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* reader options in the constructor and mode-typed DemoReader ([38ee72a](https://github.com/osztenkurden/cs2parser/commit/38ee72aac5b5c53b54201f92a0bfa91711b81c77))


### Bug Fixes

* compute quantized-float encode flags with float32 rounding like the engine ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* decode container elements as their element type with the field's encoder ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* decode fixed16 and fixed32 encoded fields as raw bits ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* decode n-component vectors, n-bit QAngles and normals (1/2047 scale) ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* decode polymorphic pointer fields with each entity's active variant ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* decode simulation and animation times as 64 Hz ticks ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* FullPacket copies of user commands no longer re-fire usercommand ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* FullPacket snapshots refresh live entities without a second entitycreated ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* Player.isAlive follows the pawn life state instead of the lagging controller flag ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* PlayerPawn.controller follows m_hController while a human controls a bot ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* resolve event players from 14-bit pawn handles and the *_pawn keys ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* use the bundled game event list when events arrive before it ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))


### Performance Improvements

* faster direct-write entity updates (about 10% on a full match) ([8d891e2](https://github.com/osztenkurden/cs2parser/commit/8d891e2dd85d45ba1ca239b5ec888f28a87c360a))
* improved performance of reading inventory ([4c14647](https://github.com/osztenkurden/cs2parser/commit/4c14647bb34c5e41e761468aa77a3fc08275a5a9))

## [2.8.0](https://github.com/osztenkurden/cs2parser/compare/v2.7.2...v2.8.0) (2026-11-12)


### Features

* update parser to work witch build 10955 / patch 14197 ([c70b100](https://github.com/osztenkurden/cs2parser/commit/c70b10006fbf65a61c61e0baf10b9b01d70e4579))


### Bug Fixes

* parity tests ([efe65a8](https://github.com/osztenkurden/cs2parser/commit/efe65a8584beeb6cbdf2ec0bb03721c17996bf37))

## [2.7.2](https://github.com/osztenkurden/cs2parser/compare/v2.7.1...v2.7.2) (2026-09-24)


### Bug Fixes

* stale inventory snapshot ([4cfa1da](https://github.com/osztenkurden/cs2parser/commit/4cfa1da30add895303ff46923a91a6696b00d48f))

## [2.7.1](https://github.com/osztenkurden/cs2parser/compare/v2.7.0...v2.7.1) (2026-09-23)


### Bug Fixes

* decode 32 bit qangle_precise fields ([1cfd219](https://github.com/osztenkurden/cs2parser/commit/1cfd219a0fe35d35558645f37ae54704cf5d6ba0))
* decoding 32 bit qangle fields to float32 ([edb8226](https://github.com/osztenkurden/cs2parser/commit/edb8226075644d73564db5c218a77fe44d30da8c))
* normalize line endings ([c450f9d](https://github.com/osztenkurden/cs2parser/commit/c450f9d9a88b79b977c31b1f1b2f361cc36e1ef5))

## [2.7.0](https://github.com/osztenkurden/cs2parser/compare/v2.6.0...v2.7.0) (2026-09-22)


### Features

* optional decoding of everything ([#65](https://github.com/osztenkurden/cs2parser/issues/65)) ([40e9e71](https://github.com/osztenkurden/cs2parser/commit/40e9e71b35625391c3cac5953ce5270387210c3d))

## [2.6.0](https://github.com/osztenkurden/cs2parser/compare/v2.5.3...v2.6.0) (2026-09-21)


### Features

* improve event & equipment handling ([#63](https://github.com/osztenkurden/cs2parser/issues/63)) ([5a67d92](https://github.com/osztenkurden/cs2parser/commit/5a67d92f94d9bbde36ae9484b3a26455219471ac))

## [2.5.3](https://github.com/osztenkurden/cs2parser/compare/v2.5.2...v2.5.3) (2026-09-18)


### Bug Fixes

* docs ([dfcb606](https://github.com/osztenkurden/cs2parser/commit/dfcb606b5a7dffc68e65bfe701c2c7211d555c58))
* update docs ([480e380](https://github.com/osztenkurden/cs2parser/commit/480e38017c67768b700d49f4e81d60c68a5400a3))
* update license ([0001250](https://github.com/osztenkurden/cs2parser/commit/000125018a7d8f0b7eca07515d57ff3466ce2b2d))

## [2.5.2](https://github.com/osztenkurden/cs2parser/compare/v2.5.1...v2.5.2) (2026-09-17)


### Bug Fixes

* desc ([2bc3d06](https://github.com/osztenkurden/cs2parser/commit/2bc3d0633cbcdf3b98652bc714d6216cf2394400))

## [2.5.1](https://github.com/osztenkurden/cs2parser/compare/v2.5.0...v2.5.1) (2026-09-17)


### Bug Fixes

* apply serializer vector length updates ([#59](https://github.com/osztenkurden/cs2parser/issues/59)) ([03a74ac](https://github.com/osztenkurden/cs2parser/commit/03a74acacdb08cc615e24f4321ddb30b9c5e8100))

## [2.5.0](https://github.com/osztenkurden/cs2parser/compare/v2.4.1...v2.5.0) (2026-09-14)


### Features

* move to self-hosted event emitter ([4e7b762](https://github.com/osztenkurden/cs2parser/commit/4e7b7620da8a9efcbc6849de78d147d03ead5532))


### Bug Fixes

* make off throw on non-functions ([69a0566](https://github.com/osztenkurden/cs2parser/commit/69a0566bb923b3ee51ec96a83c140b7eb543ad8c))

## [2.4.1](https://github.com/osztenkurden/cs2parser/compare/v2.4.0...v2.4.1) (2026-09-13)


### Performance Improvements

* accelerate delta and entity decoding ([#56](https://github.com/osztenkurden/cs2parser/issues/56)) ([7053da2](https://github.com/osztenkurden/cs2parser/commit/7053da2943d90fbf489000be26889eee6b3f6f6d))

## [2.4.0](https://github.com/osztenkurden/cs2parser/compare/v2.3.0...v2.4.0) (2026-09-13)


### Features

* add transferable seek indexes and full packet events ([e7d050f](https://github.com/osztenkurden/cs2parser/commit/e7d050f2b6404c770b90935f7af73cb84738cfbf))
* improve demo parsing throughput ([#54](https://github.com/osztenkurden/cs2parser/issues/54)) ([5e034d9](https://github.com/osztenkurden/cs2parser/commit/5e034d941166eb1e7352f020944c153b76055b1b))


### Performance Improvements

* improve demo parsing throughput ([59a75fa](https://github.com/osztenkurden/cs2parser/commit/59a75faed2f0c687f182460086076e267784de31))

## [2.3.0](https://github.com/osztenkurden/cs2parser/compare/v2.2.0...v2.3.0) (2026-09-13)


### Features

* added seeking ([4498743](https://github.com/osztenkurden/cs2parser/commit/4498743601cde736aa57d5a17fadd71d45379dd3))


### Bug Fixes

* test fixtures ([5668993](https://github.com/osztenkurden/cs2parser/commit/566899368118312ed1ba8c5e0e4bd7d2fa36cb1d))


### Performance Improvements

* improved seeking performance ([a4539bb](https://github.com/osztenkurden/cs2parser/commit/a4539bbe39027b1d72587dc86aec8b121b3da626))

## [2.2.0](https://github.com/osztenkurden/cs2parser/compare/v2.1.0...v2.2.0) (2026-09-12)


### Features

* improved smoke voxels support ([c7a943c](https://github.com/osztenkurden/cs2parser/commit/c7a943c9f109bde6d8afdef4ccd0393fb22006be))


### Bug Fixes

* small perf improvement & deps update ([32ef3e6](https://github.com/osztenkurden/cs2parser/commit/32ef3e6a06093232392f548a2b0ebd3910487baa))

## [2.1.0](https://github.com/osztenkurden/cs2parser/compare/v2.0.0...v2.1.0) (2026-09-10)


### Features

* improve error contracts ([#49](https://github.com/osztenkurden/cs2parser/issues/49)) ([488cff6](https://github.com/osztenkurden/cs2parser/commit/488cff612eadb32f35ae0114b123666420732010))

## [2.0.0](https://github.com/osztenkurden/cs2parser/compare/v1.12.0...v2.0.0) (2026-09-10)


### ⚠ BREAKING CHANGES

* Metadata helpers now return promises; progress events report parsed byte counts.
* improve performance, fix http reading bit gaps, make events subscribable by listeners only ([#42](https://github.com/osztenkurden/cs2parser/issues/42))

### Features

* add browser support and optimize parser performance ([#43](https://github.com/osztenkurden/cs2parser/issues/43)) ([2162326](https://github.com/osztenkurden/cs2parser/commit/216232695ae53456c9f3a50a3449e7bc03a39e21))
* add resolved value for parsing ([#40](https://github.com/osztenkurden/cs2parser/issues/40)) ([db7a5d8](https://github.com/osztenkurden/cs2parser/commit/db7a5d8aab95a6a6fec6179d89f9d28da0df297c))
* added support for decrypting chat messages ([45ad78e](https://github.com/osztenkurden/cs2parser/commit/45ad78ea0bee9b2923f3823d21d682ff6f404a14))
* improve performance, fix http reading bit gaps, make events subscribable by listeners only ([#42](https://github.com/osztenkurden/cs2parser/issues/42)) ([62f989b](https://github.com/osztenkurden/cs2parser/commit/62f989bbb3e3e95c692b5580bcba3d7ca8938277))
* updaed entities, snapshot and registry ([5fc2412](https://github.com/osztenkurden/cs2parser/commit/5fc2412d66897a2a6a48f9201ea729659351c41c))
* update default descriptors ([4b76dcf](https://github.com/osztenkurden/cs2parser/commit/4b76dcf6d50730f9be965c733f49397e66cd5f11))
* update default event descriptor ([83ba7f8](https://github.com/osztenkurden/cs2parser/commit/83ba7f8ded9b3597ba21301245346284a92ca450))
* update events ([c14f214](https://github.com/osztenkurden/cs2parser/commit/c14f2149235c79a5910736472faa43ca9562144a))
* update snappy ([57957e0](https://github.com/osztenkurden/cs2parser/commit/57957e08d999947d3adb683d351bfdeb3fe80a1a))
* updated ents and scripts ([4f6ff0d](https://github.com/osztenkurden/cs2parser/commit/4f6ff0daf20cfd43c97bb66c2ad5998781ee05fa))
* updated protos ([b5ffb78](https://github.com/osztenkurden/cs2parser/commit/b5ffb7870f7ba6c5fcd701e8a112703385d6ebbb))
* use server WASM Snappy and add sync metadata APIs ([#44](https://github.com/osztenkurden/cs2parser/issues/44)) ([0ba8296](https://github.com/osztenkurden/cs2parser/commit/0ba8296dc131973482c8833dd04068679e7d6c7e))


### Bug Fixes

* add info about regenerated demo ([d3c2580](https://github.com/osztenkurden/cs2parser/commit/d3c25802b3d96f1ab698421c6e3a6c210f44a95e))
* registry dropps ([d3fbf98](https://github.com/osztenkurden/cs2parser/commit/d3fbf98ae3d6473d224ec39f97e6121f59576d47))

## [1.12.0](https://github.com/osztenkurden/cs2parser/compare/v1.11.1...v1.12.0) (2026-08-25)


### Features

* make Readables with full buffer also be non blocking ([c820915](https://github.com/osztenkurden/cs2parser/commit/c82091501bd84d635dc6249b47e67dfa2c025adc))

## [1.11.1](https://github.com/osztenkurden/cs2parser/compare/v1.11.0...v1.11.1) (2026-07-01)


### Bug Fixes

* deep constructor fields missing proper values resolution ([664fa35](https://github.com/osztenkurden/cs2parser/commit/664fa35db7d14d6b7977acdc7afc74bfdb0e1557))

## [1.11.0](https://github.com/osztenkurden/cs2parser/compare/v1.10.1...v1.11.0) (2026-06-30)


### Features

* enabled set convars ([ae3fd30](https://github.com/osztenkurden/cs2parser/commit/ae3fd3094a0ca661cad8e16842cca6dc803435bd))


### Bug Fixes

* entity field names ([b58e45c](https://github.com/osztenkurden/cs2parser/commit/b58e45c1dbc90a50b26c489ef1f30bde9c169755))
* last round stats ([a767ce3](https://github.com/osztenkurden/cs2parser/commit/a767ce38714d34a9d5e5b577bfaaf23f1a8ba5f4))

## [1.10.1](https://github.com/osztenkurden/cs2parser/compare/v1.10.0...v1.10.1) (2026-06-29)


### Bug Fixes

* server info failing on newer demos ([84d24b0](https://github.com/osztenkurden/cs2parser/commit/84d24b03e4c67c37782eb95a0e66ce2a8e207de1))

## [1.10.0](https://github.com/osztenkurden/cs2parser/compare/v1.9.1...v1.10.0) (2026-05-27)


### Features

* added smoke voxel decoding ([f3e672a](https://github.com/osztenkurden/cs2parser/commit/f3e672a923157df0b849bc307d7a0e6fb9d1ed8d))
* improved decoding vector types of data ([e8ac92c](https://github.com/osztenkurden/cs2parser/commit/e8ac92ca52e5e6b08251585ceadea3625dc4516f))


### Bug Fixes

* svc packet buffers being overwritten ([accb964](https://github.com/osztenkurden/cs2parser/commit/accb964e1ef00cb051d7d5679c34fa6b3bca1ba9))

## [1.9.1](https://github.com/osztenkurden/cs2parser/compare/v1.9.0...v1.9.1) (2026-05-19)


### Bug Fixes

* parser drifting on long-poll requests wher parsing broadcasts ([576efa0](https://github.com/osztenkurden/cs2parser/commit/576efa02a30977780a1ca34f519566f476d945ac))

## [1.9.0](https://github.com/osztenkurden/cs2parser/compare/v1.8.0...v1.9.0) (2026-05-19)


### Features

* make helpers have more type-safety, expose entity class helper ([ef63e88](https://github.com/osztenkurden/cs2parser/commit/ef63e8829ef75e9014f859eca4c14c22328b6e8f))

## [1.8.0](https://github.com/osztenkurden/cs2parser/compare/v1.7.0...v1.8.0) (2026-05-05)


### Features

* added support for getting chat messages ([44b8aa6](https://github.com/osztenkurden/cs2parser/commit/44b8aa6e3210ba0218fa447744699bec3ee4b8cd))

## [1.7.0](https://github.com/osztenkurden/cs2parser/compare/v1.6.0...v1.7.0) (2026-04-30)


### Features

* improve internal error surface ([#21](https://github.com/osztenkurden/cs2parser/issues/21)) ([bf514ec](https://github.com/osztenkurden/cs2parser/commit/bf514ec755e891f811c0ffa44b2b16e809ab6808))

## [1.6.0](https://github.com/osztenkurden/cs2parser/compare/v1.5.1...v1.6.0) (2026-04-28)


### Features

* added support for http broadcast ([#19](https://github.com/osztenkurden/cs2parser/issues/19)) ([0195db7](https://github.com/osztenkurden/cs2parser/commit/0195db79e4d6badcf9250194bd4f00592776db1b))

## [1.5.1](https://github.com/osztenkurden/cs2parser/compare/v1.5.0...v1.5.1) (2026-04-22)


### Bug Fixes

* small perf improvements ([e4cbd4f](https://github.com/osztenkurden/cs2parser/commit/e4cbd4f5a07a1d5bb12ce5cf8f694bfb0ec6ed42))

## [1.5.0](https://github.com/osztenkurden/cs2parser/compare/v1.4.4...v1.5.0) (2026-04-21)


### Features

* fixed 14152 protocol compatibility ([b620a02](https://github.com/osztenkurden/cs2parser/commit/b620a02ba486968e8c52882113a3b80d363002fc))
* updated entity types ([9d06e2d](https://github.com/osztenkurden/cs2parser/commit/9d06e2d59a389f145beb997664bf478cdd0fa4d4))
* updated protos ([5d00787](https://github.com/osztenkurden/cs2parser/commit/5d007870ed00c1b58075fbc036e6b881f9dd22df))

## [1.4.4](https://github.com/osztenkurden/cs2parser/compare/v1.4.3...v1.4.4) (2026-04-19)


### Bug Fixes

* removed protobufjs ([c3a42b8](https://github.com/osztenkurden/cs2parser/commit/c3a42b8ca882ac1e1fb557c659ea5dc0556d650b))
* updated workflow playouts ([e971306](https://github.com/osztenkurden/cs2parser/commit/e971306e1588b99ff1647b86dc3b1a54ebf35e93))
* use tsgo for typechecking ([1e8a6e2](https://github.com/osztenkurden/cs2parser/commit/1e8a6e2b0b33d3a3602925f1a25d403e7aaadeba))

## [1.4.3](https://github.com/osztenkurden/cs2parser/compare/v1.4.2...v1.4.3) (2026-04-11)


### Bug Fixes

* typo in TeamNumber enums ([#14](https://github.com/osztenkurden/cs2parser/issues/14)) ([d485bf5](https://github.com/osztenkurden/cs2parser/commit/d485bf585a6697e00b6d1f781ce321426a4e1d3a))

## [1.4.2](https://github.com/osztenkurden/cs2parser/compare/v1.4.1...v1.4.2) (2026-04-10)


### Bug Fixes

* added all win round reason enums ([d0304ea](https://github.com/osztenkurden/cs2parser/commit/d0304ea161a6ba30c2bb4152ab9fbf54d1b6670f))

## [1.4.1](https://github.com/osztenkurden/cs2parser/compare/v1.4.0...v1.4.1) (2026-04-10)


### Bug Fixes

* fixed decoding non-ascii characters on entity properties ([266a416](https://github.com/osztenkurden/cs2parser/commit/266a41699ce487dc24092cefdde087f593bff608))
* removed redundant interface ([b9ada9a](https://github.com/osztenkurden/cs2parser/commit/b9ada9a620d3227d7223f7ba2108895130d6e43b))
* types ([e6fee83](https://github.com/osztenkurden/cs2parser/commit/e6fee83a2537a951f97a8d5fbc08889ce30cbf53))

## [1.4.0](https://github.com/osztenkurden/cs2parser/compare/v1.3.0...v1.4.0) (2026-04-08)


### Features

* added getAccountById ([e45e5b0](https://github.com/osztenkurden/cs2parser/commit/e45e5b0f8008474c6839109389bdc19a84659bd3))
* added rank events and caching of teams / players, to allow for object comparison, ([94f8084](https://github.com/osztenkurden/cs2parser/commit/94f80844e7aa5f845edb37b288e3871c1276a143))

## [1.3.0](https://github.com/osztenkurden/cs2parser/compare/v1.2.0...v1.3.0) (2026-04-08)


### Features

* added header property ([fbd67af](https://github.com/osztenkurden/cs2parser/commit/fbd67aff285f6709082ca2fea164e5dd1a3085a5))
* added tick interval ([c70ec88](https://github.com/osztenkurden/cs2parser/commit/c70ec88d2b0d8011195f75a49be2a4169285985d))
* allow for fetching player entity from cmsgplayerinfo ([e16cc5b](https://github.com/osztenkurden/cs2parser/commit/e16cc5b4fa25f5e6657f306e51143225084cd356))
* move examples into specific directory, improve event handling, added data optional handlers ([6a152c7](https://github.com/osztenkurden/cs2parser/commit/6a152c7a67eb6fdaefcf78371536d87f69d1db18))


### Bug Fixes

* fixed string tables not being properly updated ([2019b6e](https://github.com/osztenkurden/cs2parser/commit/2019b6e11233073b3827aa6e2431fd3c8fa655af))

## [1.2.0](https://github.com/osztenkurden/cs2parser/compare/v1.1.1...v1.2.0) (2026-04-03)


### Features

* added server info static method ([9f6f7ae](https://github.com/osztenkurden/cs2parser/commit/9f6f7aeda090b086adb3c1f45cb73836684f235c))
* added user messages, commands, pawn reference ([90222ff](https://github.com/osztenkurden/cs2parser/commit/90222ffa9a4823fb1f4660b26b2149e502d27daf))


### Bug Fixes

* formatting ([ae0d504](https://github.com/osztenkurden/cs2parser/commit/ae0d504144067d99a0b1ef5758b3e5a5ced7ee5b))
* memory & speed improvements ([bf6ac90](https://github.com/osztenkurden/cs2parser/commit/bf6ac902021ea3b9e8bcd3e3cabf07e67c82ac27))
* type issue ([dd24ec9](https://github.com/osztenkurden/cs2parser/commit/dd24ec95d6e9311e34cb21afa4681ec40cd15da9))
* unused update string table ([0f64421](https://github.com/osztenkurden/cs2parser/commit/0f64421b071e4aec1c50108b413fb9070ec4b3ee))

## [1.1.1](https://github.com/osztenkurden/cs2parser/compare/v1.1.0...v1.1.1) (2026-04-03)


### Bug Fixes

* moved to proper node version ([51a90f2](https://github.com/osztenkurden/cs2parser/commit/51a90f2cca572c859296d6f841d5882a1ba6c164))

## [1.1.0](https://github.com/osztenkurden/cs2parser/compare/v1.0.2...v1.1.0) (2026-04-03)


### Features

* improved memory usage ([a58b26d](https://github.com/osztenkurden/cs2parser/commit/a58b26d573c0070da931f4b5c829850373e6320b))
* make all parsing options non blocking ([c86af17](https://github.com/osztenkurden/cs2parser/commit/c86af170b9c2f0b75a6cd2ae06c6ad2da317059c))


### Bug Fixes

* formatting ([349a5b6](https://github.com/osztenkurden/cs2parser/commit/349a5b6f5dd059289db599b52e855219a8d13dcc))
* publishing ([81c6ef1](https://github.com/osztenkurden/cs2parser/commit/81c6ef13b019c8ce8925753f26bdaa1807a19f82))
* publishing again ([4b5a662](https://github.com/osztenkurden/cs2parser/commit/4b5a66268842b8ae9fc40c1298d1e886049ea8c6))
* updated permissions ([8436eb2](https://github.com/osztenkurden/cs2parser/commit/8436eb2be9c3d69bc89d778f414c821804f58663))

## [1.0.2](https://github.com/osztenkurden/cs2parser/compare/v1.0.1...v1.0.2) (2026-04-03)


### Bug Fixes

* publishing again ([4b5a662](https://github.com/osztenkurden/cs2parser/commit/4b5a66268842b8ae9fc40c1298d1e886049ea8c6))

## [1.0.1](https://github.com/osztenkurden/cs2parser/compare/v1.0.0...v1.0.1) (2026-04-03)


### Bug Fixes

* publishing ([81c6ef1](https://github.com/osztenkurden/cs2parser/commit/81c6ef13b019c8ce8925753f26bdaa1807a19f82))

## 1.0.0 (2026-04-03)


### Features

* improved memory usage ([a58b26d](https://github.com/osztenkurden/cs2parser/commit/a58b26d573c0070da931f4b5c829850373e6320b))
* make all parsing options non blocking ([c86af17](https://github.com/osztenkurden/cs2parser/commit/c86af170b9c2f0b75a6cd2ae06c6ad2da317059c))


### Bug Fixes

* formatting ([349a5b6](https://github.com/osztenkurden/cs2parser/commit/349a5b6f5dd059289db599b52e855219a8d13dcc))
* updated permissions ([8436eb2](https://github.com/osztenkurden/cs2parser/commit/8436eb2be9c3d69bc89d778f414c821804f58663))

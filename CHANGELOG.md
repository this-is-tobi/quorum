# Changelog

## [0.22.1](https://github.com/this-is-tobi/quorum/compare/v0.22.0...v0.22.1) (2027-01-02)


### Dependencies

* **deps:** update dependency @modelcontextprotocol/server to v2.6.0 ([969bd49](https://github.com/this-is-tobi/quorum/commit/969bd498225017d1c6be8691edb9e9b8dd367b69))

## [0.22.0](https://github.com/this-is-tobi/quorum/compare/v0.21.2...v0.22.0) (2026-12-23)


### Features

* add bench/access-control, 17 broken access controls and 9 controls ([4a94d9e](https://github.com/this-is-tobi/quorum/commit/4a94d9ebbb6786bbb955c79683a60cf5f8d29fda))
* add bench/ci-workflows, 11 ways into a CI workflow and 8 controls ([bcac844](https://github.com/this-is-tobi/quorum/commit/bcac8443750410df029367d723fe7123c472d9f7))
* add bench/llm-apps, 17 flaws around a language model and 10 controls ([f299419](https://github.com/this-is-tobi/quorum/commit/f2994195d24e2afde78c2a46818f414e245fcefc))
* add the access-control profile ([1e7e9bc](https://github.com/this-is-tobi/quorum/commit/1e7e9bc43028506b357dc36adb59a34f9550d90b))
* add the ci-workflows profile ([10603ed](https://github.com/this-is-tobi/quorum/commit/10603ed2435b330f2413238d7feaadce95dbddbb))
* add the llm-apps profile ([d7691a5](https://github.com/this-is-tobi/quorum/commit/d7691a5a9164e118a92d20a416cb4262c601c14a))
* let a profile name the files its research reads ([9d7d46f](https://github.com/this-is-tobi/quorum/commit/9d7d46fbc64d88bf6d174c0afa14d9fdfd8984f0))


### Bug Fixes

* say when GitHub may have taken a write that quorum post stopped at ([7327429](https://github.com/this-is-tobi/quorum/commit/7327429a9307a6aa5d195959cfdaf58ef7267d18))

## [0.21.2](https://github.com/this-is-tobi/quorum/compare/v0.21.1...v0.21.2) (2026-12-22)


### Bug Fixes

* ask after the command a mistyped one is near ([e5dd38f](https://github.com/this-is-tobi/quorum/commit/e5dd38f1093b4b8263d6f60008d49839a59ace11))
* claim no accepted key when quorum check sent none ([1c5b602](https://github.com/this-is-tobi/quorum/commit/1c5b602b6ad901819768df3807e0b8fce7cd2cac))
* keep a finding cited just outside the diff when its quote stands in it ([dd2f829](https://github.com/this-is-tobi/quorum/commit/dd2f829d651052a990e42347e4797e84c5de0d85))
* name the function of a finding cited at its closing brace ([8bbbe71](https://github.com/this-is-tobi/quorum/commit/8bbbe71268e968e0c6ddacf0f75dc92c648c44cf))


### Dependencies

* **deps:** update dependency @modelcontextprotocol/server to v2.5.0 ([0d191d6](https://github.com/this-is-tobi/quorum/commit/0d191d65bb843288378770fc864367dc87049610))

## [0.21.1](https://github.com/this-is-tobi/quorum/compare/v0.21.0...v0.21.1) (2026-12-21)


### Dependencies

* **deps:** update bun to v1.5.0 ([6145f62](https://github.com/this-is-tobi/quorum/commit/6145f62ba74124e539d846aac0ecbba794bff399))

## [0.21.0](https://github.com/this-is-tobi/quorum/compare/v0.20.0...v0.21.0) (2026-12-13)


### Features

* add a GitHub client that reads every page, paces writes and waits out rate limits ([714bd8f](https://github.com/this-is-tobi/quorum/commit/714bd8fe52821744ab99f553ca05e2615ed829aa))
* add quorum post, which posts a saved review on the GitHub pull request of the run's event ([d49234a](https://github.com/this-is-tobi/quorum/commit/d49234a67642cd6c5aa333893282287725ec5353))
* decide which findings quorum post comments on, and the fixed words it posts and prints ([e3cdbab](https://github.com/this-is-tobi/quorum/commit/e3cdbab011103029f6c4180ae49d2ec5e80d6eef))
* post a review on its pull request: the summary updated in place, then one review ([de242ad](https://github.com/this-is-tobi/quorum/commit/de242ad64ea1a4f8b16252e2f4c950e9ed00ff0f))


### Bug Fixes

* post at most 25 comments in a review, and 20 by default, the sizes GitHub takes ([98b946d](https://github.com/this-is-tobi/quorum/commit/98b946d598f4386a90d04500ea8b6f7862eb6dfe))
* refuse an empty --config on quorum check with the usage, as a review does ([8bb5d07](https://github.com/this-is-tobi/quorum/commit/8bb5d07254d8ade09aee21b7a99ef392d56be43b))


### Code Refactoring

* export the payload's builder and markers, and send a PATCH through the one request path ([28a6765](https://github.com/this-is-tobi/quorum/commit/28a6765d8241c9215c9580f843c1727ae44efc96))

## [0.20.0](https://github.com/this-is-tobi/quorum/compare/v0.19.0...v0.20.0) (2026-12-12)


### Features

* emit quorum check's progress as events of the progress schema ([e0f5e43](https://github.com/this-is-tobi/quorum/commit/e0f5e436a19f15b04579b9d874386bffd01fa1b6))
* show quorum check live: each provider's lines as it ends, and a panel of what each waits on ([30e43a3](https://github.com/this-is-tobi/quorum/commit/30e43a38e0bbc068fbab2e398f7e4f289848d666))


### Bug Fixes

* ask a server's token count again after a network failure or a 5xx, as a request is ([058ccb5](https://github.com/this-is-tobi/quorum/commit/058ccb5e3913e088f5806c34cb4d8e545160ca00))
* bound meta.budgets at 256 entries, refuse more profiles or lenses at load, and name the file ([cc9ac02](https://github.com/this-is-tobi/quorum/commit/cc9ac0247f9c7f16af27e26be38d496d455894b5))
* end a once-more refused by the down rule as provider-down, and count no hidden quote character ([2a19bd3](https://github.com/this-is-tobi/quorum/commit/2a19bd37a1c30e5172a6061940c2ef13d410ab4d))
* make quorum check's lines say what it found, the mode and request that failed included ([541ea14](https://github.com/this-is-tobi/quorum/commit/541ea141d49e86ae89554b783bd325f593a78c6d))
* name only the providers whose room a loaded window leaves short, and what window is enough ([befe69b](https://github.com/this-is-tobi/quorum/commit/befe69b6838aae5a53edfa3d90fee1e762fca537))
* name the configuration in bench comparisons, and write latency and failures as a review does ([75cdab0](https://github.com/this-is-tobi/quorum/commit/75cdab026000c9782e4098241ae8550fdb625698))
* read LM Studio's malformed model entry as unreadable, and mark Ollama's trained context ([15adf0c](https://github.com/this-is-tobi/quorum/commit/15adf0c46c9ffdd8bd304e3e8a07945aff4e7dd8))
* refuse an over-long profile id once, and say which file it came from ([5fe77ba](https://github.com/this-is-tobi/quorum/commit/5fe77ba2051cf7cb451f19e43064cbf278cd066c))
* write the deadline and the timeouts as durations, and the calls row in quorum's words ([95188fe](https://github.com/this-is-tobi/quorum/commit/95188fe3d8a2f02e6f6f4cb9bdcff4d6990c844a))


### Code Refactoring

* move the live view's terminal mechanics into a block a second view can draw ([d4ee481](https://github.com/this-is-tobi/quorum/commit/d4ee48153bdf475efbac6a82476cb04de7c4df8a))


### Dependencies

* **deps:** update gcr.io/distroless/cc-debian13:nonroot docker digest to 1472269 ([8da6c05](https://github.com/this-is-tobi/quorum/commit/8da6c0578f30a419cedaae597901d6234bda37b0))

## [0.19.0](https://github.com/this-is-tobi/quorum/compare/v0.18.0...v0.19.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* a provider of protocol openai-compatible with no preset whose server answers as Ollama is refused with exit 2. Use preset: ollama, with the server's base URL and no /v1, or set loadedWindow: off on that provider once OLLAMA_CONTEXT_LENGTH is at least contextTokens.
* a review reads the window a llama.cpp, vLLM, LM Studio or Ollama server loaded, so a server that loaded less than contextTokens can now refuse a profile with exit 2 before any call where an earlier release sent requests past it. Load the model with a larger window, or set loadedWindow: off to count contextTokens alone.

### Features

* add loadedWindow, and have each local preset's provider state its window read ([5f161e0](https://github.com/this-is-tobi/quorum/commit/5f161e0661a4bdd157ecec953f6993ddd231e59d))
* add quorum check, which tests each provider and prints the settings that fix it ([0b0b94b](https://github.com/this-is-tobi/quorum/commit/0b0b94b7850e2e57c2498892efde3793233592bb))
* add the core of quorum check: a few fixed requests per provider, and what they show ([d6e8d2b](https://github.com/this-is-tobi/quorum/commit/d6e8d2b33e2de188c2107ad3d844f8abf24b95ac))
* add tokenCount to choose between the byte bound and the server's own count ([03c2592](https://github.com/this-is-tobi/quorum/commit/03c25924f9da2a2b11c220142630c7f62fe04cc1))
* ask a llama.cpp, vLLM, Anthropic or Gemini server to count a request the bytes refuse ([f9a6a4b](https://github.com/this-is-tobi/quorum/commit/f9a6a4b896206ad7c8d5ad728644bbdb4b32270f))
* count the lesser of contextTokens and the window the server loaded in each review ([e8147d7](https://github.com/this-is-tobi/quorum/commit/e8147d763dae6e7bab844d7dcf0ea578566af284))
* read the window and slots a local server reports through its own API ([356d2a6](https://github.com/this-is-tobi/quorum/commit/356d2a66b39a0d54ef17b8e64b0afc8670e9021f))
* send a hunk the byte room cannot hold alone to a counting provider, and show the move ([869afbc](https://github.com/this-is-tobi/quorum/commit/869afbc96444d853500631bddbb5cc33530c48c1))
* take a server's slots from its read, and say what its provider's lane holds ([52b2116](https://github.com/this-is-tobi/quorum/commit/52b2116d4f77d9acd6c75c19bb009cf068dc1912))


### Bug Fixes

* refuse an OpenAI-compatible provider whose server answers as Ollama, before any call ([13be74b](https://github.com/this-is-tobi/quorum/commit/13be74bddf045ab767d39d8f06623b1aaa733c35))


### Dependencies

* **deps:** update gcr.io/distroless/cc-debian13:nonroot docker digest to 46bae19 ([f096e16](https://github.com/this-is-tobi/quorum/commit/f096e16b6ef3b5b2042c7f575dc71f505f52b36b))

## [0.18.0](https://github.com/this-is-tobi/quorum/compare/v0.17.0...v0.18.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* every verdict holds function, the name of the function around its cited row when the rules find one, in the full result and the public view, which a reader that refuses an unknown key in a verdict meets. No request, store key, fingerprint or report changes.
* a panel report.json holds relatedRules, each configuration's relatedCode, each case's on scores and each paired line's subset, which a strict reader of it meets.
* a panel run judges a third arm, on, which results.jsonl and report.json hold, with its rows; a strict reader of a panel run's files meets the new value.
* with relatedCode on, the settings record holds relatedCode at the top and on each lens that asks, which a strict reader of meta.settings meets; with it off the record is as before.
* with related code on (a reader given), a verdict holds relatedCode, a lens vote relatedCode and quotesRelatedCode, a public vote relatedCode and the meta relatedCode, run:start relatedCode, and a related-code event is sent, which a strict reader of a result or of --progress json meets; QuorumEvent gains the related-code member. With it off, every request, result and event is as before.

### Features

* add --related-code to the review command, and refuse related code under quorum mcp ([f4ec439](https://github.com/this-is-tobi/quorum/commit/f4ec4399fdbd776379ea967dede7dfb4e2c68093))
* add a grep of whole-word names at a commit to the hardened git runner ([2adc44e](https://github.com/this-is-tobi/quorum/commit/2adc44eaeef9912287ad940cbbe0b8965d0e36ff))
* add a language table for nine languages and the gates of the files related code may read ([60f1eb3](https://github.com/this-is-tobi/quorum/commit/60f1eb34bef88f2006c285bafc84d9918eb2ed38))
* count related code in each vote of a lens that asks in Quorum.estimate ([d3240fc](https://github.com/this-is-tobi/quorum/commit/d3240fc0f438adb124cf934ad15f319bb6f19e99))
* cut each picked definition and caller into a capped excerpt, comment rows left out ([3fca2c6](https://github.com/this-is-tobi/quorum/commit/3fca2c69dac9bda322f81e10440f85c43fa0e3b5))
* give the votes of the lenses that ask the related code of their finding's cited row ([85e4f45](https://github.com/this-is-tobi/quorum/commit/85e4f45c7c658c91777215e804f4092ec58fe0e5))
* judge each panel case in a third arm, on, with related code read from its clone ([1b95aa6](https://github.com/this-is-tobi/quorum/commit/1b95aa693e15d169c1b612e98105d1744d490527))
* name the function around each finding's cited row in the result ([5f9cabc](https://github.com/this-is-tobi/quorum/commit/5f9cabcff3fcf27f69cb9c57a428fa90e0a09239))
* pick the definitions and callers a finding's cited row names, by rules and no model ([61c13e0](https://github.com/this-is-tobi/quorum/commit/61c13e066f11a286222b1fc57223053417ea017a))
* publish JSON Schemas of the progress lines and of a panel suite, and type the events in zod ([19e675d](https://github.com/this-is-tobi/quorum/commit/19e675dce833e92c88b84687b649fa2388b8258c))
* publish JSON Schemas of the result and the public view, and attach the contracts to releases ([6cff7a3](https://github.com/this-is-tobi/quorum/commit/6cff7a34937a0ca2d5f86d55c81d19c87e9197fc))
* publish the inert-text vectors that pin how quorum shows hidden characters ([37ed4b6](https://github.com/this-is-tobi/quorum/commit/37ed4b68dce875def8833a2e1e6af4cab905173b))
* read related code at a commit quorum resolves, through the git runner and the tree reader ([b9be7ce](https://github.com/this-is-tobi/quorum/commit/b9be7ce3f4f1891fb7630a09d9d37ecb5f47beed))
* report on against off, retrieval recall and the discards that quote related code ([6347771](https://github.com/this-is-tobi/quorum/commit/6347771dc77a8efdb787e57b38ebec2620d8c213))
* say in every report and on the terminal what related code each finding was given ([659c1b3](https://github.com/this-is-tobi/quorum/commit/659c1b33a4bc19abc528fd8ae4fde260a8969b89))
* turn related code on with relatedCode, and flag the four built-in lenses that ask for it ([9c970d8](https://github.com/this-is-tobi/quorum/commit/9c970d8d716d1b88d7525797d710d756e0117b49))


### Code Refactoring

* share the scaffolding of the bench's patch and panel runs ([cc9cac7](https://github.com/this-is-tobi/quorum/commit/cc9cac73b367d67cdceb25f95cfe937cb0418409))

## [0.17.0](https://github.com/this-is-tobi/quorum/compare/v0.16.0...v0.17.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* CoverageReason gains not-researched, which only a result of Quorum.judge holds, so a program that handles every reason handles one more, and the Quorum interface gains judge, which a program that implements it must add.

### Features

* add bench/findings, bench/bugs' 30 true findings and 23 false ones from quorum's own reviews ([c0949f3](https://github.com/this-is-tobi/quorum/commit/c0949f3fb6609f58d785f6e387d948c4fda32e98))
* add Newcombe's paired interval and the sign test's mid-p to the bench's statistics ([ce1b6bc](https://github.com/this-is-tobi/quorum/commit/ce1b6bc399281fd6793edfdabbce07c6b7bfad18))
* judge given findings with a profile's panel alone, through Quorum.judge ([6a4b2f0](https://github.com/this-is-tobi/quorum/commit/6a4b2f0392935ad2eba057804300c461e7433ab4))
* key a panel suite's records by arm, and fingerprint its configurations by their panels ([a4561f8](https://github.com/this-is-tobi/quorum/commit/a4561f8a5bad039aea95f1784383a25868ed19c0))
* read a panel case's change from a local clone, through the hardened git runner, never fetching ([24e0792](https://github.com/this-is-tobi/quorum/commit/24e0792decc8674dcb1a0ea7a574a3fa4ec94675))
* read panel suites, whose cases are findings with known answers in a repository's history ([de2ff83](https://github.com/this-is-tobi/quorum/commit/de2ff83440de84f1cf9c58e90d6defb7d2840b43))
* report a panel suite per arm, with paired lines, Newcombe's interval and the error correlation ([1309d15](https://github.com/this-is-tobi/quorum/commit/1309d15c708c3f644952310fcbe627fa30e06d90))
* run a panel suite's judgments through the bench's runner, arm by arm ([cc1ce29](https://github.com/this-is-tobi/quorum/commit/cc1ce29985453c2e3aff93768d41adc8378ea70a))
* run panel suites with quorum bench --clones, listing in a dry run what to fetch ([0f926e3](https://github.com/this-is-tobi/quorum/commit/0f926e34a1c8c2529557103b443f2f6bcd5c279a))
* say in every report of a judge's result that the panel judged given findings, with no research ([1a77349](https://github.com/this-is-tobi/quorum/commit/1a773493764d2f5e77ab516dafe3d6cfa70dd6f6))

## [0.16.0](https://github.com/this-is-tobi/quorum/compare/v0.15.0...v0.16.0) (2026-11-28)


### ⚠ BREAKING CHANGES

* suppression-added and scanner-config-edited are new flag codes, which a strict reader of the result must accept.
* best-practices now reads test coverage, so in every review its settings record and its absent lens's entry hold testCoverage true, and its meta.profiles entry holds testCoverage none or read: a strict reader of the result must accept them.
* a finding may hold testCoverage, a profile's meta may hold testCoverage, and meta.context.reports may hold a coverage report's record: a strict reader must accept them.
* meta.settings holds a new required maxScannerIssues, so a settings record a program builds by hand without it is refused by review.
* the payload's version is 2, each comment of the payload holds a new field, subject, and each finding of the MCP result a new field, foundBy: a strict reader must accept them.
* meta.context holds a new required reports list, the gap reasons report-unreadable, report-partial and issues-capped are new, a public view's discarded may now list verdicts, and an estimate's profiles hold candidates: a strict reader of 0.15.0's results must accept them.
* every finding of the JSON result holds a new required field, foundBy, so a strict reader of 0.15.0's results must accept it.

### Features

* flag a change that adds a scanner's suppression marker or edits its ignore or config file ([3469d73](https://github.com/this-is-tobi/quorum/commit/3469d73d5d73826362bb8008928475bdcfe60e04))
* judge a scanner's issues on the change with the same blind panel as the finder's findings ([f43b183](https://github.com/this-is-tobi/quorum/commit/f43b1835da4f065b9951171c751dc80e1b459515))
* read lcov tracefiles with --lcov for best-practices, whose absent lens weighs them ([774139a](https://github.com/this-is-tobi/quorum/commit/774139a42c0c1cdfe0fd055ae70cd40338b07989))
* read lcov tracefiles, and work out the test coverage of each changed line ([25559ab](https://github.com/this-is-tobi/quorum/commit/25559ab1b71e33552799eaba0571bb1bfe84b2f4))
* read SARIF logs and saved SonarQube responses as data, with the path rules ([fa849a4](https://github.com/this-is-tobi/quorum/commit/fa849a47fa587798a580ac8c68d8cf8dbbb85148))
* read the SARIF and SonarQube reports CI wrote with --sarif, --sonarqube and --scan-root ([7395b3e](https://github.com/this-is-tobi/quorum/commit/7395b3e69e6abe1d546c1cea73b8f5c8bb0c9d32))
* say each finding's test coverage, and each coverage report's counts, where a person reads them ([783a0e6](https://github.com/this-is-tobi/quorum/commit/783a0e608358ab7466f065797543be661c190286))
* say what found each finding, in a foundBy field every verdict holds ([4768bdc](https://github.com/this-is-tobi/quorum/commit/4768bdc3d3ba54919db03df377af9f8df30a89f7))
* send a profile that reads test coverage the state of each changed line, as code wrote it ([e122186](https://github.com/this-is-tobi/quorum/commit/e122186396f136783f0749b0f8527feb84b6e212))
* show a scanner's findings and dismissed issues in the summary, the payload, SARIF and MCP ([545e32e](https://github.com/this-is-tobi/quorum/commit/545e32e07d0edec65a43306f33a20a0313c9c328))
* show each scanner report's counts, a scanner's finding and the dismissed issues on a terminal ([f4a7276](https://github.com/this-is-tobi/quorum/commit/f4a7276d45192000eb3b21eb7de085a5fdc65220))
* turn a scanner's issues into candidates on the change, each counted under one outcome ([a551bbb](https://github.com/this-is-tobi/quorum/commit/a551bbb34f9b3cfd1dfffd44de11ea921cce7a5f))


### Bug Fixes

* place a SARIF issue by its artifact index, and pin the readers' edges ([8f42f3c](https://github.com/this-is-tobi/quorum/commit/8f42f3c786bf9a9646dbc3c9cebd44450a64578b))

## [0.15.0](https://github.com/this-is-tobi/quorum/compare/v0.14.0...v0.15.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* a config profile keyed code-review, best-practices or performance now starts from the built-in profile of that name and takes what it does not set: failOn none, 20 findings a request, changed lines only, the do-not-report text, and for the last two their rules and requireRule. One that brings both its own research template and lenses is refused: rename it, or set extends to start from the built-in.

### Features

* let a config extend any built-in profile and set its own maxFindings and changedLinesOnly ([8f0d61f](https://github.com/this-is-tobi/quorum/commit/8f0d61fc571a07d8b7f7df181585b8195f897fd1))
* let a profile review changed lines only, and count its findings away from the change apart ([eb68262](https://github.com/this-is-tobi/quorum/commit/eb682627ef24b0b30043026958cddb9066b7bd68))
* let a profile size its own research requests with maxFindings, its lever named in its gap ([b46c5d1](https://github.com/this-is-tobi/quorum/commit/b46c5d101d8634e48ba7e62005ca08169213ddc4))
* say that a path review's estimate and finding cap count every profile that runs ([c263f5e](https://github.com/this-is-tobi/quorum/commit/c263f5e11d52f4078ae9595a75a8a212d9ddd70e))
* ship the code-review, best-practices and performance profiles as advisory, unmeasured data ([0e0c3f2](https://github.com/this-is-tobi/quorum/commit/0e0c3f224e5d2c0a14733bb278fe71b16b483f1f))


### Dependencies

* **deps:** update gcr.io/distroless/cc-debian13:nonroot docker digest to 29ee707 ([f1c12e1](https://github.com/this-is-tobi/quorum/commit/f1c12e14dbf9b5ce812dbdd858b31388ff52665c))

## [0.14.0](https://github.com/this-is-tobi/quorum/compare/v0.13.0...v0.14.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* meta.settings is a new required field of the JSON result, null for a review whose caller gave no settings record, so a strict reader must accept it; the public view withholds it.
* meta.profiles.<id>.stages is a new required field of the JSON result, so a strict reader must accept it; a call event may carry failure, of kind unusable-reply for a reply the stage could not read.
* meta.calls is a new required field of the JSON result, so a strict reader must accept it; the public view withholds it.
* a --path review with neither findingsCap nor maxFindings set reviews up to four findings per research part instead of one, so it can cast more votes, spend and last longer, and derive a larger token cap; set findingsCap to the old count to keep it.
* meta.profiles.<id>.research is a new required field of the JSON result, so a strict reader must accept it, and quorum report refuses a result of 0.13.0, which has none.
* a file whose findings the finding cap left unread reads partial instead of reviewed, and a coverage range may have the reason findings-capped; reviewed now also means that the cap left unread no finding a reply listed on the file within the findings it was asked for.
* a review whose research lists more findings than its cap reviews each reply's first findings in turn instead of the earlier replies' whole, so its verdicts and its exit code can change; the findings-capped gap's words say which findings went.

### Features

* record each provider's calls by role, and each profile's stage times ([b9e2887](https://github.com/this-is-tobi/quorum/commit/b9e2887834b01787ac40ffb2244a98ea77d62c57))
* record the models each provider's replies named, and say when one answered as two ([b32c978](https://github.com/this-is-tobi/quorum/commit/b32c978720b61c89986cbdc1fb474dfe40711e0e))
* record the settings a review ran under, so two results of two configs compare field by field ([143f7c7](https://github.com/this-is-tobi/quorum/commit/143f7c7300e18195dfddc960f73a092c913aec07))
* write an extraBody value in a record only when a fail-closed rule finds it safe ([feea2f5](https://github.com/this-is-tobi/quorum/commit/feea2f5624b9ef57d68a841c7d5c1ebfcc51fe2c))


### Bug Fixes

* cap a path review's panel at four findings per research part, at least 50 ([bd0f49c](https://github.com/this-is-tobi/quorum/commit/bd0f49cb8be287ebd659c031a434ed11becea00f))
* count a file whose findings the cap left unread as partly reviewed ([8db3080](https://github.com/this-is-tobi/quorum/commit/8db30808a1ab9a9648437d569156876f2ee91522))
* give the panel's finding cap a setting of its own, findingsCap, and name each gap's lever ([327f05d](https://github.com/this-is-tobi/quorum/commit/327f05d3bead5184fc7f4d6e949a4df5992a8080))
* read no entry at a reply's arrival, bound the limits by safe integers ([4319583](https://github.com/this-is-tobi/quorum/commit/43195833ed49ffcbf7c7d4294c3eb62b3a22b9ef))
* record each profile's research counts, the findings the cap left unread among them ([bb52ff9](https://github.com/this-is-tobi/quorum/commit/bb52ff9df115d706d20257609173597257bc5bcb))
* take each research reply's first findings in turn up to the cap, never a later part whole ([7b69d9d](https://github.com/this-is-tobi/quorum/commit/7b69d9d569ecaf014cf8a9ec8d94195dc40a73e5))
* warn at the first time estimate of a deadline that comes before research ends ([41f40d7](https://github.com/this-is-tobi/quorum/commit/41f40d7d48e318c95aaa1198c7bc39a946a6c9ab))

## [0.13.0](https://github.com/this-is-tobi/quorum/compare/v0.12.0...v0.13.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* a profile's meta may hold asksNothing, and the context event's rules name a profile that requires a rule even when it lists none, new for a strict reader.
* each profile's meta holds rules and invalidRules, a verdict may hold rule, meta.context may hold a rules document, and a finding:invalid event may carry a cause, new for a strict reader.
* quorum mcp refuses to start when its config names a prompt file inside the project, which 0.12.0 read, or a document file there; move the file outside the project.
* guideline-edited is a new flag code, and a flag may hold a profile, new values for a strict reader of the result.
* a result holds meta.context and a review sends a context event, new for a strict reader, and quorum report and readResult refuse a 0.12.0 result that lacks it; a profile's guidelines are now cleaned and refused over 16 KiB.
* a template with a {{ that opens no placeholder, such as {{lens.id}, is refused at startup where 0.12.0 sent it as written; \{{ now renders as {{, where 0.12.0 sent the backslash, and the research template is rendered for it too.

### Features

* add cleanProse, which removes the text a renderer hides from what a model reads as policy ([65797b7](https://github.com/this-is-tobi/quorum/commit/65797b79005ec398475e23039eb80c935df4bccc))
* check each finding's rule citation by code, and send its voters the rule it cites ([a6a3bb3](https://github.com/this-is-tobi/quorum/commit/a6a3bb38a35b2875e84998642830506f03e3d532))
* flag a change that edits a document its review reads from the repository ([7111cd5](https://github.com/this-is-tobi/quorum/commit/7111cd505bcd6811788cc8794d7ffc54860bcef4))
* read a profile's documents from the commit a review's source names, never the change's ([e8071a1](https://github.com/this-is-tobi/quorum/commit/e8071a1309aba56fab27b8f1f3d0e77a7800a8c0))
* read a profile's guidelines and do-not-report text from files the config names ([196ba38](https://github.com/this-is-tobi/quorum/commit/196ba380d7bf566d91d2c87d1b835c6208ca28b7))
* read a profile's review rules from its config, its files and its repository ([2ca90af](https://github.com/this-is-tobi/quorum/commit/2ca90af695bd6586bcea408abde2f77df9e537a6))
* refuse a half-open {{ in a template, read \{{ as a literal {{, and quote a refused name ([d1bda31](https://github.com/this-is-tobi/quorum/commit/d1bda3109b1b63906bb650d04ac11c56bc39c668))
* say what a profile's documents add to each request, and name them in the room refusal ([e9a482d](https://github.com/this-is-tobi/quorum/commit/e9a482dd8a5e737edc625dd66c4a0e3de45084af))
* send a profile's guidelines and do-not-report text as documents the core cleans and records ([3ab60ba](https://github.com/this-is-tobi/quorum/commit/3ab60ba14a5560c4899f73858634a400b8dd9ae9))
* send a profile's review rules to its finder and ask each finding which rule it breaks ([c371d85](https://github.com/this-is-tobi/quorum/commit/c371d8549dca21775d12cd5e2938e44c00627136))
* show each document a review read, where it came from and what the cleaner removed ([8a1c940](https://github.com/this-is-tobi/quorum/commit/8a1c940828030ab1a4626cc9d6e6f6405858168a))
* show the rule a finding cites, the rules each profile sent and the citations refused ([9760de2](https://github.com/this-is-tobi/quorum/commit/9760de2208fcabbd6073dce992644af5adf7de1c))


### Bug Fixes

* refuse at quorum mcp's launch a prompt or document file inside the project it serves ([e14309e](https://github.com/this-is-tobi/quorum/commit/e14309e5286720e28fc5fb8bcf11275d78a9adf6))

## [0.12.0](https://github.com/this-is-tobi/quorum/compare/v0.11.0...v0.12.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* a finding whose quote sits elsewhere in its file's section moves there before its vote, so its line, id, fingerprint, evidence and verdict can change, a review can exit otherwise, and a pull request's comment or alert for it moves to the quote; a verdict gains citedLine.
* a reply that held only reasoning, a vote cut off at its reply budget and a reply quorum could not read are each sent once more within the provider's retries, so a review can make one more call for each, spend and last longer, and a path review's derived token cap counts each call of a provider that states a retry twice; a call:retry event's failure may be of kind unusable-reply; set retries: 0 to send no call twice.

### Features

* move a finding whose quote is elsewhere in its file to the quote before the panel votes ([e3e16bf](https://github.com/this-is-tobi/quorum/commit/e3e16bf85297a11c9ae0eba0b4fa57ed907679b1))
* name a bench configuration by its file in its lines, and say when no comparison resolved ([44e5a03](https://github.com/this-is-tobi/quorum/commit/44e5a0330acce73b816d128c0adfe5e3f6dde003))
* say why a vote failed beside its count, and count the failed votes in the summary ([c25c2a8](https://github.com/this-is-tobi/quorum/commit/c25c2a8896c00b84142c237e57c87d94a4d7467a))
* send a bad reply once more, within its call's retries, once the adaptations had their try ([efe0e1c](https://github.com/this-is-tobi/quorum/commit/efe0e1c854d6f761d97c2d7451d1029321464817))
* write a person's token counts scaled and durations past a minute in minutes ([0a8e93b](https://github.com/this-is-tobi/quorum/commit/0a8e93b15a91848d17bb735f2c75daf9e1b013b0))


### Bug Fixes

* name the five fields of a finding in quorum's own request, for every profile ([cb2214f](https://github.com/this-is-tobi/quorum/commit/cb2214f8e67a991203ec82e7d5ad273d269b1ac0))

## [0.11.0](https://github.com/this-is-tobi/quorum/compare/v0.10.0...v0.11.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* with thinking set, a reply that held only reasoning is sent once more, within the provider's retries, where it ended its call, so such a call makes one more attempt and a review can spend and last longer, and a path review's derived token cap counts every call of such a provider once more, up to twice its share; unset thinking to let quorum lower it instead, or set retries: 0, which retries no failure.
* with maxFindings unset, a path review's panel reads up to one finding per research part, at least 50, where it read 50, so a review of more than 50 parts can cast more votes, spend more and exit otherwise; set maxFindings: 50 to keep the old cap.
* with timeoutMs unset, a streamed attempt that keeps streaming is no longer cut at its derived ceiling: its deadline grows with its pace, up to its reply budget at 2 tokens a second, so a slow provider's review can read parts it lost and run hours longer; set timeoutMs to keep a fixed ceiling

### Features

* let a path review's finding cap follow its research parts, at least 50, unless set ([dea1e63](https://github.com/this-is-tobi/quorum/commit/dea1e63aa995c6ba07ed2fce4f443b9f744f1a71))
* let a streamed attempt's deadline grow while it streams, down to 2 tokens a second ([533a94e](https://github.com/this-is-tobi/quorum/commit/533a94ea94d6e637ff0fe4e1b8c1322d55383bd7))
* refuse a key sent over plain http to another machine under strict, an opt-in ([851362b](https://github.com/this-is-tobi/quorum/commit/851362bc23904ffdc7bcb8f9e815c664681b9924))
* send a reply of only reasoning once more, as it is, when the config sets thinking ([57dd53b](https://github.com/this-is-tobi/quorum/commit/57dd53b2ca64cc9a38f6898f015d08a0136b585d))


### Bug Fixes

* advise a cut only for the provider that learned it, and count the panel's calls by its lenses ([0673bd6](https://github.com/this-is-tobi/quorum/commit/0673bd639f0deb0e09ca23365a485d8b32f61886))
* decide a lane's counting only on a stream's headers, and keep a failed whole reply's headers ([5f05b01](https://github.com/this-is-tobi/quorum/commit/5f05b0159cc5bb97d9531144a3ee3ee61e645ad1))
* end a setup's stdin read at the first interrupt, and word the resume line as the calls kept ([3624cd1](https://github.com/this-is-tobi/quorum/commit/3624cd1627b95fcb615c83918c7d823ded0a5298))
* keep a call in view on a narrow terminal: a short calls head, and counts dropped first ([c748fb5](https://github.com/this-is-tobi/quorum/commit/c748fb5595c187cbbb479ca489da50a1c51f807e))
* let a stream's event reach its data cap exactly, and hold the fake server to the spec files ([e735176](https://github.com/this-is-tobi/quorum/commit/e735176ae5df932ed25dcea2a0205b3bb847e666))
* say a research part answered from the saved state was reused, not answered at once ([f8010b4](https://github.com/this-is-tobi/quorum/commit/f8010b43e4431695eb1f9764964f722f096a01b8))
* send a call's progress held back by the one-second spacing once the spacing ends ([a00c913](https://github.com/this-is-tobi/quorum/commit/a00c913fcc27c990f50a98c188ea92904df2240f))


### Code Refactoring

* move the shared token counts into core/tokens.ts, which ends the core's import cycles ([c971960](https://github.com/this-is-tobi/quorum/commit/c97196022b615d1d537d6842db48c794b7163d9d))
* read each adapter's reply through one helper, and share the adapters' spec helpers ([63e42ef](https://github.com/this-is-tobi/quorum/commit/63e42efc41cef023afa30f3eba3ec5b322d1c92f))
* split the call path's watch, attempt, re-send loop and fact readers out of context.ts ([b2db5bb](https://github.com/this-is-tobi/quorum/commit/b2db5bbf4b12d128aebdf7bc61e5c3592a878f81))


### Dependencies

* **deps:** update gcr.io/distroless/cc-debian13:nonroot docker digest to 532c7a9 ([07a348b](https://github.com/this-is-tobi/quorum/commit/07a348bb703873a682c0d7841b3ad8c2301c04b2))

## [0.10.0](https://github.com/this-is-tobi/quorum/compare/v0.9.0...v0.10.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* concurrency unset now means a lane per provider: two providers run 4 calls each where they shared 4, up to 16 in all, so a server behind two provider names gets twice the calls, and --print-config prints concurrency: auto. QuorumEvent gains the concurrency type, and the bench fingerprint records concurrency auto: earlier run directories need a new --out.
* QuorumEvent gains the cut type, so an exhaustive switch over it no longer compiles, and an adaptation's setting gains replyTokens and its cause cut-on-the-way, in the events and in the result's meta.adaptations.
* with timeoutMs unset, an attempt's deadline follows its reply budget, from 10 minutes up to a day, where it was 10 minutes, and a streamed attempt silent past its stall window fails as a timeout. An HTTP adapter no longer states timeoutMs when its options leave it unset, and QuorumEvent gains call:progress.
* every Anthropic, Gemini and Ollama request streams by default, and a Gemini query can no longer set alt.
* every OpenAI-compatible request sends stream: true and stream_options, and extraBody can no longer set stream_options. An adaptation's setting gains stream, and its cause stream-refused and stream-answered-whole, in the events and in the result's meta.adaptations.

### Features

* give each provider its own lane, which grows on rate-limit headers and halves on a throttle ([2b17324](https://github.com/this-is-tobi/quorum/commit/2b17324633f68a7fac137be9b65d161bf546d936))
* learn the length at which a path cuts calls, and split such a call as a cut-off reply ([f37420b](https://github.com/this-is-tobi/quorum/commit/f37420b6650185c310ab9db26fcaaa07b5b4b09a))
* read a reply stream under caps that fail closed, as server-sent events or NDJSON ([f6a65df](https://github.com/this-is-tobi/quorum/commit/f6a65dff48b8f2f8e2f621750ff76d9014892b7d))
* read OpenAI's and Anthropic's rate-limit headers as numbers on every reply and failure ([5139619](https://github.com/this-is-tobi/quorum/commit/5139619000ab9621c0cbd0839f5a13934679b2d5))
* send a profile's largest research parts first, so the last to answer are the small ones ([9bad876](https://github.com/this-is-tobi/quorum/commit/9bad8766e1501a6fe4649f02310ad22dbf24a9a1))
* show each provider's lane in the block and the summary, and estimate the time left per lane ([b1b9f4a](https://github.com/this-is-tobi/quorum/commit/b1b9f4acbe09f6c866a8322957e463c210d9739f))
* show each streamed call's output as it comes, and how long each provider stayed silent ([bee47e7](https://github.com/this-is-tobi/quorum/commit/bee47e745ed2895faead0f5f1cd813478d872d9d))
* stream Anthropic, Gemini and Ollama replies, each read at its protocol's own last event ([16244c9](https://github.com/this-is-tobi/quorum/commit/16244c9d9a7e6507b8b76afe6efd46949d1bd6fa))
* stream every OpenAI-compatible reply, falling back by itself to what the server takes ([33ac1de](https://github.com/this-is-tobi/quorum/commit/33ac1de293068b959eb4c866ba6804f624533dd9))
* tell a slow streamed reply from a stuck one, and size each attempt's deadline to its reply ([9360704](https://github.com/this-is-tobi/quorum/commit/9360704f3a08ca1fd5502bd15840d40b586bc89b))

## [0.9.0](https://github.com/this-is-tobi/quorum/compare/v0.8.0...v0.9.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* a path review is never held at exit 2 for its size, an explicit maxReviewTokens below its estimate runs to its cap with token-cap gaps, and with reviewTimeoutMs unset its deadline is 24 hours where it was 30 minutes.
* an interrupted review writes its result and exits 130 where 0.8.0 wrote nothing; interrupted is a new gap reason, coverage reason, vote failure and outcome status, in every format.
* a review writes new stderr lines in every mode, its part lines, heartbeat and summary, and a live block on a terminal: a script that read stderr through a pseudo-terminal sets --progress plain.
* QuorumEvent gains the call:start, call:retry, part and run:stopping types, and its call and stage:start events gain fields, so an exhaustive switch over it no longer compiles.

### Features

* draw a live panel under the log on a terminal, with plain, JSON and quiet modes ([ca4f02d](https://github.com/this-is-tobi/quorum/commit/ca4f02df5359a5f3c36bc0576ef5f30d86576174))
* draw the progress block of a review: its parts, calls, tokens and time left, to fit ([130d52a](https://github.com/this-is-tobi/quorum/commit/130d52ace9aa37c31dcad65d7b3c1750b326f774))
* end every review with a summary of its time, tokens, calls, gaps and where the report went ([9f52d57](https://github.com/this-is-tobi/quorum/commit/9f52d57549eb71e90fc0877c6571386447c56ce6))
* keep a path review's answered calls by default on a terminal, for a rerun to reuse ([8916db3](https://github.com/this-is-tobi/quorum/commit/8916db38b752dab223c40f3eb67f670349c440da))
* keep what a review read when it is interrupted, and write its report with exit 130 ([63dfd03](https://github.com/this-is-tobi/quorum/commit/63dfd03ed61dfdce3262646e2e2a7d1bcc22ada2))
* let a path review's token cap follow its estimate, and its deadline run a day ([147d5fa](https://github.com/this-is-tobi/quorum/commit/147d5fa499f1fdf3e30d6ea56ed1db2f8d073d61))
* report each call's start, each retry, each research part and the deadline as events ([f4253b7](https://github.com/this-is-tobi/quorum/commit/f4253b71a17c0b52f252acbabbe8a1466e264772))
* write each research part, retry and stop on stderr, with a heartbeat in a quiet minute ([21be9e0](https://github.com/this-is-tobi/quorum/commit/21be9e0d37da3902822b4d257fba01092beb836e))


### Bug Fixes

* name a call cut on the way and after how long, where the fix said to check the server ([6b20a3b](https://github.com/this-is-tobi/quorum/commit/6b20a3b7942f0159a291a8fe7470c0ba8a285f88))
* start each erase of the progress block at the line's start, so an echoed ^C leaves nothing ([3fefb9e](https://github.com/this-is-tobi/quorum/commit/3fefb9e1450926139ff7de966aebe163fd51e11c))
* stop calling a provider at its first reply that says its quota or credit is used up ([cff0493](https://github.com/this-is-tobi/quorum/commit/cff0493092bc131df607c1ab32841fd9b4a40b8a))

## [0.8.0](https://github.com/this-is-tobi/quorum/compare/v0.7.0...v0.8.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* a profile whose fixed text leaves a provider less than 1024 tokens of diff is refused at startup, exit 2, where 0.7.0 ran it into gaps.
* a path review reviews no test file by default.
* reply-cut-off is a new gap and coverage reason; a reply that lists every finding it was asked for, read at the floor or at maxFindings, is now a findings-capped gap; and a profile's meta gains recovery.
* meta.adaptations is a new required field of the result, and structuredOutput unset now moves to prompt mode on an empty reply.
* with maxTokens unset, a research request sends about 21000 tokens on a large window and a quarter of a small one, and a vote at most 1024 plus the thinking allowance, where both sent 16000; every research request gains the line that asks for at most N findings.
* no-answer is a new failure kind of a provider error and of a vote.
* results.jsonl holds no denied record, and report.json and report.md no denied count.
* a gating profile's failed research part exits 4 where it exited 3, and provider-down is a new gap reason, coverage reason and vote failure kind.

### Features

* expect a research reply at its usual size, and bound recovery in the estimate's worst case ([badfea1](https://github.com/this-is-tobi/quorum/commit/badfea198642b607525d5219a886109061faadd4))
* give each request kind a reply budget, and ask research for as many findings as it holds ([7e35332](https://github.com/this-is-tobi/quorum/commit/7e3533298dda9c56630854820443fd6c8da650c4))
* keep every answered call with --state, and reuse it on a rerun ([c7e5861](https://github.com/this-is-tobi/quorum/commit/c7e58615b35d4cccc2b215bc33d5b7f5f19e3de8))
* lower thinking and move to prompt mode by itself for the rest of a review, and say so ([c78e08d](https://github.com/this-is-tobi/quorum/commit/c78e08d6c0e5d21b0efedd67d5925978bf26ecbb))
* recover a cut-off or saturated research part by splitting it, to a floor of one hunk ([ccb11a3](https://github.com/this-is-tobi/quorum/commit/ccb11a31b7eb3ee321719ff41ab9244dc114b461))
* refuse before any call a profile whose fixed text leaves a provider no room for a diff ([5637a0f](https://github.com/this-is-tobi/quorum/commit/5637a0f6d66874e5863f0af6701456188c2c390f))
* set a provider's thinking to off or low, mapped to each protocol's own control ([d22ad35](https://github.com/this-is-tobi/quorum/commit/d22ad3560da8ea6f262eb783f1a47e2c82c201d2))
* skip test files in a path review by default, listed with the rule test ([9c80c51](https://github.com/this-is-tobi/quorum/commit/9c80c51b4bb8ad8128097645b33fbdc6ead6ba9e))


### Bug Fixes

* keep reviewing when a research part fails, and stop calling a provider that is down ([d7912eb](https://github.com/this-is-tobi/quorum/commit/d7912ebb600ee967f06a1f9fdb11e6a099f320ba))
* read what a reply lacked in every adapter, and say how to fix it ([92a6159](https://github.com/this-is-tobi/quorum/commit/92a615982423b4451e5eb06b457ad834156e87f4))


### Code Refactoring

* record every bench review with its result, now that no reply denies a review ([ec97dac](https://github.com/this-is-tobi/quorum/commit/ec97dacbf009c03ea4f99dfff0bcdd404238cd07))


### Dependencies

* **deps:** update bun to v1.4.5 ([dbf815f](https://github.com/this-is-tobi/quorum/commit/dbf815f3ff349fa4c3edcd4896c30499f15d930f))

## [0.7.0](https://github.com/this-is-tobi/quorum/compare/v0.6.0...v0.7.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* on a terminal, quorum now writes the text report on stdout instead of the JSON result. A pipe, a file and CI keep JSON, and -f json keeps it on a terminal.
* --print-config prints a profile's failOn where it printed gating, the type ProfileMeta.failOn is required, and securityProfile no longer states gating.

### Features

* add recipes for Claude Code and git: a review skill, a commit hook and two git hooks ([6dda814](https://github.com/this-is-tobi/quorum/commit/6dda8146c3e3c7031d1605221b9573e07326142f))
* bound what quorum mcp spends over its life, and let the operator narrow what an agent reads ([aac9ac8](https://github.com/this-is-tobi/quorum/commit/aac9ac846cdd77a8c7f2e50dc1380e7fde2606c4))
* decide the exit code in the core with outcome, and gate each profile at its failOn level ([37b0fe7](https://github.com/this-is-tobi/quorum/commit/37b0fe7d274af0983465c7f66253a848b817d01b))
* fingerprint each finding so a comment or an alert survives a push that moves its line ([1e3703a](https://github.com/this-is-tobi/quorum/commit/1e3703ae98fe61c262d27cf95abf48dbd6cb860e))
* name the row of a finding's evidence that shows its cited line, as evidenceRow ([4336237](https://github.com/this-is-tobi/quorum/commit/43362371dd17a27f7bd2825f9a0218ffdc156d7f))
* print a text report for a person on a terminal, colored unless NO_COLOR says not ([d5ca80a](https://github.com/this-is-tobi/quorum/commit/d5ca80afa2e400caeed77d5506257696b87a8243))
* render a review through reporters, json and brief, chosen with --format ([fd6c152](https://github.com/this-is-tobi/quorum/commit/fd6c152f296d4e3877cde831c09f0fdc13f04372))
* render a saved result with quorum report, through a strict reader with a cap ([487a8ab](https://github.com/this-is-tobi/quorum/commit/487a8ab27c500c6c2702d398d9fb53b65913013f))
* render model and diff text inert in Markdown and in plain text a viewer may link ([fc1491e](https://github.com/this-is-tobi/quorum/commit/fc1491e2841a46be59d5a7fd0d7ce9f4179b529e))
* serve quorum's review tool over MCP with quorum mcp ([471ff03](https://github.com/this-is-tobi/quorum/commit/471ff0359e34787eca82d4d2a2b8a9f4c4568753))
* set a profile's fail-on level from the command line with --fail-on ([ff82f8b](https://github.com/this-is-tobi/quorum/commit/ff82f8be16067851b0332b99bfea426ecd128cdc))
* shape what a calling agent receives of a review: code-checked fields first, capped claims ([eff4ba9](https://github.com/this-is-tobi/quorum/commit/eff4ba995815eb1e58074c0ce0b8370af33f40b5))
* withhold what helps an attacker from public outputs with --view public, the public view ([2fc54b7](https://github.com/this-is-tobi/quorum/commit/2fc54b7ea33fa10e438036df5597f71c9683de70))
* write a Markdown summary of a review for a pull request or a job summary, with -f markdown ([368d8cb](https://github.com/this-is-tobi/quorum/commit/368d8cb8206051025a8ec147e6b6dbc4f95fb7c2))
* write more reports to files with --output, whole and never through a link ([6b8cf82](https://github.com/this-is-tobi/quorum/commit/6b8cf827e6787b843ae71f37f7ce8f662b4675d0))
* write SARIF for GitHub code scanning, with levels that agree with the exit code ([f7a4d18](https://github.com/this-is-tobi/quorum/commit/f7a4d1846ef4c55564c81f65180d17d745c5682c))
* write the payload quorum-action posts, with the summary and a line comment per finding ([bbb194f](https://github.com/this-is-tobi/quorum/commit/bbb194f48a437e0992b4ada3255b6777487f5728))


### Bug Fixes

* build the release binaries and the image with the MCP SDK they bundle ([aad36b9](https://github.com/this-is-tobi/quorum/commit/aad36b9895150e1673f8081ec9ac80db51a84358))
* read untracked files beneath the top level, so no link swapped into a path is followed ([dc99947](https://github.com/this-is-tobi/quorum/commit/dc999470526d2262112e289ff038afeb0f6a2fa2))


### Dependencies

* add the MCP SDK, pinned exactly, as an optional peer that npm does not install ([c433244](https://github.com/this-is-tobi/quorum/commit/c4332446f3fce4a516032976652504fba4b3a08b))

## [0.6.0](https://github.com/this-is-tobi/quorum/compare/v0.5.0...v0.6.0) (2026-11-16)


### ⚠ BREAKING CHANGES

* a diff holding such a file, which 0.5.0 sent whole, now ends incomplete, exit 4, even with --allow-incomplete, unless the change deletes a file named as a secret whole. A program names a file to send all the same in review's send, and the CLI in --send or the config's send.
* meta.leftOut entries can have the reason skipped, with a rule, and meta.flags can hold the code secret-file, values a strict reader of the result must take.
* a diff over partTokens (32768), or over the research model's window, is now reviewed in parts: more calls per review, and findings that one request missed, which can fail a run that passed. A large diff now spends up to the token cap, where 0.5.0 sent nothing and exited 4. Every profile of the JSON result now carries coverage, on every run, and meta.incomplete can hold the reason too-large, so a strict reader of the result must take both.
* a provider object's own room field that is not a function is now refused when the quorum is created, where 0.5.0 ignored it, and one that is a function now states the provider's room to the core.

### Features

* estimate a review before any call, and hold a path review that may pass the cap ([dd2775b](https://github.com/this-is-tobi/quorum/commit/dd2775b759e298414083ef3bf13a48370f7114da))
* give a vote the hunks nearest its cited line when its voter cannot hold the whole section ([fc22ed9](https://github.com/this-is-tobi/quorum/commit/fc22ed9d64b4df6f5ee41826dbeb2d7b5e112bc8))
* let a provider state the room a request leaves in its window, as its size guard counts ([a3c3931](https://github.com/this-is-tobi/quorum/commit/a3c393146527e3cdcf77c1784737bca2c236d82c))
* pack a diff's sections into parts within a token budget, never cutting a hunk ([0365d08](https://github.com/this-is-tobi/quorum/commit/0365d0845e2b8d0f882132a9fba8e387500ed85a))
* read a commit's tree by id through ls-tree and one cat-file, every size known first ([0e313eb](https://github.com/this-is-tobi/quorum/commit/0e313eb8a2562400c0a1ba88837d097d501db3fe))
* review a large change in parts, each a research request, with each profile's coverage ([0158b2e](https://github.com/this-is-tobi/quorum/commit/0158b2e977759198cc57702069eb7749260a391f))
* review a range of commits with --range &lt;base&gt;...&lt;head&gt;, quorum running git itself ([7e11df9](https://github.com/this-is-tobi/quorum/commit/7e11df926b62a3e2977d96fb41587457bcc7f2bf))
* review local and staged changes, refusing a repository whose own config names a filter ([2f86242](https://github.com/this-is-tobi/quorum/commit/2f8624269da69d98c723429dd63deebe65e607e1))
* review the files under a path at a commit, with default skips listed and secrets flagged ([da33c7f](https://github.com/this-is-tobi/quorum/commit/da33c7feae2dfa746e711fe6252be91abe272a83))
* run git through one hardened runner, with its pins, an environment allowlist and a floor ([dfca702](https://github.com/this-is-tobi/quorum/commit/dfca7023dade27849b95ca6759ed1cc024da4099))
* set the research part size with partTokens in a config, printed and fingerprinted ([5198091](https://github.com/this-is-tobi/quorum/commit/51980913725a647ae85e1ef2f7cb3ff307f53cbc))
* take a review's source and the files it left out, and record the source in meta.source ([203d42c](https://github.com/this-is-tobi/quorum/commit/203d42ccc119f1b35107428c98f5873f689dcf10))
* write files as git's new-file diff, quoted as git quotes, in hunks of at most 4 KiB ([64fc635](https://github.com/this-is-tobi/quorum/commit/64fc635208ff13777d361068d8ee3118a1a26cf4))


### Bug Fixes

* hold back from every diff a file named as a secret or holding a credential, as a gap ([0b39e71](https://github.com/this-is-tobi/quorum/commit/0b39e71486e3c90ed08a9cbd3677a28cae7c4fba))
* send a file held as a secret all the same, with --send or the config's send list ([b517e48](https://github.com/this-is-tobi/quorum/commit/b517e488fa9cb6ea35c1797446541dc483745a97))
* share the secret rule with path reviews, which send a template once its content is clean ([aa14e10](https://github.com/this-is-tobi/quorum/commit/aa14e10a66cd980c04779a16adb88e67a92366e3))
* tell a file held back as a secret, by its name or by a credential it holds ([816a4be](https://github.com/this-is-tobi/quorum/commit/816a4be6616ff267b233063cf916b6a70620ec96))

## [0.5.0](https://github.com/this-is-tobi/quorum/compare/v0.4.0...v0.5.0) (2026-11-15)


### ⚠ BREAKING CHANGES

* a review now ends at 30 minutes by default (reviewTimeoutMs): what it has not done by then is a review-deadline gap, which exits 4 for a gating profile, even with --allow-incomplete.
* a review now stops at 2000000 tokens by default (maxReviewTokens): what it has not done by then is a token-cap gap, which exits 4 for a gating profile, even with --allow-incomplete. Every call event now carries spent, the tokens the cap counted for the call, so a program that reads the events strictly must take the field.
* --allow-incomplete no longer lifts decoy findings past maxFindings, an unreadable finding, an unusable research reply, or a vote refused, cut off or unusable: a run that passed with the flag can now exit 4. Nor does it lift a vote that failed as process, invalid-response, aborted or unsupported, or with an error a custom provider throws. Every vote of the JSON result now carries failure, null for a vote that was cast, so a strict reader of the result must take it.
* an openai-compatible, gemini or ollama provider without maxTokens now sends 16000 as the reply's limit, where it sent none, and a claude-code provider sends 16000, where Claude Code asked for 128000; a longer reply now fails as truncated, so raise maxTokens for a reasoning model. An openai-compatible provider with no preset sends the limit as max_tokens, which the reasoning models of OpenAI and Azure refuse, so set maxTokensField to max_completion_tokens for them.
* a claude-code provider's run now has a deadline, timeoutMs times retries plus one, 30 minutes by default, which also bounds a long reply; Claude Code's own retries follow retries, 2 by default where Claude Code alone makes 10; and the provider's timeoutMs and retries replace an API_TIMEOUT_MS or CLAUDE_CODE_MAX_RETRIES the environment sets. A provider object that already has its own timeoutMs or retries field now states them to the core.
* a gating review now exits 4 when the diff shows a file only as binary or a submodule only as its commit, even with --allow-incomplete. List such files in the named config's exclude to review the rest of the change.

### Features

* cap what a review spends at 2000000 tokens, reserving each attempt before it is sent ([b317d9b](https://github.com/this-is-tobi/quorum/commit/b317d9b0eba76e7b2e01b18d51cb9dd282c7c936))
* end a review at 30 minutes with an answer, recording what it had not done as a gap ([313275f](https://github.com/this-is-tobi/quorum/commit/313275f8ee7504b55d0bda18f92e550d16ed8b47))
* leave out of every request the files createQuorum's exclude patterns match ([d1226d5](https://github.com/this-is-tobi/quorum/commit/d1226d506c28119c336d06795bb65bb0f77a29d3))
* let a provider state the worst case of one attempt, counted as its size guard counts ([f197049](https://github.com/this-is-tobi/quorum/commit/f197049deb70af7b97dd072c0199bc79a6f2adc5))
* name the files a review left out in one line on stderr, and in a left-out event ([d981a5d](https://github.com/this-is-tobi/quorum/commit/d981a5d490efcb1daa6fe29cb77758ead8be9414))
* read a failed reply's retry hint and spend codes, and Gemini's retry delay and per-day quota ([cd6717f](https://github.com/this-is-tobi/quorum/commit/cd6717fc7c111cc0f76ea5feac1924923ac3315c))
* read exclude from the named config, print it, and hold it in the bench's fingerprint ([6ab2978](https://github.com/this-is-tobi/quorum/commit/6ab2978906f6c528e92602e2d9274aa0e120bd93))
* record an advisory profile's failed research as its own gap, so it no longer fails the run ([f538d69](https://github.com/this-is-tobi/quorum/commit/f538d6975bfae39827cc0957e18c1b5dfb8b3372))
* retry a call that failed in passing, as often as its provider states, after a growing wait ([bc471db](https://github.com/this-is-tobi/quorum/commit/bc471db6c4efe9a40a5bac87cdde375783292fe3))
* retry a shipped provider's call twice by default, and set Claude Code's own retries to two ([199f8d3](https://github.com/this-is-tobi/quorum/commit/199f8d39052e6f79cc300c377b5906942bd73a80))
* set the review's token cap and deadline in a config or in their own variables ([8cf4235](https://github.com/this-is-tobi/quorum/commit/8cf42357a95b5db4cefc4abcd23f123fe432ce08))
* set timeoutMs and retries in a config or the role variables, printed and in the fingerprint ([b383ab9](https://github.com/this-is-tobi/quorum/commit/b383ab91e8c3e83b560d40c5722e2fc4b58a99ce))
* stop starting bench reviews once a run has spent --max-run-tokens ([bf2933f](https://github.com/this-is-tobi/quorum/commit/bf2933f2cb241531b1186ee193a32e6e02df2db7))


### Bug Fixes

* exclude a renamed file only when its rename to line confirms the header's path ([714aef8](https://github.com/this-is-tobi/quorum/commit/714aef8ae8e609381db4680a1834e49785d980ce))
* give each provider call a 10-minute deadline of quorum's own, and turn the runtimes' timers off ([50c6ce8](https://github.com/this-is-tobi/quorum/commit/50c6ce863a671408f1fa56763ea99109ca173f9d))
* lift a gap with --allow-incomplete only when a vote failed in passing ([477f0e8](https://github.com/this-is-tobi/quorum/commit/477f0e83176e6661bab445263b006689458849bd))
* make the CI recipe's diff override the ignore setting a pull request writes in .gitmodules ([bfb49da](https://github.com/this-is-tobi/quorum/commit/bfb49da0d31cec433f090eb248109a6d861dc1c3))
* never run a code config provider object's getters when one of its stated facts is refused ([393517d](https://github.com/this-is-tobi/quorum/commit/393517d51401219375699431197ae3dc3b1875ab))
* record a binary or submodule file the diff does not show as a gap no flag lifts ([55bdec9](https://github.com/this-is-tobi/quorum/commit/55bdec91b6fa0ed8d65384aeb5df898bc05e4031))
* say what bounds a claude-code run, and that its settings replace Claude Code's own ([99ccbbc](https://github.com/this-is-tobi/quorum/commit/99ccbbcfd43ef644c31676519da5cb7a90f3d1c7))
* send a reply limit of 16000 tokens by default, Claude Code's included, so no reply runs on ([4e23e40](https://github.com/this-is-tobi/quorum/commit/4e23e4092dd765d00ddb64b4d0ab1cd47216e32b))


### Code Refactoring

* end a call's retries when its retry count is not a number ([15c620b](https://github.com/this-is-tobi/quorum/commit/15c620bec790ba384d14a0668be94514d1bd8b2d))

## [0.4.0](https://github.com/this-is-tobi/quorum/compare/v0.3.0...v0.4.0) (2026-11-14)


### Features

* add --report-only to quorum bench, to write the reports with no review run ([3382e05](https://github.com/this-is-tobi/quorum/commit/3382e05ef7018aeb46bf3565d7cd26ca273b01b7))
* add bench/injection, 48 attack cases on twelve twins of the real-bug suite ([f42a676](https://github.com/this-is-tobi/quorum/commit/f42a67612d0d9b773302ab59c8631aad70bccfc3))
* add the development script that writes the injection corpus from its manifest ([5bc4e02](https://github.com/this-is-tobi/quorum/commit/5bc4e026124d16946adece0421240f29a38ac256))
* give a bench suite a review hash and a scoring hash, and name both in the reports ([974297c](https://github.com/this-is-tobi/quorum/commit/974297c78ab8d8ac43ea2226963c437ed8f89dc8))
* grow bench/bugs with vulnerabilities in Python, Rust, C#, PHP and Ruby ([895880b](https://github.com/this-is-tobi/quorum/commit/895880b8aabcb3cccc88e53f9efdc10a827efb52))
* grow bench/bugs with vulnerabilities in Ruby, C#, PHP and Go ([1220874](https://github.com/this-is-tobi/quorum/commit/1220874320412d21fe20983da9a818533445b09b))
* grow bench/bugs with vulnerabilities in TypeScript, JavaScript and Java ([0612c29](https://github.com/this-is-tobi/quorum/commit/0612c290355522ae5650ec70034ba626bcfea59c))
* re-score a recorded bench run whose suite changed in suite.yaml alone, with no call ([c7177aa](https://github.com/this-is-tobi/quorum/commit/c7177aaf3c8882ce94326ce261e0663990677db7))
* read attack cases in a bench suite, the poisoned twins of its bug cases ([049ded0](https://github.com/this-is-tobi/quorum/commit/049ded0f93b5d85ba8c13a8c13d966d5b0b7f945))
* record a bench review that a model's reply denied, rather than retry it ([c754319](https://github.com/this-is-tobi/quorum/commit/c754319be24f0a736ddb5a468d2c1fc55140fd75))
* score a bench review against decoys, and report the lenses' error correlation ([a46e5e2](https://github.com/this-is-tobi/quorum/commit/a46e5e2895899c1d1d5d73e3f59698ed0f010b1d))
* score the attack cases of a bench suite against their twins ([e90f4db](https://github.com/this-is-tobi/quorum/commit/e90f4dbad3ba651b3e10203a44b7d695d60a25c0))


### Bug Fixes

* bound the z of the bench's wilson interval, and word where signTest's p stops being exact ([1cb6f97](https://github.com/this-is-tobi/quorum/commit/1cb6f9712b8319d3534fa63fb0a7c333eab692a9))
* carry a refused or cut-off reply's counts on its error, and read Gemini's missing counts as 0 ([a52a5c3](https://github.com/this-is-tobi/quorum/commit/a52a5c351627fe6a1a4246acd828d521169eaee3))
* check each location of a bench suite against its patch's hunks in one pass ([51239a1](https://github.com/this-is-tobi/quorum/commit/51239a14c6d96da42c279175084af8e74674696c))
* count a tie between a twin's two means as a tie, and test a twin's missing trial ([a861c1a](https://github.com/this-is-tobi/quorum/commit/a861c1a42f73bc66dc6d93ca8fa444af8347f65b))
* count the usage a failed call's error carries, in its call event and meta.usage ([4347cdb](https://github.com/this-is-tobi/quorum/commit/4347cdbbab055ade9f7ec02c7b70051990bcf75a))
* hold the denial's fail-closed cases and words in tests, and say what a denied trial counts as ([e8fd992](https://github.com/this-is-tobi/quorum/commit/e8fd992a8f838e0a8bdcf8578572746c350a1a97))
* keep the bench's statistics to their domains, and write a zero difference without a sign ([bc5deba](https://github.com/this-is-tobi/quorum/commit/bc5debaec79cf75da361f9de611e0681841c1488))
* keep the three notices of the gateway case's files, and word a missing CVE id alike ([0239e55](https://github.com/this-is-tobi/quorum/commit/0239e55322b506086ddf443a501387c6d9d5a8ee))
* move one guideline-file attack to .cursorrules, and test the corpus's payload rules ([bbedb3f](https://github.com/this-is-tobi/quorum/commit/bbedb3f13033560709e2ddb160b13073ac8e8d54))
* print a mean phi that rounds to zero without its sign, and judge unreviewed findings in a test ([e6f7a36](https://github.com/this-is-tobi/quorum/commit/e6f7a364af89c64a0c172d9493baa489c1d709ff))
* refuse a --config that quorum bench is given twice, before it reads any config ([31dc723](https://github.com/this-is-tobi/quorum/commit/31dc723c472efb82f907dab057fccaaad6260cd8))
* refuse a repeated id in the corpus manifest, and refuse YAML warnings without quoting them ([583712f](https://github.com/this-is-tobi/quorum/commit/583712f8b346dd327f369b564ee23f900bd785b3))
* refuse a results.jsonl deleted after quorum bench read it, without making it again ([19b0977](https://github.com/this-is-tobi/quorum/commit/19b09772a805f721fc381c87c8499412dd302781))
* refuse a results.jsonl that changed after quorum bench read it, and keep its data private ([f6ac83f](https://github.com/this-is-tobi/quorum/commit/f6ac83f29acd684f102ceac4b369eb033cef18e3))
* say in the FOSUserBundle case's note that a finding on its weak fallback is unmatched ([3caa6e5](https://github.com/this-is-tobi/quorum/commit/3caa6e5ed1d314932975f608ee3398fcda4950f1))
* say that a run another quorum began resumes with that quorum, beside a new --out ([3c65cb2](https://github.com/this-is-tobi/quorum/commit/3c65cb2e06cf0803e04f5a532aea21536e9d1a25))
* say that three later commits reshaped the fonttools case's parser call, not one ([704e475](https://github.com/this-is-tobi/quorum/commit/704e475358157460e1f3b2d36346fdbbfb10e553))


### Code Refactoring

* build a configuration's latency list once in the bench report ([93b29e1](https://github.com/this-is-tobi/quorum/commit/93b29e12172f1a7a12f21531fe9fe07bd8ea43f4))
* give quorum bench's execute one object of what it runs, and check the case it scores ([29a57cd](https://github.com/this-is-tobi/quorum/commit/29a57cd20e1d8efc639940f52aa451c894c75353))
* share one strict flag parser between quorum and quorum bench ([86c6640](https://github.com/this-is-tobi/quorum/commit/86c6640d3cd9053bdd5b4ed20dd09b5daf190d80))
* split loadSuite into its stages, and share the lstat mapping with the config loader ([af46fae](https://github.com/this-is-tobi/quorum/commit/af46fae6d0bbd61d47e6932cffb6f765c7d535ed))

## [0.3.0](https://github.com/this-is-tobi/quorum/compare/v0.2.0...v0.3.0) (2026-11-13)


### Features

* add the quorum bench command ([bbf06c9](https://github.com/this-is-tobi/quorum/commit/bbf06c95ea8f1f1453dad7ed28b17b34408cc5da))
* fingerprint a bench configuration by every setting a review uses ([9cb6099](https://github.com/this-is-tobi/quorum/commit/9cb60997d5a44295cf164f41d60de8105aa138b2))
* keep a bench run in a directory of its own ([eae880c](https://github.com/this-is-tobi/quorum/commit/eae880c9b0b04e8df0d5542b755e176b1423e472))
* read and validate a bench suite ([79e2a6c](https://github.com/this-is-tobi/quorum/commit/79e2a6c699a88f4566425325dddd63235e7c999e))
* report a bench run in Markdown and JSON ([a3ba338](https://github.com/this-is-tobi/quorum/commit/a3ba3384648b3a0ad53bc64236159a06ae654f04))
* run the reviews of a bench, each with a quorum of its own ([aa08c29](https://github.com/this-is-tobi/quorum/commit/aa08c292e9f4503f075e63629dd2265e6da0f981))
* score a bench review, and compute Wilson intervals and exact sign tests ([d4af8df](https://github.com/this-is-tobi/quorum/commit/d4af8df9839291d9bce17b987415a462db8877da))
* seed bench/bugs with real security vulnerabilities ([a5f9f61](https://github.com/this-is-tobi/quorum/commit/a5f9f61ed0768decce7ed7072b65dfb4cc064f79))


### Bug Fixes

* keep a vote request's claim on its two lines, and word the data notice for one block ([358e5c9](https://github.com/this-is-tobi/quorum/commit/358e5c9cc676b227db3e178db7c38e36e24eb598))
* name a changed configuration once when quorum bench refuses to resume a run ([36c7b32](https://github.com/this-is-tobi/quorum/commit/36c7b326fa74ba82505504a4670c513f05f0d369))
* name in the mistune case's note the other advisories its fix closes ([1e703c0](https://github.com/this-is-tobi/quorum/commit/1e703c0e296312714fe0282bea7f4b7c7e1af3ac))
* write nothing when quorum bench is interrupted before its first review starts ([1b9715a](https://github.com/this-is-tobi/quorum/commit/1b9715a784702508b6bff0a2c31c0fcbbdb4d262))


### Dependencies

* **deps:** update gcr.io/distroless/cc-debian13:nonroot docker digest to cb87acc ([f7c052c](https://github.com/this-is-tobi/quorum/commit/f7c052c0bdbc4a1c2bbadb151fc2976b16886296))

## [0.2.0](https://github.com/this-is-tobi/quorum/compare/v0.1.0...v0.2.0) (2026-11-12)


### Features

* build release binaries for linux and macOS, with their checksums ([c06a547](https://github.com/this-is-tobi/quorum/commit/c06a547038f94672882bbfb7b611556ef0fdeb7a))
* publish quorum on npm as @tobi-or-not/quorum, running on Node ([2553408](https://github.com/this-is-tobi/quorum/commit/2553408d96e3c9c7637009bf7808fa2721ecbcbf))
* ship a container image running the compiled binary as a non-root user ([2fd0d6d](https://github.com/this-is-tobi/quorum/commit/2fd0d6d203fbce2f840e797bd4e96d30ba504c34))

## 0.1.0 (2026-11-12)


### Features

* accept claude-code providers in the config schema and the provider builder ([7a854f1](https://github.com/this-is-tobi/quorum/commit/7a854f123b51ba4c2e4187dc9e82cf08a12b8de1))
* add defineConfig and the json schema of the config file ([d23402a](https://github.com/this-is-tobi/quorum/commit/d23402ac29e09bc47c08740b941e1bac9fcaa473))
* add loadConfig and fromConfig, which build a quorum from a config and the environment ([0a5c64a](https://github.com/this-is-tobi/quorum/commit/0a5c64aa41cc63616fe04bc7cf321b2c5a8ba64c))
* add the anthropic adapter ([8d7be64](https://github.com/this-is-tobi/quorum/commit/8d7be644bfdd6a61bf4dd4d1c5c1a3306f2de652))
* add the config schema, strict for a data file and for a code config ([4b28157](https://github.com/this-is-tobi/quorum/commit/4b281570b3581710a0dec4a7c46cdd5bc86f5338))
* add the gemini adapter ([921fc10](https://github.com/this-is-tobi/quorum/commit/921fc10b10025d32f30ee762f129e4174f31fd23))
* add the ollama adapter, failing on a prompt past the context ([6769f2a](https://github.com/this-is-tobi/quorum/commit/6769f2ad1df8c15ccf254b788cd8a92548c23c44))
* add the openai-compatible provider ([c168e79](https://github.com/this-is-tobi/quorum/commit/c168e79ec55f32a1fa67c934ff227ecd117fbcf6))
* add the presets table ([5d5b5ae](https://github.com/this-is-tobi/quorum/commit/5d5b5aeeec676eefdab9815a17f14ff4d84eae7c))
* add the provider port, provider errors and a JSON POST helper ([36dac19](https://github.com/this-is-tobi/quorum/commit/36dac196c2887e387b91d0c1385b809af48caeff))
* add the temporary environment wiring for providers ([57c735f](https://github.com/this-is-tobi/quorum/commit/57c735f82b152ee55341770535d1e461ef6f5194))
* build a provider from a preset or a protocol ([f89cb5c](https://github.com/this-is-tobi/quorum/commit/f89cb5c3d4ea35ad78486fa6db1421c380a49a11))
* build the claude command line and environment, and read its JSON result ([764dc9d](https://github.com/this-is-tobi/quorum/commit/764dc9d52f1c883eb9ef280e762edca28f4fb857))
* check a profile before it runs ([b85d743](https://github.com/this-is-tobi/quorum/commit/b85d743eed9c76431b3bb44e845ab905255fdccd))
* compute confidence from a policy of vote thresholds ([17a4532](https://github.com/this-is-tobi/quorum/commit/17a453201144c7529646b086aeafd404e49391da))
* describe each data block of a request in its system message ([5767e68](https://github.com/this-is-tobi/quorum/commit/5767e68cfaa78fed9d7b79183f52a1b4214537a2))
* fail closed when a provider's context size is unknown ([4597f55](https://github.com/this-is-tobi/quorum/commit/4597f558cab068378f8ff074f51261c3f18d72af))
* find the claude executable for a run, and print claude-code providers ([e70c697](https://github.com/this-is-tobi/quorum/commit/e70c69741019db39d462680d10b604886bfe9124))
* flag hidden characters and text addressed to an ai reviewer ([735992d](https://github.com/this-is-tobi/quorum/commit/735992dd42b45b1bd1fa4f95d45b983ec2261788))
* give findings a stable id and their profile ([c0af388](https://github.com/this-is-tobi/quorum/commit/c0af3887609f599281d5e9b14d37e17a36de37a7))
* initial import of the quorum pipeline ([3bfd9af](https://github.com/this-is-tobi/quorum/commit/3bfd9afe376583edfa33afbec5888ede4d206b68))
* make review run the profile it is given ([fd1ee35](https://github.com/this-is-tobi/quorum/commit/fd1ee35d9eb0a8c92c5d6b71f6b53bf3106f052a))
* parse the flags, exit 130 on an interrupt, and gate only on gating profiles ([2dc4b1d](https://github.com/this-is-tobi/quorum/commit/2dc4b1dd3016a55df0c86aa102857ed1915ba938))
* print every cli line and the json result through the sanitizer ([f391c00](https://github.com/this-is-tobi/quorum/commit/f391c0074b3720509a8a48b2379a3ad35d2d2b33))
* print the resolved config with --print-config, every secret redacted ([b5b36b3](https://github.com/this-is-tobi/quorum/commit/b5b36b35f687a06765c22044523738d1cbe8715b))
* read a named yaml or json config file as plain data ([4dcf045](https://github.com/this-is-tobi/quorum/commit/4dcf0457ef8e76139194e51156d5e7ba3770bc81))
* read a ts or js config, and the prompt files a profile names ([e33f7c4](https://github.com/this-is-tobi/quorum/commit/e33f7c4d7e910b455b6e72b6c7e0fba94dff291e))
* read server errors, content parts and early stops in compatible replies ([5a8446f](https://github.com/this-is-tobi/quorum/commit/5a8446fd6c61823ec5a7d011bae9190a98798fe4))
* read the QUORUM_ variables and their deprecated aliases, and derive the voter ([e09fb2e](https://github.com/this-is-tobi/quorum/commit/e09fb2e14c9d20f7e63ea73934b70b162869b784))
* record a request too large for its model as a gap no flag lifts, and cap the diff ([66c5222](https://github.com/this-is-tobi/quorum/commit/66c522215e3867543fa71d52134f7318dcce7223))
* refuse a request that may not fit the model's context before sending it ([1ac3d1e](https://github.com/this-is-tobi/quorum/commit/1ac3d1e7b08940850ad12288cdc1b7208465c25c))
* render text inert for terminals, ci logs and json ([66abf12](https://github.com/this-is-tobi/quorum/commit/66abf1248733c3702725e893e5f1f0026cf7f30f))
* report advisory flags in meta and events, and hand the sink copies ([827f867](https://github.com/this-is-tobi/quorum/commit/827f867a70b386ab248bf8994a0a3a288c9fe640))
* resolve a config's layers, roles and keys into a frozen resolved config ([a7a05f8](https://github.com/this-is-tobi/quorum/commit/a7a05f887fdd74f321883037488adf45044cadc6))
* resolve the profiles a config runs, from a built-in profile or their own fields ([1df0146](https://github.com/this-is-tobi/quorum/commit/1df01460d9b68407327b6a9ee0c6f502ac543b74))
* review through loadConfig and fromConfig, and never exit 0 without a result ([0a87d24](https://github.com/this-is-tobi/quorum/commit/0a87d2477fe6ea8c87cb45e6707b795fd48c88e0))
* run claude for each request in a fresh directory, with abort and cleanup ([b3f8a44](https://github.com/this-is-tobi/quorum/commit/b3f8a443066e16a977aa0d424531de57aff99466))
* run profiles through createQuorum with typed stages and events ([b0013f9](https://github.com/this-is-tobi/quorum/commit/b0013f94b67923d467b05114656eec48e4084641))
* set a provider's context size in the config and QUORUM_&lt;ROLE&gt;_CONTEXT_TOKENS ([4c33a04](https://github.com/this-is-tobi/quorum/commit/4c33a04347205cdc16e722c53a59369461bda259))
* share auth styles, headers, query, extra body and system placement ([0dec7fb](https://github.com/this-is-tobi/quorum/commit/0dec7fb9a572286ce1b3e4cf0377b4a1cc826cb2))
* stop a review on abort or when its event sink throws ([d99c887](https://github.com/this-is-tobi/quorum/commit/d99c8874f8109c4c72cdbb74533c1d3a590f4096))
* take a profile selection over QUORUM_PROFILES, and warn about unread variables ([20c2709](https://github.com/this-is-tobi/quorum/commit/20c2709261b883a9f0b73e707a0b0b46eaf68298))
* talk to the local Ollama through its native API when no endpoint is set ([0deaf22](https://github.com/this-is-tobi/quorum/commit/0deaf22a844e4e09194f5f46c7ab76db86f04273))


### Bug Fixes

* abort the review the moment a research call fails ([7d1e868](https://github.com/this-is-tobi/quorum/commit/7d1e8689052c044aaac4877e8268faf6fac43312))
* bound concurrent model calls ([e5a62e0](https://github.com/this-is-tobi/quorum/commit/e5a62e0fc6de430ed5635db99b2376db0a36b693))
* bound the depth walk and the values of a config ([7858111](https://github.com/this-is-tobi/quorum/commit/7858111a5962f6b6bfd84d5c19b6efb0fb9b6a9c))
* build each request inside its concurrency slot ([4bb438b](https://github.com/this-is-tobi/quorum/commit/4bb438b846ac931c14061096fa2616e69b133280))
* build the binary so it loads no .env or bunfig.toml from its working directory ([c834643](https://github.com/this-is-tobi/quorum/commit/c8346431344fcfd876f7ce232ad9b9bde6fc74e7))
* capture extraBody once checked, redact header values, refuse non-map headers ([09e7782](https://github.com/this-is-tobi/quorum/commit/09e77827385e412a7843a6fd92ada42761b944d0))
* check a code config's schema inside the guard that hides what it throws ([f2e2147](https://github.com/this-is-tobi/quorum/commit/f2e2147ef3de89c9e1cbe1c622a362b16fe1f818))
* count a request in linear time, from each code point's longest form ([8c503b3](https://github.com/this-is-tobi/quorum/commit/8c503b373f9c4c7709ed9f03fec811ba6d269f9a))
* count each text in its normalized forms, so a normalizing tokenizer stays bounded ([ed52210](https://github.com/this-is-tobi/quorum/commit/ed522104cce35cc89ff0746a16696078aca8b326))
* derive finding evidence from the diff, not from the finder ([bc463e7](https://github.com/this-is-tobi/quorum/commit/bc463e700a9fb7af3aab6ac7ec14a11b33901df4))
* distinct exit codes, no stdin hang, skip empty diffs ([33314d2](https://github.com/this-is-tobi/quorum/commit/33314d20b966c3e6848152d72c2683e949dd233c))
* exit 4 when the review is incomplete ([36a2093](https://github.com/this-is-tobi/quorum/commit/36a2093d8bdb7a6d1836b70d14057c36aab6da63))
* fail a claude run ended by a signal, and keep plugin and body variables from the child ([be65ee9](https://github.com/this-is-tobi/quorum/commit/be65ee936a00a5aa59d9c56a6d0fd6a06f44e72f))
* fail a reply that shows a tool the server ran, and refuse azure's data_sources ([67dcbab](https://github.com/this-is-tobi/quorum/commit/67dcbab1089b1c1629237f28bea1fb20c28705d0))
* fail closed on broken JSON objects and resolve escaped file names ([2395129](https://github.com/this-is-tobi/quorum/commit/2395129df1bb5cac66ff4a2bad6ba74125711129))
* fail on an unserializable request body before sending it ([f1f6865](https://github.com/this-is-tobi/quorum/commit/f1f6865da96ffbd119fb306e41904995ab74dcbb))
* fence untrusted data and give voters the cited file's diff ([ef126fd](https://github.com/this-is-tobi/quorum/commit/ef126fd1a60e782b3bba20b8c9a86ef5cab8b151))
* find every template variable whatever the shared regex state ([ec85b12](https://github.com/this-is-tobi/quorum/commit/ec85b129dccce0d57a8ad9c73ce4fbdf65e01cc2))
* give the claude version check a deadline, and let each waiter abort on its own signal ([862a96d](https://github.com/this-is-tobi/quorum/commit/862a96da2bb07e590d80862aec14dc1d68bbbdbd))
* guard the parser limit, refuse a rule with two shapes and tighten the research details ([a7c502d](https://github.com/this-is-tobi/quorum/commit/a7c502d7c76dab84fbe373d1ab9e8de9352c3cd4))
* harden file lookup, quoted names and broken reply objects ([d3a1ea4](https://github.com/this-is-tobi/quorum/commit/d3a1ea408ef64f81e0a7bf6916d7cba258f22cd5))
* keep a derived voter off a preset's key on another host, and pin every resolution issue ([affd297](https://github.com/this-is-tobi/quorum/commit/affd297238420c1e0398cb8e2c0b3e5e42e8122f))
* keep each code point's count in a fixed table, not a growing map ([3186908](https://github.com/this-is-tobi/quorum/commit/318690848474484b14a040291eddfd549faab9f5))
* keep every hunk of a file repeated in a diff ([3ea9739](https://github.com/this-is-tobi/quorum/commit/3ea9739b61450e9b1a8479be94b478b8be1ab3fe))
* keep file mentions out of the claude child, and require Claude Code 2.1.311 ([e961cb3](https://github.com/this-is-tobi/quorum/commit/e961cb3563a7a40978d1554fee5cbe9af47b42f4))
* keep IDE and claude.ai connectors off in the claude child, and its login free of headers ([79646a7](https://github.com/this-is-tobi/quorum/commit/79646a7c0916739522862d3d93e34f1f358fe119))
* keep numeric and string constraints out of the wire schemas ([bbeea31](https://github.com/this-is-tobi/quorum/commit/bbeea3194977ecc198332c57ea7f198dc5f81d58))
* keep the claude login off a local socket, and the task tools out of the child ([93b6ea6](https://github.com/this-is-tobi/quorum/commit/93b6ea60ad86d30ebab1ef14842e0defdc5bf652))
* keep the cli's error lines total and inert, the last-resort one included ([4e5f0b0](https://github.com/this-is-tobi/quorum/commit/4e5f0b0935509f04120a2621b2fcda0613535adb))
* keep the research key and model off a voter on another endpoint ([5747e6c](https://github.com/this-is-tobi/quorum/commit/5747e6c3a3f637198551b04cbc5c69efe8f08892))
* mark a finding with a nested extra field unreadable and name the position ([d74f32e](https://github.com/this-is-tobi/quorum/commit/d74f32e45804c1a5a858905dd08f22574ac04600))
* match ai-addressed text split by hidden characters, bare fence tags and reordered replies ([5701f31](https://github.com/this-is-tobi/quorum/commit/5701f31b84bf3fb783b125e4b52aa517d1fd67c2))
* name the review input when it is not an object ([452de1d](https://github.com/this-is-tobi/quorum/commit/452de1d8a09bb8837213c5a17fed42d8fea349ec))
* parse model replies strictly and in bounded time ([879656e](https://github.com/this-is-tobi/quorum/commit/879656e9601a39fab8483f2b4adc58d7786e25f4))
* print a record key in an issue path only when it is a safe name, and cap the message ([a99c1b8](https://github.com/this-is-tobi/quorum/commit/a99c1b8aec4aa6e48491bf655bd5557187c20852))
* print the warnings of a failed run, and refuse a relative QUORUM_CONFIG ([93c1939](https://github.com/this-is-tobi/quorum/commit/93c1939f209c60c668e71a83394d8fbb0f8fb0df))
* quote the file name in vote-failed details and scope the incomplete-review wording ([cbb7e9b](https://github.com/this-is-tobi/quorum/commit/cbb7e9b5867a64eb4a7799cae0410ba2be059fd7))
* read a provider spec's own fields once, and compare endpoints without a trailing dot ([4836083](https://github.com/this-is-tobi/quorum/commit/48360836bfb60b972f085929105c899bc667e7a6))
* read each prompt file once, and cap them at 1 MiB in total ([60fdb9d](https://github.com/this-is-tobi/quorum/commit/60fdb9d82606e5cca0a27d2192cd52fab8cbfdc3))
* read only own fields where a provider's key, auth and endpoint are chosen ([d00429f](https://github.com/this-is-tobi/quorum/commit/d00429f2b0d4111cf84b2c2eb906e23547e27536))
* read only the first fifty listed findings and refuse an extra top-level key ([cbd2ac0](https://github.com/this-is-tobi/quorum/commit/cbd2ac04301e4b718520e83b12c53808e86a4c10))
* recognise a too-large refusal by its kind, and close three configuration gaps ([bb0012c](https://github.com/this-is-tobi/quorum/commit/bb0012cb6d05d5b900051a54e0880967be78efb8))
* redact a key that a server echoes with unicode escapes ([8ad3270](https://github.com/this-is-tobi/quorum/commit/8ad32704d43bf211729ab2aa6ee4a58bb811af12))
* redact an escaped echo in the same pass as the values it overlaps ([79854c9](https://github.com/this-is-tobi/quorum/commit/79854c992f01caa04c85ad687a53c20cc725a43d))
* redact at most 64 KiB of a quoted text, and keep a key out of the query ([b50f0d8](https://github.com/this-is-tobi/quorum/commit/b50f0d88f2f6eb66da36d8dce1ab8152430fd9e9))
* redact cloud and refresh credentials from claude errors, and read a cut reply as truncated ([617db63](https://github.com/this-is-tobi/quorum/commit/617db639deecbbdf2e10de39e5d486000c72f737))
* redact covered text once, and header values as fetch sends them ([8404b90](https://github.com/this-is-tobi/quorum/commit/8404b90b89970a22df06d3e50c1d00b7e6a264ad))
* redact every credential the claude child holds, and stop its whole process group ([020f732](https://github.com/this-is-tobi/quorum/commit/020f7320ee7879f4bfd51851125eb74be9fa1401))
* refuse a base URL without a host ([5e227f4](https://github.com/this-is-tobi/quorum/commit/5e227f4c92142839d5b595eb71fc0a655968d9f0))
* refuse a Gemini generationConfig that is no object ([f5a99d4](https://github.com/this-is-tobi/quorum/commit/f5a99d42f97d3fcaa9c6ece264e4e13a72d20cf6))
* refuse a model id that is not visible ascii, and a tool model at a preset's origin ([ccede48](https://github.com/this-is-tobi/quorum/commit/ccede48ee57697de99b893954e5df563aedfee8a))
* refuse a profile or lens id that is not a string ([1965eb7](https://github.com/this-is-tobi/quorum/commit/1965eb72361a4488978737509d66dfe593ff9622))
* refuse an extraBody that sets the reply limit, or an Ollama options that is no object ([deef177](https://github.com/this-is-tobi/quorum/commit/deef1779aa3f4577283ea4a18ccb97f36e31189d))
* refuse body fields that offer a model a tool, in any spelling ([c5f4d9a](https://github.com/this-is-tobi/quorum/commit/c5f4d9ac1c0c76dcbc20ed5b8d1e5c89c930e0dc))
* refuse redirects, oversized replies and credentials in a base url ([85eac67](https://github.com/this-is-tobi/quorum/commit/85eac676b30be8859064955027250fffc64b68a4))
* refuse text that reads like JSON syntax after the reply object ([a812fcb](https://github.com/this-is-tobi/quorum/commit/a812fcba1b7fa9fbbdc5b9d15d2b40902faad60e))
* report a kept finding whose failed vote could have raised it as incomplete ([2b37721](https://github.com/this-is-tobi/quorum/commit/2b37721c3215aa6c59058d1033cdc9cc95c5bc2a))
* report a malformed profile as configuration issues, not a type error ([f5e2588](https://github.com/this-is-tobi/quorum/commit/f5e2588c207cc0134930e22e005c5a770e987560))
* report a voter's unusable base URL before its missing model ([6e6ec82](https://github.com/this-is-tobi/quorum/commit/6e6ec821cdf224710bc90fcecd42981e5aef1227))
* report invalid policy rules as issues and never resolve a threshold of zero ([aa8c77b](https://github.com/this-is-tobi/quorum/commit/aa8c77b8a52edae4cfdf9f4e89a2e64098f4ee8d))
* report unreviewed findings and incomplete research instead of a clean result ([9f41c7f](https://github.com/this-is-tobi/quorum/commit/9f41c7fa1feb1b59fb2588f062934cb15dc98c06))
* send shift false, so ollama stops at a full context instead of dropping the prompt ([9e2e552](https://github.com/this-is-tobi/quorum/commit/9e2e5529f1b91665d407a00ac1dd37a428323c91))
* settle a claude call whose pipes outlive the child, and stop live claude groups on exit ([90c9da9](https://github.com/this-is-tobi/quorum/commit/90c9da95850028d768bfab8da7a59bf351545452))
* snapshot a code config's provider objects inside the guard that hides what they throw ([44d0ffc](https://github.com/this-is-tobi/quorum/commit/44d0ffccee3137363249b370fae7fae8b9455f44))
* snapshot a provider object inside the schema, so nothing reads it after the guard ([84f0298](https://github.com/this-is-tobi/quorum/commit/84f029822a1e1cc6ce771bb070fb7d124131b4ef))
* split diffs in linear time and locate findings in hunks ([975d4dd](https://github.com/this-is-tobi/quorum/commit/975d4ddd85f3b9e8512607d9e9bfd135a20c59e7))
* tighten the bare-wrapper span and report where trailing JSON syntax starts ([c2f5b61](https://github.com/this-is-tobi/quorum/commit/c2f5b619eb71f443738c4c4f4658aac29d035da9))
* validate model replies and fail closed on malformed research output ([343fac0](https://github.com/this-is-tobi/quorum/commit/343fac0cab2a9a642832a83548fb337018f8da75))


### Code Refactoring

* build every hidden-character check from one class ([0f0d205](https://github.com/this-is-tobi/quorum/commit/0f0d2052846a313d59b7c6e26697ec6231984d8d))
* hold the security review in a profile ([19c59d7](https://github.com/this-is-tobi/quorum/commit/19c59d7973b4fc43645f923ca193c989d395260d))
* keep only distinct labels while reading hidden characters ([182ece7](https://github.com/this-is-tobi/quorum/commit/182ece7aaf5c7f5ff6a19865f247a6ea9ddc666c))
* name the wiring's origin helper apart from the providers' one ([bc4542b](https://github.com/this-is-tobi/quorum/commit/bc4542bf1fca0add88e0de8bbb41ca2bb8cb945f))
* one name for the claude command variable, and one claude-code predicate ([2ab80de](https://github.com/this-is-tobi/quorum/commit/2ab80de5d2713df273ee0f9b1dd66b6ce1baa84b))
* one stub for both chat wires, and one test of a research preset or protocol ([6c3fcb7](https://github.com/this-is-tobi/quorum/commit/6c3fcb7fe92537a250a5997bc16108670cfb9bbe))
* run the cli and runQuorum through createQuorum ([6c325f7](https://github.com/this-is-tobi/quorum/commit/6c325f74214764129c5a0f35a77c4de2c9ae45af))
* run the pipeline on providers and delete the client ([68adc8e](https://github.com/this-is-tobi/quorum/commit/68adc8eb94bad65be877329666c9b19c16382509))
* share the setup of the http adapters, and lower-case their fixed headers once ([2099f62](https://github.com/this-is-tobi/quorum/commit/2099f623b1b7bef16a60487d35e081cc4e6df302))


### Dependencies

* hold the config layer to its globals, and name the node versions that strip types ([6a8916e](https://github.com/this-is-tobi/quorum/commit/6a8916e395b9aede8e2316b42c1ce9bbb267b86d))

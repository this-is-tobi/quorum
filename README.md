# Quorum :ballot_box:

**Quorum** reviews a diff with several model calls instead of one. A model, the finder, proposes candidate findings, and a panel of voters blind to each other, one per lens, judges each one. Whether a finding is kept, and at what confidence, is computed in code from the split of their votes, never reported by a model. The default profile reviews security, and the advisory profiles, `code-review`, `best-practices`, `performance`, `access-control`, `ci-workflows` and `llm-apps`, review for functional defects, missing practices, cost patterns, broken access control, CI workflows an outsider can abuse and what a language model can be made to do, each through a model you point it at: over four HTTP protocols (Ollama's native API, OpenAI-compatible `/chat/completions`, the Anthropic Messages API and the Gemini API), with presets for the common vendors, local or hosted, or through your installed Claude Code CLI.

Quorum is pre-release (`0.x`): the API may change. It assists a reviewer; it does not replace human review of untrusted changes.

## Install

```bash
npm install -g @tobi-or-not/quorum   # the quorum command, which runs on Node
```

It needs Node `^22.18.0 || >=23.6.0`. Each release also carries a standalone binary for Linux and macOS, on x64 and arm64, that needs neither Node nor Bun:

```bash
gh release download --repo this-is-tobi/quorum --pattern 'quorum-linux-x64' --pattern SHA256SUMS   # or linux-arm64, darwin-x64, darwin-arm64
```

Or run the image, which holds a binary compiled the same way, from the same commit, and runs as a non-root user. Inside it `localhost` is the container, so name the endpoint. On Docker Desktop a server on your machine is `host.docker.internal`; on Linux add `--add-host=host.docker.internal:host-gateway` ([Installation](./docs/10-getting-started/10-installation.md#a-container-image) has the rest):

```bash
docker run --rm -i \
  -e QUORUM_RESEARCH_PROTOCOL=ollama -e QUORUM_RESEARCH_BASE_URL=http://host.docker.internal:11434 \
  -e QUORUM_RESEARCH_MODEL=qwen3.6:27b -e QUORUM_RESEARCH_CONTEXT_TOKENS=32768 \
  ghcr.io/this-is-tobi/quorum:<version> < my.diff > result.json
```

To build it from a clone instead, with Bun 1.3.0 or newer:

```bash
git clone https://github.com/this-is-tobi/quorum.git && cd quorum
bun install
bun run compile                                      # a standalone binary in ./bin/quorum
install -m 0755 ./bin/quorum /usr/local/bin/quorum   # on your $PATH
```

[Installation](./docs/10-getting-started/10-installation.md) has the prerequisites, checking the npm package's provenance, checking a release binary against its checksums and its attestation, running the image with a config file, a key and a model on the host and checking its attestation, why the installed command runs on Node and not on Bun, running it from the clone without the binary, and a check that it works without a model.

## Try it

```bash
export QUORUM_RESEARCH_MODEL=qwen3.6:27b      # a model your local Ollama serves
export QUORUM_RESEARCH_CONTEXT_TOKENS=32768   # its context window, in tokens
quorum ./my.diff > result.json                # review a diff file
git diff origin/main...HEAD | quorum > result.json   # or what your branch changes
quorum --range origin/main...HEAD > result.json   # what your branch changes, git run by quorum
```

`QUORUM_RESEARCH_CONTEXT_TOKENS` is the model's context window in tokens, which quorum checks every request against, and without it the run exits `2` with a message that names it. With no provider configured and no base URL, preset or protocol variable, quorum talks to the Ollama on this machine through its native API, `http://localhost:11434`, which Ollama listens on, on `127.0.0.1`, by default. That API takes `num_ctx`, `truncate: false` and `shift: false`, so quorum tells the server the context size and the server refuses an overflow, where Ollama's OpenAI-compatible `/v1` would cut the prompt in silence. Refusing needs Ollama 0.12.6 or later: an older server ignores `truncate` and `shift`. A base URL variable set on its own means an OpenAI-compatible server, as before. Keep the number at most what `ollama show <model>` reports for the model, since Ollama clamps a larger `num_ctx` to it, and read the context a running model loaded in the `CONTEXT` column of `ollama ps`.

To review through your installed Claude Code CLI instead, run `claude` headless and isolated for each request:

```bash
export QUORUM_RESEARCH_PROTOCOL=claude-code     # your installed Claude Code CLI, found on PATH
export QUORUM_RESEARCH_MODEL=sonnet             # an alias, or a model id, that `claude --model` takes
export QUORUM_RESEARCH_CONTEXT_TOKENS=1000000   # its context window, in tokens
quorum ./my.diff > result.json
```

Requires Claude Code 2.1.311 or newer. [`claudeCode`](./docs/20-using/30-providers.md#claudecode) has the command line, the isolation and the auth modes, and [Claude Code](./docs/20-using/20-configuration.md#claude-code) the setup, in CI too.

A scan job's reports can ride along: `--sarif [<profile>=]<path>` and `--sonarqube [<profile>=]<path>` name a SARIF log or a saved SonarQube response, which quorum reads as data and never runs, and the issues they list on the change are judged by the profile's panel like any finding: [Scanner reports](./docs/20-using/85-scanner-reports.md). `--lcov <path>` names an lcov tracefile a test run wrote, whose test coverage of the lines the change adds goes to the `best-practices` profile, which reads it, and to its `absent` lens alone: [Test coverage](./docs/20-using/87-test-coverage.md).

The report goes to stdout: the text report on a terminal, the JSON result on a pipe or a file, or the format `-f` names. The exit code says what to do with it: `0` for a complete review in which no gating profile kept a finding at or above its fail-on level, `high` by default, `1` when one did, complete or not, `2` for a usage or configuration error, `3` when no research call answered, `4` when a gating profile's review is incomplete otherwise, and `130` when the run was interrupted. [Quick start](./docs/10-getting-started/20-quickstart.md) walks one review through, and [Start here](./docs/01-readme.md) lays out four tracks: review a diff, use it from code or review something else, know what it protects against, and measure configurations.

## Documentation

**Website:** <https://this-is-tobi.com/quorum/introduction>

**Table of Contents** *- md sources*:

*Getting started*
- [Installation](./docs/10-getting-started/10-installation.md) *- Node and the npm package, a release binary, the container image, or Bun and the clone, a standalone binary on your `$PATH`, and a check that it works without a model*
- [Quick start](./docs/10-getting-started/20-quickstart.md) *- Point it at a model, review a diff, and read the progress, the result and the exit code*

*Using it*
- [The CLI](./docs/20-using/10-cli.md) *- The invocation, stdout and stderr, every exit code and its causes, and gating a CI job on them*
- [Sources](./docs/20-using/15-sources.md) *- A diff file or stdin, a range of commits, the local changes or the files at a commit, and how quorum runs git*
- [Configuration](./docs/20-using/20-configuration.md) *- The config file and its trust model in CI, the `QUORUM_*` variables and the voter's fallback, the context size each provider states, running Claude Code, the keys, `--print-config`, and the errors a bad setting causes*
- [Providers](./docs/20-using/30-providers.md) *- The provider port, the shipped adapters and their options, Claude Code run isolated as a provider, the presets, `ProviderError`, and writing a provider of your own*
- [Profiles](./docs/20-using/40-profiles.md) *- The security, code-review, best-practices, performance, access-control, ci-workflows and llm-apps profiles, writing your own, several in one review, gating and guidelines*
- [Rules and guidelines](./docs/20-using/45-rules-and-guidelines.md) *- Guidelines and do-not-report text as files of a config, what each request carries of them, the caps, the cleaner and the cost*
- [Lenses and policy](./docs/20-using/50-lenses-and-policy.md) *- The panel's questions, the rules that turn kept votes into a confidence, failed votes, and what a level means*
- [Prompts](./docs/20-using/60-prompts.md) *- The layout of every request, the templates and their variables, the notices, and what is not configurable*
- [Benchmarks](./docs/20-using/70-bench.md) *- quorum bench: measure configurations on a suite of real bugs, or of findings with known answers judged by the panel alone, write a suite, resume a run, and read the report and its intervals*
- [Reports for GitHub](./docs/20-using/80-reports.md) *- The summary, the payload `quorum post` posts and SARIF, each from the public view, quorum report and a GitHub workflow*
- [Scanner reports](./docs/20-using/85-scanner-reports.md) *- The SARIF logs and SonarQube responses a scan job wrote, read as data: the flags, the paths, what the panel sees, and the gaps*
- [Test coverage](./docs/20-using/87-test-coverage.md) *- The lcov tracefile a test run wrote: what each changed line's state is, who receives it, and what a coverage report can never say*
- [Related code](./docs/20-using/88-related-code.md) *- The code of the repository outside the diff that a finding's cited row names: what is read and why it is off by default, the commit it is read at, the files never read, the bounds, and what it cannot do*
- [The MCP server](./docs/20-using/90-mcp.md) *- quorum mcp: the review tool an agent such as Claude Code calls, its gates, its limits and what it returns*

*Security*
- [Threat model](./docs/30-security/10-threat-model.md) *- The attacker, the assets, the residual risk stated plainly, the controls in place, and what the panel's independence is worth*
- [Output handling](./docs/30-security/30-output-handling.md) *- What the CLI writes and how it is made inert, the advisory flags, printing a review yourself, and the vectors a port of the display is tested against*
- [Measurement](./docs/30-security/40-measurement.md) *- The injection corpus, what each outcome of an attack means, the baseline to come, and the residual risk*

*Recipes*
- [Local models](./docs/90-recipes/10-local-models.md) *- Ollama, vLLM and llama.cpp: the window each gives a request, choosing a model, and what reasoning mode does to a request*
- [Claude Code](./docs/90-recipes/20-claude-code.md) *- The MCP server, the /quorum-review skill and a hook that reviews a commit before Claude makes it*
- [Git hooks](./docs/90-recipes/30-git-hooks.md) *- A pre-commit hook on the staged changes and a pre-push hook on each pushed range*

*Reference*
- [Glossary](./docs/95-reference/10-glossary.md) *- The words these pages use in one particular way, and the acronyms they assume*
- [The JSON result](./docs/95-reference/20-json-result.md) *- Every field of a result in the order it is written, the incomplete reasons, and an example*
- [Library API](./docs/95-reference/30-library-api.md) *- `createQuorum`, its ports, the events, abort, the errors and every export*
- [Architecture](./docs/95-reference/40-architecture.md) *- The modules, the dependency rule, the stages of a review, and how the suite runs*
- [The Action's payload](./docs/95-reference/50-action-payload.md) *- The document quorum post posts: the commit, the conclusion, the summary and the line comments*
- [The contract files](./docs/95-reference/60-contracts.md) *- The JSON Schemas of a config, a result and its public view, a progress line and a panel suite, the inert-text vectors, what the schemas leave to code, and how a release attaches the files*

## License

quorum is released under the [Apache License 2.0](./LICENSE).

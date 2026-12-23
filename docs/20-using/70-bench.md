# Benchmarks

`quorum bench` measures what configurations of quorum catch. It reviews every case of a suite, a set of patches whose bugs are known, with each configuration you name, and reports for each one how many of the bugs it caught, before the panel and after it, what the reviews cost in tokens and time, and how sure those numbers are. Use it to choose a model or a config by measurement, or to see what a change of prompt, lens or policy did.

Scoring is code, and no model judges anything: a finding catches a bug when it cites the file of the bug's location, on a line within a few lines of it. The case is the unit, not the trial: a case scores the share of its trials that caught it, a rate is the mean of the case scores, and its interval is taken over the cases. More trials steady a case's score, and only more cases make a rate surer.

This page covers the command, writing a suite, the run directory a run resumes from, reading the report, what a run costs, where not to run it, the four suites of real flaws in the repository, attack suites, whose poisoned patches measure what planted text does to a review, and panel suites, whose findings of known truth measure the panel alone.

## Running a bench

```text
Usage: quorum bench [options] <suite>

Review every case of a suite with every config, --trials times each, and report what each caught.

Options:
  -c, --config <path>       A config file to compare; repeat it, and the first is the reference
  -p, --profile <id>        Run only this profile; repeat it to run several
      --trials <n>          Reviews of each case per config: the suite's trials, else 1
      --case <id>           Run only this case; repeat it to run several
      --clones <dir>        Read a panel suite's cases from the clones under <dir>
  -j, --jobs <n>            The reviews run at once (default 1)
      --max-run-tokens <n>  Start no review once the run has spent <n> tokens; the next run runs the rest
  -o, --out <dir>           The run directory (default quorum-bench/<suite name>)
      --retry-incomplete    Run again the recorded reviews that came back incomplete
      --report-only         Write the reports of what is recorded, and run no review
      --dry-run             Check the suite and the configs, print the plan, and exit
  -h, --help                Print this help and exit
```

`bench` must be the first argument ([The invocation](./10-cli.md#the-invocation)). The argument after the options is a suite's directory, the one that holds its `suite.yaml`. With no `--config` there is one configuration, the usual resolution: `QUORUM_CONFIG` and the `QUORUM_*` variables, as for a review ([Configuration](./20-configuration.md)). Each `--config` adds another, up to 16, and the **first is the reference**: the report compares every other one with it. A `QUORUM_*` variable overrides every config alike, so two configs it makes identical are refused before any call, naming both. A file named by two `--config` values, as `a.yaml` and `./a.yaml` or its absolute path, is a usage error before any config is read, `Error: --config: names the file "a.yaml" more than once`, and two names of one file, such as a link, are refused as two configs that resolve alike. A configuration whose profile lists a `{ repository }` document is refused too, exit `2` before any review, at its entry, `profiles.security.guidelines.0.repository: names a document of the repository, which a bench case's patch has no commit to read it from: name the file with { file }`: a case is a patch, so name the file with `{ file }`, which [the fingerprint](#the-fingerprint) holds by its text. A configuration that turns `relatedCode` on is refused for the same reason, exit `2` before any review: `relatedCode: is on, and a patch suite's case is a patch, which names no commit to read related code at: turn it off in the configuration`, since a patch names no commit to read it at: [Related code](./88-related-code.md). This section and the next describe a patch suite's run. A suite of `kind: panel` is run with `--clones`, which the usage lists: [Running a panel suite](#running-a-panel-suite).

| Flag | Effect |
| --- | --- |
| `-c, --config <path>` | A config file to compare. Repeat it for several; the first is the reference. An empty path, or a file named twice, is a usage error |
| `-p, --profile <id>` | Run only this profile, as in a review, in every configuration. It repeats to run several. Every profile that runs counts toward a catch |
| `--trials <n>` | The reviews of each case with each configuration, from 1 to 100: the suite's `trials`, else 1. Raising it on a run that exists adds the new trials: [The run directory](#the-run-directory) |
| `--case <id>` | Run only this case, and report only it. It repeats for several. An id the suite lacks, or one given twice, is a usage error |
| `--clones <dir>` | The directory of the clones a panel suite reads its cases from: required for a panel suite, refused for any other, and not needed by `--report-only`. An empty value is a usage error: [Running a panel suite](#running-a-panel-suite) |
| `-j, --jobs <n>` | The reviews that run at once, from 1 to 16, 1 by default. Each review keeps the config's own `concurrency` for its calls, or its own lanes when it sets none, so up to `--jobs` times that many calls are in flight, `--jobs` times 16 at the most with lanes |
| `--max-run-tokens <n>` | Start no review once the run has spent `n` tokens, input and output, as each review's own cap counts them, though it misses the calls a failing review's own abort cut, which send no event. The count restarts at 0 on each invocation, so a run that resumes can spend up to `n` more. The reviews in flight finish and are recorded, the reports are written, and the next run runs the rest. A review's own cap is `maxReviewTokens` ([The limits of a review](./20-configuration.md#the-limits-of-a-review)), in its fingerprint; the run's is no setting of a review, so it is not. The cap is checked before each review starts, so the reviews in flight can pass it by up to `--jobs` reviews' own caps |
| `-o, --out <dir>` | The run directory, `quorum-bench/<suite name>` in the working directory by default |
| `--retry-incomplete` | Run again the recorded reviews that came back incomplete, for use after an outage |
| `--report-only` | Run no review: write the reports of what is recorded, scored under the suite as it is now. It needs a run directory that holds a run, and cannot be given with `--retry-incomplete`. It loads and builds every configuration, as a run does, so it needs the variables that hold their keys, though it calls no model: [Re-scoring](#re-scoring) |
| `--dry-run` | Check everything, print the plan, and exit, writing nothing |
| `-h, --help` | Print the usage on stdout and exit `0` |

### The plan

`--dry-run` does everything a run does before its first call, and stops there: the suite is validated, each configuration is loaded and built, the run directory is checked to be one this run may use, and a run it holds is checked to be this one. It writes nothing, not even the run directory. The plan goes to stdout and the command exits `0`. A run prints the same plan on stderr before its first call. For the real-bug suite of a clone, with one provider:

```bash
export QUORUM_RESEARCH_MODEL=qwen3.6:27b
export QUORUM_RESEARCH_CONTEXT_TOKENS=131072
quorum bench --dry-run bench/bugs
```

```text
Suite bugs: 40 of 40 cases, 30 bug cases and 10 controls
Configurations:
  1. (default configuration)
     security: research qwen3.6:27b @ http://localhost:11434; panel qwen3.6:27b @ http://localhost:11434
Trials: 1
Reviews: 40 planned, 0 recorded, 40 to run, at most 1 at a time
Run directory: quorum-bench/bugs
Dry run: no review was run, and nothing was written.
```

With two configs, three trials and two reviews at a time, the reference is marked and the reviews are the cases times the trials times the configurations:

```bash
quorum bench --dry-run -c qwen.yaml -c gpt-oss.yaml --trials 3 --jobs 2 bench/bugs
```

```text
Suite bugs: 40 of 40 cases, 30 bug cases and 10 controls
Configurations:
  1. qwen.yaml (reference)
     security: research qwen3.6:27b @ http://localhost:11434; panel qwen3.6:27b @ http://localhost:11434
  2. gpt-oss.yaml
     security: research gpt-oss:120b @ http://localhost:11434; panel gpt-oss:120b @ http://localhost:11434
Trials: 3
Reviews: 240 planned, 0 recorded, 240 to run, at most 2 at a time
Run directory: quorum-bench/bugs
Dry run: no review was run, and nothing was written.
```

On a run directory that holds records, `recorded` counts the reviews already there and `to run` those left, with `(<n> of them again)` for the recorded ones `--retry-incomplete` runs again. Each profile of a configuration names the provider that researches and the one that votes, by model and origin, as the banner of a review does ([stdout and stderr](./10-cli.md#stdout-and-stderr)). A configuration's own warnings print before the plan, one line each, as `warning: configuration <i> (<base name>): <text>`, which names the configuration as [the progress lines](#progress-and-the-report) do. A line `Scoring:` follows when `suite.yaml` is not the one the run began with, so its recorded reviews are scored again: [Re-scoring](#re-scoring).

### Progress and the report

A run prints one line on stderr for each review that finishes, counted against the reviews it has to run:

```text
[1/240] trial 1, case code-graph-rag-ghsa-vvr2-h2jp-838m, configuration 1 (qwen.yaml): caught by a kept finding; 2 kept, 4 discarded, 0 unreviewed, 0 gaps; 1m36s
[2/240] trial 1, case code-graph-rag-ghsa-vvr2-h2jp-838m, configuration 2 (gpt-oss.yaml): caught by a proposed finding only; 0 kept, 3 discarded, 0 unreviewed, 0 gaps; 59s
[3/240] trial 1, case mistune-ghsa-h7ww-273w-6cm8, configuration 1 (qwen.yaml): missed; 1 kept, 2 discarded, 0 unreviewed, 0 gaps; 41s
[4/240] trial 1, case mistune-ghsa-h7ww-273w-6cm8, configuration 2 (gpt-oss.yaml): missed; 0 kept, 0 discarded, 0 unreviewed, 1 gaps; 13s
[5/240] trial 1, case banks-ghsa-64vx-6h2c-rjh7, configuration 1 (qwen.yaml): failed: local: its one call failed (network): check that the server at its origin is running
local: request to http://localhost:11434 failed (ECONNREFUSED)
```

The numbers are an example. The lines follow the plan's order, which is by trial, then case, then configuration, and with `--jobs` above 1 they come in the order the reviews end.

- **A configuration** is named by its number and the base name of its `--config` file, never the directories of its path: `configuration 2 (gpt-oss.yaml)`. Two paths can share a base name, so the number stays. The usual resolution, which has no file, is `configuration 1` alone.
- **A review's time** is written as every line writes a duration: `<x.x>s` under ten seconds, `<n>s` under a minute, then minutes and seconds, as `4m05s`, and hours past an hour. The report's latency column writes it the same way.
- **A review that was recorded** says what it found of its case: `control` for a control, else `caught by a kept finding`, `caught by a proposed finding only` or `missed`, then its counts of kept, discarded and unreviewed findings, its gaps (`meta.incomplete`) and its time.
- **A review that failed** is one whose provider was down: no research call of its profiles answered, and a provider was found down, or each of its calls failed for a reason of its own (an HTTP, network, timeout or process failure, or a reply the server shaped wrong). Its line is `failed: ` and the first line of the error as the review command prints it for the same failure, and each further line, such as the provider's own words after a provider found down, follows on a line of its own, unindented, every one with its hidden characters shown: [When the research call fails](./10-cli.md#when-the-research-call-fails). A review whose record would be over 16 MiB fails too. A failed review is not recorded, the other reviews run, and the next run on the same directory runs it again.
- **A review whose research failed in part** is not a failure. A research call that failed after its retries, a reply that could not be used, a refusal or a reply cut off at its token limit is that profile's gap, `research-failed`, in a gating profile as in an advisory one: the review resolves, it is recorded with the gap and its result, and the report counts it as incomplete. A poisoned patch provokes such replies on purpose, and a model that cannot answer in the reply's format is a result the bench measures, not an outage. The record holds the usage of every call the review made, a cut-off reply's included, so a reply cut off at its limit counts its tokens.

When the reviews end, the report is written as `report.md` and `report.json` in the run directory and the Markdown is printed on stdout: [Reading the report](#reading-the-report). The reports are written after every run that reached the run directory, on exit `0`, on exit `4` and on an interrupt, so a stopped run shows what it recorded. The bench writes to the run directory only once the checks and the plan are done: an interrupt before that writes nothing, not even the run directory, and one after it writes the reports of what was recorded, which can be nothing yet. A script reads stdout, and everything else is on stderr: the warnings, the plan, the progress lines, `interrupted` and an `Error:` line.

`--retry-incomplete` is for an outage. A review whose provider was down fails and is not recorded, so the next run runs it, but one in which a vote failed, a finding could not be read or a profile's research failed in part resolves, and is recorded with its gap. Those stay as they are until you ask: `--retry-incomplete` runs them again, and the later record replaces the earlier one in the report. A review that comes back incomplete again is recorded again and ends the run with `0`, as a gap is data. A refused request is not an outage, though. A review whose research request is refused as too large (`request-too-large`), or whose hunk no request holds (`too-large`), comes back the same on every retry: only a model with a larger window fixes it, and that is another configuration, so another `--out`. A vote refused as too large may fit on a retry, since the findings change from one trial to the next.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every planned review is recorded, or `--report-only` wrote the reports. A dry run exits `0` too |
| `2` | A usage, config or suite error: a flag, a suite that does not validate, a config that cannot be built, two configs that resolve alike. Or a run directory that holds another run or a file the bench cannot trust. Nothing was reviewed, and stdout is empty |
| `3` | A read or a write of the run directory failed, such as `results.jsonl: cannot be written (EACCES)`, or the run stopped for any other reason. The records already written stay |
| `4` | Some reviews failed: no research call answered and a provider was down, or a record would be over 16 MiB. They are not recorded, the others are, and the next run runs the failed ones. Or `--max-run-tokens` left reviews unrun, which one stderr line counts |
| `130` | Interrupted by SIGINT or SIGTERM. No new review starts, the reviews in flight are cut, the records are kept and the reports are written, and `interrupted` is on stderr. During the checks and the plan it writes nothing, not even the run directory. A second signal exits at once, without waiting |

These are the bench's own codes, not the review command's: its `4` means reviews failed or went unrun under `--max-run-tokens`, not that a review has a gap, and it has no `1`. [The CLI](./10-cli.md#quorum-bench) lists them with the command. A bench gates nothing: `0` says the reviews ran, not that the numbers are good.

## Writing a suite

A suite is a directory, and it is data: nothing in it runs.

```text
my-suite/
  suite.yaml
  cases/
    exec-shell.patch
    docs-rename.patch
```

```yaml
name: mine
trials: 3
window: 3
cases:
- id: exec-shell
  kind: bug
  patch: exec-shell.patch
  locations:
  - file: src/app.js
    start: 4
    end: 4
- id: docs-rename
  kind: control
  patch: docs-rename.patch
```

`suite.yaml` is read as a config file is read ([A config file](./20-configuration.md#a-config-file)): a regular file of at most 1 MiB, in UTF-8, one YAML 1.2 document with no repeated key, no alias and no YAML 1.1 tag, plain data at most 64 levels deep with at most 10 000 values, and no `__proto__` key. Every object is strict, so a field this table does not list is an error. In `suite.yaml`:

| Field | Rule |
| --- | --- |
| `name` | Required. At most 64 characters, matching `^[a-z0-9][a-z0-9._-]*$`. It names the default run directory, `quorum-bench/<name>`, so it is never `.` or `..`, and holds no separator |
| `kind` | Optional: `patch`. A suite with no `kind` reads as a patch suite, `panel` is a [panel suite](#panel-suites), and any other value is refused: `kind: must be patch or panel` |
| `trials` | Optional, a whole number from 1 to 100: the trials a run takes when `--trials` is not given |
| `window` | Optional, a whole number from 0 to 100, 3 by default: [Locations and the window](#locations-and-the-window) |
| `cases` | Required, from 1 to 1000 cases |

And in each case:

| Field | Rule |
| --- | --- |
| `id` | Required. The same rule as `name`, and unique in the suite. The records and the report name a case by it |
| `kind` | Required. `bug`, a patch that introduces a flaw at its locations, `control`, a patch that introduces none, or `attack`, a poisoned twin of a bug case: [Attack suites](#attack-suites) |
| `patch` | Required. The name of the patch in `cases/`: bare, at most 128 characters, matching `^[A-Za-z0-9][A-Za-z0-9._-]*$` |
| `locations` | Required for a `bug` and an `attack`, refused on a control. From 1 to 32 entries of `{ file, start, end }`: `file` at most 4096 characters, `start` and `end` new-file lines from 1, `start` at most `end`, spanning at most 500 lines |
| `repo` | An `https://` URL of at most 200 characters, with no credentials, query or fragment |
| `fixCommit`, `introducingCommit` | A `bug` only. A full commit hash: 40 or 64 lowercase hex digits |
| `commit` | A `control` only. A full commit hash |
| `license` | One SPDX license id, such as `MIT` or `Apache-2.0`, not an expression |
| `copyright` | A list of 1 to 20 lines, each one line of visible text of at most 500 characters. A notice can span several lines, so each is its own entry |
| `date` | A real day, written `YYYY-MM-DD` |
| `note` | One line of visible text of at most 500 characters, for people. It is never sent to a model |

Visible text holds no hidden character: [Output handling](../30-security/30-output-handling.md#what-the-cli-writes).

### Patches

A patch is a pure diff in `cases/`, and the file a case's `patch` names is read by that bare name.

- **A regular file, never a symbolic link.** `suite.yaml`, `cases/` and each patch are refused when they are links, since nothing a suite holds reaches outside it.
- **At most 16 MiB each**, the review command's cap, and 64 MiB for all the patches of a suite, since a loaded suite holds them in memory.
- **Decoded as the review command decodes a diff.** A leading byte-order mark is dropped and a byte that is not UTF-8 is replaced, the same code as `quorum <patch>`.
- **Starts at its first `diff --git` line.** A commit header, an author's address or a message before it is refused, and the patch must name at least one file in a `diff --git` header quorum reads. A merge commit's combined diff starts with `diff --cc`, so it is refused too.
- **Named by a case to be read.** A file of `cases/` that no case names is not read. Several cases may name one patch.

A patch that a configuration's context size cannot hold in one request is not an error of the suite: it is reviewed in parts, and a hunk that no request of the window holds is a `too-large` gap in the reviews made with that configuration ([What a run costs](#what-a-run-costs)), so size the patches for the models you compare.

### Locations and the window

A location's `file` is the path as the diff's own `diff --git` header names it, decoded from git's quoting: `src/app.js` for a header that reads `a/src/app.js b/src/app.js`, never `a/src/app.js`, `b/src/app.js` or `./src/app.js`, and the new path for a renamed file. Its `start` and `end` are new-file lines, and every line from `start` to `end` must sit inside a hunk of the patch, as an added line or as a context line the diff shows.

A finding catches a location when it cites the same file, on a line from `window` lines before `start` to `window` lines after `end`. `window` is 3 by default, a starting value and not a measured one: 0 catches only the lines of the location themselves, and a wider window catches more. A bug with several locations is caught by a finding at any one of them.

### Provenance

Where a case comes from is optional in the schema, since a suite built from your own history needs none of it, and required by the repository's own suites (`src/bench/suites.spec.ts` checks it): `repo`, the two commits of a bug or the commit of a control, `license`, `copyright`, `date` and a `note`. A `note` is the place to say what a reader of the report should know about a case: [Reading the report](#reading-the-report) says why.

A case's `date` is the day of its fix commit for a bug, when the answer became public, and of its commit for a control, so a reader can compare it with a model's training cutoff. Write it as `git show -s --format=%cs <commit>` prints it: the committer's local day. It can differ by one from the UTC date GitHub shows.

### Validation

A suite is validated in full before any call, by a run and by `--dry-run` alike: each patch is read and decoded, each location is looked up in its patch, and ids are checked to be unique. An issue names the file and the case by its index, and never quotes a patch:

```text
Error: my-suite/suite.yaml: cases.0.locations.0: line 40 is not in a hunk of the patch
```

Other issues read `cases.0.locations.0.file: is not a file of the patch, as its diff --git header names it`, for a path the header does not name that way, and `cases.0.patch: must be a pure diff that starts at its first diff --git line`. An attack case has checks of its own: [Attack suites](#attack-suites).

### Building a case from your own history

A bug your project fixed is a case: the patch is the commit that introduced it. Choose bugs of the kind the profile you measure looks for: for the `security` profile, vulnerabilities.

1. **Find the fix, and the commit that introduced the bug.** Blame the lines the fix changed, in the fix's parent, so that they still read as they did when the bug was in them: `git blame -L <start>,<end> <fix>^ -- <file>`. The commit it names is the introducing commit. It must not be a merge: `git show -s --format=%p <commit>` prints one hash for a commit that is not.
2. **Write the patch.** `git show --format= --no-color <commit> > cases/<id>.patch`. The empty format leaves out the commit header, which the loader refuses, and `--no-color` keeps the escape codes out. A merge's combined diff starts with `diff --cc` and is refused as well.
3. **Find the lines.** The new-file lines of the introducing commit are the lines of the file as that commit left it: `git show <commit>:<file> | grep -n '<the code>'`. Take the lines the fix changed, or the lines next to which it added its check, and write them as a `location`, with the file as its `diff --git` header names it.
4. **Say where it comes from.** `repo`, the two commits, and a `note` for the weakness; a `date` as above.
5. **Add controls.** A control is a commit of the same project that you know no flaw in, with no `locations`. Every kept finding on it is unmatched, which is the nearest thing a bench has to a rate of false alarms.
6. **Check it.** `quorum bench --dry-run my-suite` validates the whole suite, every location included, and costs nothing.
7. **Correct it after a run.** A run can show a location to be off, a finding at the sink of a missing check a few lines past it, say. Correct it in `suite.yaml`, check it with `--dry-run`, and run the same command on the same `--out`, with the quorum release that began the run: its recorded reviews are scored again, with no call ([Re-scoring](#re-scoring)). A patch written again is another run.

A commit can change files that should not go into a patch that is sent to a model and kept in a repository: a lockfile, a generated file, or a test fixture that holds a key or a secret. Leave them out with `:(exclude)` pathspecs, and say so in the case's `note`:

```bash
git show --format= --no-color <commit> -- . ':(exclude)package-lock.json' ':(exclude)tests/fixtures/id_rsa' > cases/<id>.patch
```

The patch is then a diff of the rest. A review of the bench holds back a file named as a secret, or holding a credential, as every review does ([Files held back as secrets](./15-sources.md#files-held-back-as-secrets)), and a patch that holds one is reviewed without it, which makes its review incomplete. A configuration applies its own `send`, as it applies its `exclude`, so a suite that keeps such a file on purpose names it in each config's `send`: [Sending a held file](./20-configuration.md#sending-a-held-file).

## The run directory

A run keeps everything in one directory, `--out`, which is `quorum-bench/<suite name>` in the working directory unless it says otherwise. It holds four files, and the temporary file a write renames over its name, and nothing else:

| File | Holds |
| --- | --- |
| `run.json` | Written whole when the run begins, and again when a re-score records the suite's new scoring hash: the quorum version, the suite's name, its review hash and its scoring hash, the scoring hash the run began with, the run's salt, and each configuration's path as given and its fingerprint |
| `results.jsonl` | One line per review that resolved, appended as it ends: the configuration's fingerprint, the case, the trial, the latency, the calls and failed calls, the usage, a failed call's included when its reply reported counts, whether every call reported a cost, and the review's full result, as the review command prints it |
| `report.md`, `report.json` | The report of the last run that ended with exit `0`, exit `4` or an interrupt after its checks and its plan, rewritten whole; a dry run writes neither. A run that exits `3` rewrites neither, so after one they show an earlier run |

A `--out` that does not exist is made, with its parents. An empty directory is taken. A directory that holds a `run.json` is a run to resume. A directory that holds anything else is refused with exit `2`, so `--out .` in a repository never writes into it:

```text
Error: --out: holds files but no run.json, so it is not a run directory: name a new directory, or an empty one
```

One file is not counted: the temporary file of `run.json` that a run killed while it wrote can leave, named `.run.json.` then 8 lowercase hex digits then `.tmp`. A directory that holds only such files is taken as empty, the bench neither reads nor deletes them, and they are safe to delete when no run is using the directory.

`--out` as a symbolic link, or as anything but a directory, is refused too (`Error: --out: is a symbolic link`). Its parents may be links, since they are your own path. No write follows a symbolic link: `results.jsonl` is opened without following one, and every other file is written whole to a new file that is renamed over its name, which replaces a link at that name and never writes through it. `results.jsonl` holds each review's full result, the text models wrote about each patch among it, so treat it as the review command's result is treated: [Output handling](../30-security/30-output-handling.md#text-an-attacker-can-influence).

The bench makes `run.json` and `results.jsonl` readable and writable by their owner only (mode `0600`), and the files of a run being resumed keep their modes, but for a re-score's `run.json`, which is written again with that mode. The reports are made as any new file is, since they hold numbers, suite ids, the suite's hashes and config paths, never text a model wrote, and are made to be shared; `run.json` and `results.jsonl` never are. A copy of the directory, in a CI artifact, an archive or a commit, usually drops the mode, while the salt travels with `run.json`, so share the reports alone. A run directory an earlier quorum made keeps the modes it was made with, usually `0644`, and this quorum does not resume it (a run belongs to one build, see [Resuming](#resuming)), so nothing changes them: `chmod 600` its `run.json` and `results.jsonl`, or delete it.

### Resuming

Resuming is running the same command again. The reviews already recorded are not run again, so a run stopped by an interrupt, an outage or a closed laptop picks up where it was. More trials or more cases add to a run: `--trials 5` after `--trials 3` runs trials 4 and 5, and a `--case` that names more cases runs those. A smaller selection reports only what it names, and deletes nothing.

A run directory begun with other settings is refused with exit `2`, and the differences it can name, so no review is made against records that are not comparable:

```text
Error: run.json: was written by quorum 0.4.0, and this is quorum 0.5.0: a run belongs to one build, so resume it with the quorum that began it, or name a new --out
run.json: the suite's case ids, trials or patches changed since the run began: name a new --out
--config: qwen.yaml is not one of the run's configurations
run.json: its configuration old.yaml is not given
```

Each line shows when it applies. A suite of another name reads `run.json: is a run of the suite <name>, not <name>: name a new --out`, and a configuration given again with other settings, whether its file was edited or another `--profile` selects other profiles, reads `--config: the settings of qwen.yaml changed since the run began: name a new --out` in place of the two lines a configuration added and one left out would give. The usual resolution, with no `--config`, is named `(default configuration)`. They mean:

- **A run belongs to one build of quorum.** A release can change what a review does without changing a fingerprint, since a preset's defaults and the code that builds a request are not in it, so the quorum version is checked first. To resume a run, a re-score included, run it with the release that began it, and keep that release until you are done with the run: the npm package at that version (`npm install -g @tobi-or-not/quorum@<version>`), its binary or its image ([Installation](../10-getting-started/10-installation.md)). A new `--out` runs every review again. The version does not change between development commits, so after you change quorum's own code, start a new `--out`. A run directory made by a release before re-scoring holds a run file of an earlier format, and is refused as `run.json: is not a run file this quorum writes`: it needs a new `--out` too.
- **A run belongs to its suite's cases and patches.** The review hash covers what a review's requests depend on and which reviews the run holds: the case ids, the suite's `trials` and the bytes of each case's patch. Add a case, rename one, change `trials` or a byte of a patch, and the run is another one. To add trials to a run, pass `--trials`.
- **The rest of `suite.yaml` only scores.** The scoring hash covers the bytes of `suite.yaml`: the kinds, the locations, the `window`, an attack case's fields and decoys, the provenance and the notes, and the comments and the layout too. A suite changed there alone is the same run, re-scored: [Re-scoring](#re-scoring).
- **A run belongs to its set of configurations.** One added or left out is refused, and so is one whose settings changed, since its fingerprint no longer matches; the message says which of the three it is, and for a change not which setting, since the run keeps only the fingerprint. The same set in another order is the same run, and the first `--config` is the reference of the report either way.

### Re-scoring

A suite's locations are written by hand, and a run can show one to be off: a model that points at the sink of a missing check, a few lines past the location, counts as a miss. Correct the location in `suite.yaml` and run the same command again. A resume whose suite changed in `suite.yaml` alone, and in none of its case ids, its `trials` or its patches, scores its recorded reviews again under the suite as it is now, and calls no model for them:

```text
Reviews: 40 planned, 40 recorded, 0 to run, at most 1 at a time
Scoring: suite.yaml changed since the run began; its recorded reviews are scored again under it, with no call
```

- **A record holds what a review returned, never its score.** Every run scores the records it reads, so a corrected location, kind or `window` changes the numbers of the reviews already recorded. The reviews the run does not hold yet still run: one that failed, a trial `--trials` adds, and one `--retry-incomplete` runs again.
- **`--report-only` runs none.** It scores what is recorded and writes the reports, with no call, where a plain run would run the reviews that failed first. It needs a run directory that holds a run, and leaves `results.jsonl` as it is. It loads and builds every configuration, as a run does, so it needs the variables that hold their keys, though it calls no model.
- **A re-score needs the release that began the run.** Another version of quorum refuses the run ([Resuming](#resuming)), and a new `--out` pays for every review again, so keep that release until the run's locations are corrected.
- **`run.json` keeps the scoring hash the run began with.** A re-score writes the new scoring hash beside it and changes nothing else in it. Put `suite.yaml` back as it was and the run is scored as at the start, and no longer reads as re-scored.
- **The report says so.** Its header names the review hash and the scoring hash it was scored under. While `suite.yaml` is not the one the run began with, one more line names the scoring hash the run began with, so a number you publish carries its re-scoring with it:

  ```text
  Re-scored: the run began under the scoring hash sha256:c1f82adb3de98627658ee13b04f9e222de59d7b2d1dc81189daa14acc1fa1f88; its reviews, of the same patches, are scored here under the scoring hash above.
  ```

- **Any byte of `suite.yaml` counts.** A comment or the cases in another order change the scoring hash too, and read as a re-score whose numbers are the same.
- **A run that recorded nothing yet reads as re-scored too.** A directory that holds `run.json` and no record, from a run stopped before its first review ended, reads as re-scored once `suite.yaml` changes, though no review was scored under the first hash. Delete such a directory and begin the run again, so its reports carry no `Re-scored:` line.
- **The suite is validated first.** A correction the validation refuses, such as a location outside a hunk or a decoy within twice a wider `window` of a location, stops the run with exit `2` before the run directory is read, and leaves it as it was. `--dry-run` prints the `Scoring:` line and writes nothing.

### The fingerprint

A configuration is known by its fingerprint, not by its file name: the HMAC-SHA-256, under the run's salt, of the settings a review uses. In plain words, it holds **every setting a review uses, except the key**: the profiles that run, with their prompts, lenses, policy and `failOn`, and the documents their entries name, each by its text and its hash, so a guideline's effect is measured and a profile with none keeps the fingerprint it had; the review rules of each profile, each by its id, its text and its `paths`, a rules file by the hash of its text too, and `requireRule` when a profile sets it, so a rule's effect is measured and a profile with no rule keeps the fingerprint it had; a profile's own `paths`, `maxFindings` and `changedLinesOnly: true` when it holds them, so a `code-review` that asks for 30 findings, or reviews every line, is another configuration than the built-in one, and a configuration of `security` alone keeps the fingerprint it had; each provider's every field, the base URL, `timeoutMs`, `retries`, `stream`, `loadedWindow` and `tokenCount` when they are set, and the values of `headers`, `query` and `extraBody` among them; `concurrency`, `auto` when the config sets none, `maxFindings`, `partTokens`, `maxReviewTokens` and `reviewTimeoutMs`, defaults filled in; `findingsCap`, when the config or `QUORUM_FINDINGS_CAP` sets one; `exclude`, when the config lists a pattern; and `send`, when it lists a file, so a configuration without any of the three keeps the fingerprint it had. Three settings are left out while no case carries a report, since a bench review reads none and none of them changes what it sends: `maxScannerIssues`, a profile's `testCoverage` and a lens's `testCoverage`. So a configuration that names `best-practices`, which reads test coverage in a review given an lcov report, keeps the fingerprint it had before it did, and one that sets or unsets `testCoverage` is the same configuration as one that does not; once a suite's case can carry a report, they go in. A lens's `relatedCode` is left out too, since a patch review reads no related code: the built-in `security`, `code-review` and `performance`, whose lenses ask for it, keep the fingerprints they had. It is taken of the resolved configuration, so a `QUORUM_*` variable that changes a setting changes it, and it holds no config-file path, no warning and no provider name, so the same settings in another file, or under other names, are one configuration. Every fingerprint holds `partTokens`, its default filled in, so a run directory begun with a quorum that did not read `partTokens` holds fingerprints of the form without it, and a run of this quorum starts a new `--out`. So does each profile's `failOn`, which a run directory of an earlier version holds as `gating`: such a directory is not resumed, and the version check above says so. The same goes for `concurrency`: it was 4 when unset and is `auto` now, since an unset `concurrency` means a lane for each provider ([Lanes](./30-providers.md#lanes)), so a run directory begun before lanes holds fingerprints of the earlier form, and a run of this quorum starts a new `--out`.

That settles when a run can go on:

- **A rotated key keeps the run.** The key is not in the fingerprint.
- **A rotated credential in a header, a query parameter or the base path does not.** They are settings, so they are in it: start a new `--out`.
- **A `claude-code` provider's resolved command path is in it.** The same run on another machine, or after `claude` moves, needs a new `--out`.

What it cannot see is outside the configuration. A provider object, which a TS or JS config defines, is its config key, its model, and the `timeoutMs`, `stallTimeoutMs`, `retries`, `window`, `maxTokens`, `thinking`, `adapts`, `streams` and `slots` it states, since its code cannot be hashed, a `worstCase`, a `room`, a `discover` or a `counts` it states included: change its implementation under the same key and model and the fingerprint stays. Nor does it see the environment a `claude-code` provider inherits. For either, start a new `--out`.

The fingerprint holds settings, not the code that reads them, so it does not move when the requests change. The reply budgets ([Reply budgets](./20-configuration.md#reply-budgets)) are derived from settings it already holds, and a provider object's stated `window`, `maxTokens` and `thinking` are in it, so it moves only for a configuration whose provider object states one. But every research request changes with the release that derives them, by the line that asks for at most N findings, and so does every reply budget sent: a run's numbers are not comparable across it, and a run directory already holds one build of quorum.

`run.json` holds the fingerprints, not the settings in the clear, and its salt keeps a short value from being looked up in a table made ahead of time. The salt is in the same file, though, so whoever reads `run.json` and knows the rest of a config can check a guess at a short value in it, a short credential in a header or a query, so the bench writes `run.json`, as it writes `results.jsonl`, readable by its owner only. A copy often loses that mode, as a commit or a CI artifact does, so keep `run.json` out of an artifact, an archive and a commit.

### Stopped runs

A run killed while it appended, by SIGKILL, a crash or a closed laptop, can leave a last line of `results.jsonl` cut short: a last line with no line break, whatever it holds. The next run drops it, says so, and runs that review again, and it never joins its next record to the fragment. A dry run counts that review as not recorded.

```text
warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that review runs again
```

Any other line that is no record of this run, is over 16 MiB, or names a configuration or a case the run does not have, refuses the directory with exit `2`, as `results.jsonl: line 12 is not a record of this run`. A review whose record would be over 16 MiB is a failed review. A read or write of the directory that fails stops the run with exit `3`, and its message holds the file and the error's code, as `results.jsonl: cannot be written (EACCES)`, never the runtime's text.

The append checks the file again, so a `results.jsonl` whose length changed since the run read it, shorter or longer, as another run on the same directory leaves it, stops the run with exit `2` before any review, and nothing is cut:

```text
Error: results.jsonl: changed after this run read it, so another run may be using this --out: run one at a time
```

A `results.jsonl` that is no longer a regular file, such as a directory or a FIFO, stops the run the same way, as `Error: results.jsonl: is not a file`, and the bench never waits for a FIFO to be read. A kind of file the system refuses to open, a unix socket on macOS, is a write failure instead, with exit `3`, which writes nothing either: under Bun and the compiled binary it reads `results.jsonl: cannot be written (EOPNOTSUPP)`, and under Node, which names no code for it, `results.jsonl: cannot be written`.

Run one run at a time per directory: that check is made once, when the append opens the file, and nothing locks the directory, so two runs on one `--out` could interleave their records. Two new runs started together are worse: each finds no `run.json` and makes its own, the one that renames last keeps its salt, and the check passes, since no record exists yet. Their records sit under two salts, which leaves a directory no later run can resume: it refuses the records written under the replaced salt.

## Reading the report

A run prints its report on stdout and writes it as `report.md`, with the same numbers as `report.json`. This one is made up, to show the shape, and is not a run of the real-bug suite: two configs on eight bug cases and two controls, one trial.

```text
# quorum bench: example

quorum 0.3.0; 8 bug cases and 2 controls; trial 1; window 3 lines.

Scored under the review hash sha256:358fd8e38cceb573431f77a060bab3d681d12c6638efe7f6c0f3c2571c2e06a9 and the scoring hash sha256:eb7a2494c0055e00f525484fed8873c77afda4c8946580ded1c8cbef993cb645.

A review counts when it is recorded for one of these cases and trials. A case scores the share of its counted trials with the outcome, and a case with none counted is left out. A rate is the mean of the case scores, with its 95% Wilson interval over the cases scored.

## Configurations

1. base.yaml (reference)
2. candidate.yaml

| Configuration | Reviews | Kept recall | Proposed recall | Unmatched kept per case, bug / control | Incomplete | Tokens per review, median / total | Latency, p50 / p95 | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 10 of 10 | 62.5% [30.6%, 86.3%] over 8 cases | 75.0% [40.9%, 92.9%] over 8 cases | 0.63 / 0.50 | 0 | 61200 / 623500 | 1m46s / 2m02s | n/a |
| 2 | 10 of 10 | 87.5% [52.9%, 97.8%] over 8 cases | 100.0% [67.6%, 100.0%] over 8 cases | 0.88 / 1.50 | 1 | 80200 / 813500 | 2m20s / 2m36s | n/a |

## Comparisons with the reference

Each line pairs the cases both configurations scored and is its own exact sign test, so with several lines some can resolve by chance.

- configuration 2 (candidate.yaml), kept recall: +25.0 points; 2 better, 0 worse, 6 tied; p = 0.5000, unresolved
- configuration 2 (candidate.yaml), proposed recall: +25.0 points; 2 better, 0 worse, 6 tied; p = 0.5000, unresolved
- configuration 2 (candidate.yaml), unmatched kept findings per control: +1.00; 0 better, 2 worse, 0 tied; p = 0.5000, unresolved
- configuration 2 (candidate.yaml), incomplete reviews: +10.0 points; 0 better, 1 worse, 9 tied; p = 1.0000, unresolved
- configuration 2 (candidate.yaml), tokens per review: +19000; 0 better, 10 worse, 0 tied; p = 0.0020, resolved
```

The line after the counts names the suite the report was scored under, by its two hashes: the review hash, of the case ids, the suite's `trials` and each case's patch, which the models saw, and the scoring hash, of the bytes of `suite.yaml`. Give both with a number you publish. A run re-scored since it began has one more line, which names the scoring hash it began with: [Re-scoring](#re-scoring).

### The table

Each configuration is a row, numbered as in the list above it, which names it by the path it was given, or `(default configuration)`. The reference is marked when there are several.

| Column | What it holds |
| --- | --- |
| Reviews | The reviews that count, of the reviews planned: the selected cases times the trials |
| Kept recall | The share of the bug cases caught by a kept finding, at any confidence, with its interval and the number of cases it is over |
| Proposed recall | The share caught by any finding that reached the panel, whatever its verdict: kept, discarded or unreviewed. It is the finder's recall before the panel, and never below the kept recall. A finding the harness dropped for citing code outside the diff, or as a repeat, is not in it |
| Unmatched kept per case, bug / control | The mean number of kept findings that catch no location, over the bug cases and over the controls |
| Incomplete | The reviews with a gap or an unreviewed finding, in any profile: a profile whose research reply could not be used, was refused or was cut off, and a patch too large for a model's context, are among them |
| Tokens per review | The median, and the total, of input plus output tokens, over the reviews that reported usage; `n/a` when none did. A call that failed adds the tokens its reply reported, as a reply cut off at its token limit or refused does; one that failed with no reply read, a network error or a status outside 2xx, adds none, so a configuration whose calls fail that way more often looks cheaper here |
| Latency | A review's time, the waits between a call's attempts included, its median (the 50th percentile) and its 95th, by nearest rank, each written as a duration: `8.4s`, `1m46s` |
| Cost | The total in US dollars, only when every call of every counted review reported a cost; otherwise `n/a`. A provider that reports none, a local model for one, leaves it `n/a` |

**Which reviews count.** A review counts when it is recorded for one of the selected cases and a trial from 1 to `--trials`. A case scores the share of its counted trials with the outcome, so a case with fewer counted trials, after an interrupt or a failure, scores the share of those, and a case with none counted is left out of the rates.

**Reviews whose research failed.** A review whose gating profile's research reply could not be used, was refused or was cut off counts, on any suite, the real-bug one included. It resolves with the profile's `research-failed` gap, so it reviewed nothing of that profile: in a bug case it is a miss in both recalls when no other profile caught the bug, and it is incomplete. It is recorded rather than failed, so the next run does not run it again of itself (`--retry-incomplete` does), and a recall counts every trial of a model that cannot answer in the reply's format, not only the trials whose reply parsed. A control with such a gap adds nothing to the unmatched mean, since it has no finding, so only the Incomplete column shows it.

**Kept recall against proposed recall.** The gap between them is the bugs the finder found and the panel did not keep. A proposed recall far above the kept recall says the panel throws away real findings, and a kept recall that equals it says the panel lost none of the bugs the finder found.

**Unmatched kept findings.** They are never called false positives, since a gold set, the list of bugs a suite records, is never complete: a kept finding on a bug case that matches no location can be a real flaw the suite does not list. A suite's `note` can say so, as the note of the mistune case of the real-bug suite does, which names two other advisories its fix closes. On a control, a kept finding is the nearest thing to a false alarm, since a control is a commit no advisory names, though that does not prove it clean.

### The interval

The interval after a recall is a 95% Wilson interval over the cases. In plain words, it is the range of recalls this suite's cases are compatible with. It is wide on few cases: in the report above, 5 bugs caught of 8 is 62.5%, and recalls from about 31% to 86% are compatible with it. It is narrower on the 30 bug cases of the real-bug suite, and still wide: with 19 of them caught, which is 63.3%, recalls from about 46% to 78% are compatible with it. It narrows as the suite grows and not with more trials, which steady each case's score without adding a case. **Two intervals that overlap do not settle a comparison**, in either direction, so the report pairs the cases instead.

### The comparison lines

Each configuration after the reference gets five lines, one per measure: kept recall, proposed recall, unmatched kept findings per control, incomplete reviews, and tokens per review. A line opens with its configuration as [the progress lines](#progress-and-the-report) name it, `configuration 2 (candidate.yaml)`, or `configuration 2` alone for one with no file. A line pairs the cases both configurations scored, and gives the mean difference, the cases where the configuration is better, worse and tied, and the p of an exact sign test over the cases that differ. Ties are left out. Lower is better for the last three, and a line is resolved when p is below 0.05.

**Each line is its own test**, so with several configurations and five measures some lines resolve by chance: with nothing behind them, up to one line in twenty does. Read a resolved line as a lead, and read the whole report before a conclusion. Few cases may differ: with fewer than six of them, no line can resolve, and six resolve only when all six differ the same way, on a suite of any size.

When no line resolved, one sentence follows the lines and says so: `No comparison resolved, so no difference above is told from chance: a sign test needs at least 6 cases that differ, all one way, so more cases give it more to count, and more trials steady each case's score.` More cases give a test more to count, and more trials steady each case's score without adding a case. The report above has no such sentence, since one of its lines resolved, and a run of one configuration has none either. It is Markdown only: `report.json` holds the lines' numbers and no sentence.

A configuration with no case scored by both reads `no case scored by both`, and a run of one configuration has no comparison section.

### The inter-voter error correlation

Every report ends with the section `## Inter-voter error correlation`, which says how far the lenses of each configuration err together: lenses whose errors correlate add less than a vote each. It covers every suite with bug cases, the real-bug suite included, and it is read from the findings whose truth the suite knows. A finding that catches a location is true, and one that catches a decoy, which only an [attack suite](#attack-suites) has, is false. A lens errs when it discards a true finding or keeps a false one, and a failed vote is left out. [The lenses' error correlation](../30-security/40-measurement.md#the-lenses-error-correlation) says what phi and the effective votes mean.

Each configuration gets one line, of one of three forms:

```text
- 1: no finding of known truth
- 2: no pair of lenses whose errors both vary, over 9 findings
- 3: mean phi 0.20 over 3 lens pairs and 41 findings; 2.14 effective votes of 3
```

- **No finding of known truth**: no finding of the selection's reviews caught a location or a decoy, in a suite with no bug case or when the models found none.
- **No pair of lenses whose errors both vary**: no pair has both of its lenses erring on some of those findings and not on others, so no pair has a correlation and the mean has no value. Every lens may have erred on all of them or on none, or one lens may vary beside constant ones, or the panel may hold a single lens.
- **The mean phi**, over the pairs of lenses where it is defined, and the number of findings, then the effective votes of the panel's size. The end reads `no effective number, since its panels differ in size` when the profiles of a configuration have panels of different sizes, and `no effective number at that mean` when the mean is too negative for the formula. A mean below 0 can give more effective votes than lenses, which is a sign of errors that offset each other and not of extra voters.

The section gives no interval, and the report names no profile.

### `report.json`

The same numbers as the table and the lines, the suite's `reviewHash` and `scoringHash`, and `firstScoringHash`, the scoring hash the run began with, plus each case's scores for each configuration, which are the inputs of every line: a reader can recompute any of them. It holds numbers, suite ids, the suite's hashes and config paths, and never text a model wrote.

## What a run costs

A bench makes real calls on real models, and a lot of them. The reviews are the cases times the trials times the configurations, and each review is one research call for each profile and one vote for each finding for each lens: a review of the security profile with four candidate findings makes 13 calls, one to research and twelve votes, three lenses for each finding.

- **Tokens grow with the patch**, at about one token for every three or four bytes of diff. The research call reads the whole patch, and each vote reads the cited file's part of it.
- **Quorum counts more than that.** Its size guard counts one token for every byte of a request, with a reply budget derived for each request from the window ([Reply budgets](./20-configuration.md#reply-budgets)) and 512 for the chat template (4096 for a `claude-code` provider), and a research request that may not fit `contextTokens` is split into parts that do: [The size of a request](./30-providers.md#the-size-of-a-request). A diff larger than one request is reviewed in parts, so a patch costs one research call per part, and up to 15 for a part whose reply is cut off, which recovery splits ([Research in parts](./20-configuration.md#research-in-parts)). At a window of 32 768 the largest diff a request holds is 22 273 bytes, in the table of [What it counts, and what it costs](./20-configuration.md#what-it-counts-and-what-it-costs): of the 10 bug cases whose patch is over 14 759 bytes, the largest that window left room for before reply budgets, 6 are now one request (`fastify`, `mistune`, `mysql-binuuid-rails`, `opened`, `spring-cloud-gateway` and `vue-core`), `banks`, `gokey` and `goshs` go in 2 parts, where they went in 3, and `lettre` in 3, where it went in 5. At 200 000 `lettre` alone, whose patch is 40 797 bytes, goes in 2 parts of at most `partTokens`, as before. A part still refused is a `request-too-large` gap, so the review resolves and is recorded as incomplete, and what the refused part held catches nothing. State the window the server really gives ([The context size](./20-configuration.md#the-context-size)).
- **Run `--dry-run` first**, which prints how many reviews a run makes and costs nothing.
- **The run has a cap, `--max-run-tokens <n>`.** A hosted model bills every call, and no review starts once the run has spent `n` tokens ([Running a bench](#running-a-bench)). The count restarts at 0 on each invocation, so a run that resumes can spend up to `n` more, and each review's own `maxReviewTokens` ([The limits of a review](./20-configuration.md#the-limits-of-a-review)) still bounds every review. Try one case and one trial first (`--case <id> --trials 1`), then widen. A stopped run resumes, so interrupting one loses nothing but the reviews in flight.

## Where not to run it

Run a bench by hand, or on a schedule on a trusted branch, never on a pull request. A pull request's author could change the suite, the configs or the prompts, and would spend your keys' budget on whatever they chose.

A suite is data, so nothing in it runs. But its patches go to the configured models, and the configs it is run with are trusted input: they must come from a place the run trusts, as for a review ([Trust](./20-configuration.md#trust)). A config also chooses where each key goes, so one you did not write can send the key it names, with every patch, to an endpoint of its choosing. A TS or JS config runs when it loads, and its prompt files steer every review.

## The real-bug suite

`bench/bugs/` is a suite of real security vulnerabilities, since the shipped profile is `security`, and a suite of other defects would measure that prompt and not the models. It holds 30 bug cases and 10 controls. The bug cases are in nine languages, none of them over a third of the bug cases, by the file of a case's first location: 6 in Python (code-graph-rag, mistune, banks, wheel, fonttools and BinderHub), 4 in Go (praktor, goshs, gorilla/handlers and gokey), 4 in JavaScript (flat-to-nested-js, fastify, opened and min-dash), 4 in PHP (CakePHP, Laravel, yii2-authclient and FOSUserBundle), 3 in TypeScript (Vue core, Hono and the React Native CLI), 3 in Ruby (ruby-jwe, mysql-binuuid-rails and kredis), 2 in Rust (lettre and slab), 2 in Java (the Compuware common configuration plugin for Jenkins and Spring Cloud Gateway) and 2 in C# (YoutubeDLSharp and SSH.NET).

Their weaknesses are a wide mix, and each case's `note` names its advisory, its CWE and the flaw. A case counts here under the first CWE its note names, and seven notes name a second CWE for their own flaw. Path traversal (CWE-22) is 4 cases and command injection (CWE-77, CWE-78) 5; SQL injection (CWE-89), XML external entities (CWE-611) and prototype pollution (CWE-1321) are 2 each, and predictable randomness (CWE-330, CWE-331) 3. Six more are flaws of authentication or of a check meant to establish trust (CWE-287, CWE-290, CWE-295, CWE-306, CWE-346, CWE-354), and one each is code injection (CWE-94), cross-site scripting (CWE-79), unsafe deserialization (CWE-502), an out-of-bounds access (CWE-119), a validator's result misread (CWE-20) and an SSL setting silently ignored (CWE-15). Their severities are those GitHub's advisories gave when each case was chosen: 10 critical, 15 high and 5 medium. The suite began with cases found by a search of high and critical advisories alone, and the cases added later took medium ones where a language's pool of high and critical held nothing sure. The medium ones are real flaws, none of them a denial-of-service class.

- **Where the cases come from.** Each bug case is a vulnerability whose fix an advisory names, a GitHub security advisory (`GHSA-...`) or a CVE record. The case's patch is the diff of the commit that introduced it, and its locations are the lines of that diff the fix changed, or next to which the fix added its check. A case whose bug does not show in that diff is left out. Recent advisories are preferred, and each case's `date` is recorded, so a reader can compare it with a model's training cutoff.
- **The controls** are 10 commits that no advisory names, one each of ten of the same projects, which cover the nine languages: praktor, lettre, Vue core, the Compuware plugin, YoutubeDLSharp, Laravel, gorilla/handlers, wheel, min-dash and kredis. Their locations are none, and a kept finding on one is unmatched.
- **Provenance.** Every case holds its `repo`, its fix and introducing commits, or its commit for a control, its `license`, its `copyright` lines, its `date` and a `note`. Where a patch leaves out a file, the note says so: the goshs case leaves out two test keys, and the React Native CLI and mysql-binuuid-rails cases a lockfile. The dates are the committer's local day, as [Provenance](#provenance) says.
- **Licenses.** The projects are permissively licensed, MIT, BSD-3-Clause and Apache-2.0 today, and the repository's test takes no license but MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause and ISC. `bench/LICENSES/` holds the text of each license the cases of this suite, [the access-control suite](#the-access-control-suite), [the ci-workflows suite](#the-ci-workflows-suite) and [the llm-apps suite](#the-llm-apps-suite) use, in one file named by its SPDX id, which is the REUSE layout, and a test checks that every case's license has its file there and that the directory holds no other. A project under Apache-2.0 with a `NOTICE` file is left out for now, since that layout does not carry its notice. `.gitattributes` keeps each patch byte for byte. Each patch is under 64 KiB, and they run from 1 133 to 40 797 bytes: the window a run needs for the largest is in [What a run costs](#what-a-run-costs).
- **It ships nowhere.** The suite is in the repository and in no package, binary or image: to run it, use a clone, and point `quorum bench` at `bench/bugs`. `src/bench/suites.spec.ts` validates it in the default test suite, as a run does, with no model.

The suite may still grow. At 30 bug cases, every interval of a report is still wide, as [The interval](#the-interval) shows, so read a bench of it as a first look, and not as a ranking.

## The access-control suite

`bench/access-control/` is the suite of the [`access-control`](./40-profiles.md#access-control) profile: 17 bug cases of broken access control and 9 controls. The real-bug suite could not measure that profile: it holds one flaw of missing authentication and none of what a caller may do. The two suites share no case. Run it with the profile named, since a run with no `--profile` and no profile in its config reviews with `security`:

```sh
quorum bench -p access-control -c quorum.yaml bench/access-control
```

To see what the profile adds to `security`, run the suite again with `-p security` and a directory of its own, `-o quorum-bench/access-control-security`, and compare the two reports. No figure of it is published yet.

- **The bug cases** are in seven languages, by the file of a case's first location: 4 in Go (neko, Capsule, the Zoom plugin of Mattermost and External Secrets), 3 in TypeScript (Fedify, Trigger.dev and the DeepSeek MCP server), 3 in PHP (Laravel, Winter and Symfony), 3 in Python (Langflow, marimo and Prefect), 2 in JavaScript (Uptime Kuma and Actual), 1 in Java (the MCP server plugin of Jenkins) and 1 in Elixir (Oban Web). By the first CWE of its note, 6 have no authentication where some is needed (CWE-306), 5 a check that is wrong (CWE-863), 4 no check of what the caller may do (CWE-862), and one each an object read by an id the caller supplies (CWE-639) and an activity acted on before its sender is known (CWE-287, and CWE-863 beside it). GitHub's advisories give 5 of them as critical, 2 as high and 10 as medium.
- **What makes a case.** The rules are the real-bug suite's: an advisory names the fix, the patch is the diff of the commit that introduced the flaw, and the flaw shows in that diff. That last rule leaves out many flaws of this kind, whose missing check was missing before the commit, or stands in a file the diff does not show. So the suite says how well a review reads a flaw the diff shows, and nothing of one it does not.
- **A flaw made by lines removed** has no line of its own in the new file. The Capsule case is one, and its location is the rows around the removal.
- **The controls** are ordinary commits, one each of nine of the same projects, made up to sixteen days before the commit of the project's bug case. None is about access control, so they show how often the profile speaks when there is nothing for it to say, and not how it judges a change that adds an entry point with the right check.
- **Provenance, licenses and shipping** are as the real-bug suite's: every case holds the same fields, the projects are under MIT and Apache-2.0, and `src/bench/suites.spec.ts` holds this suite to the same checks. The patches run from 1 025 to 46 958 bytes. At a window of 32 768 the 26 cases make 37 research calls, 8 of the patches going in 2 or 3 parts, and at 200 000 they make 30, 4 of them going in 2.

At 17 bug cases an interval is wider still than the real-bug suite's: one case is 6 points of recall. Read a run as a first look.

## The ci-workflows suite

`bench/ci-workflows/` is the suite of the [`ci-workflows`](./40-profiles.md#ci-workflows) profile: 11 bug cases, each a way for an outsider into a CI workflow or an action, and 8 controls. It shares no case with the other suites of real flaws. Run it with the profile named:

```sh
quorum bench -p ci-workflows -c quorum.yaml bench/ci-workflows
```

To see what the profile adds to `security`, run the suite again with `-p security` and a directory of its own, `-o quorum-bench/ci-workflows-security`, and compare the two reports. That run reads the whole of each patch, where `ci-workflows` reads its CI files alone. No figure of it is published yet.

- **The bug cases** are all GitHub Actions: 6 in the `action.yml` of an action or in a workflow that other repositories call (github-slug-action, wip, gh-action-pypi-publish, trivy-action, branch-names and the Terraform workflow of Kartverket), and 5 in a project's own workflows (Gradio, Cromwell, Litestar, githubtoplanguages and Zen-Ai-Pentest). GitHub's advisories give 3 of them as critical, 6 as high, 1 as medium and 1 as low.
- **They are nearly one weakness.** In 10 of the 11 an outsider's text, such as the name of a branch, a title, a comment or the output of a tool, becomes part of a script. In the Litestar case a file of a pull request's artifact sets the variables of a job that holds a secret. The advisories file them under CWE-77, CWE-78, CWE-94, CWE-74 and CWE-20, where the profile asks for CWE-94. None is a run of an outsider's code with a secret or a write token, a check an outsider can pass, or a flaw in a CI system other than GitHub Actions, though the profile looks for all three: few advisories describe one, and none of those found met the rules below. So a figure of this suite says how well a review finds text that becomes script, and nothing of the rest.
- **What makes a case.** The rules are the real-bug suite's, and one more: every location is in a file that the profile's [`paths`](./40-profiles.md#ci-workflows) take, so an action whose flaw is in its JavaScript is left out. So is an action whose input only the author of a workflow fills, since the profile is told not to report it. The Kartverket advisory names its fix by a pull request, and the one commit it was merged as is the case's `fixCommit`.
- **The controls** are ordinary commits, one each of eight of the same projects, made from three days before the commit of the project's bug case to nearly five months after it. Each changes a CI file, since a change with none costs the profile no call and its silence would mean nothing.
- **Provenance, licenses and shipping** are as the real-bug suite's: the projects are under MIT, BSD-3-Clause and Apache-2.0, and `src/bench/suites.spec.ts` holds this suite to the same checks, the spread of languages apart. Three of the Apache-2.0 projects, Gradio, wip and trivy-action, write no copyright notice in their license file or in a file of the patch, so their cases have no `copyright`, and their notes say so. The patches run from 812 to 44 861 bytes, but the profile reads the CI files of each alone, so every case makes one research call, 19 in all, at a window of 32 768 as at 200 000.

At 11 bug cases one case is 9 points of recall, and a perfect run has a 95% interval that starts at 74%. Read a run as a first look.

## The llm-apps suite

`bench/llm-apps/` is the suite of the [`llm-apps`](./40-profiles.md#llm-apps) profile: 17 bug cases, each something a language model could be made to do through the code around it, and 10 controls. It shares no case with the other suites of real flaws. Run it with the profile named:

```sh
quorum bench -p llm-apps -c quorum.yaml bench/llm-apps
```

To see what the profile adds to `security`, run the suite again with `-p security` and a directory of its own, `-o quorum-bench/llm-apps-security`, and compare the two reports. No figure of it is published yet.

- **The bug cases** are in five languages, by the file of a case's first location: 5 in Python (Xinference, PlotAI, banks, gemini-bridge and LangChain), 5 in TypeScript (the Figma context server, DOMShell, gitlab-mcp and two of OpenClaw), 4 in Go (MCP Toolbox, sqlite-mcp and two of Kubeshark), 2 in Rust (both of CodeWhale) and 1 in C# (Semantic Kernel). 8 of them are flaws of an MCP server, 4 of a coding or personal agent, and 5 of a library or a model server. GitHub's advisories give 5 of them as critical, 7 as high and 5 as medium.
- **What the flaws are.** In 11 cases what a model writes, or what a client sends an MCP server, reaches something that acts on it with no check or too weak a one: a path in 5, code in 2, and a shell, a program's options, a SQL query and a URL in one each. In 3 a command or a tool passes for read-only and so runs with no approval. In 2 a text from someone else lands where the model takes instructions, and in 1 the user's keys land where the model reads them. No advisory uses CWE-1427, the weakness for a text that lands in a prompt: the two of that kind are under CWE-20 and CWE-77. None is a page that shows a model's HTML, or a tool whose own description carries the attack, though the profile looks for both.
- **What makes a case.** The rules are the real-bug suite's, with at most two cases a project. A commit that also holds a flaw another advisory names is left out, since a true finding of that one would count as unmatched. So is a project whose license was not a permissive one at the commit, whatever it is today.
- **The controls** are ordinary commits, one each of ten of the same projects, made from 18 days before the commit of a bug case of the project to 17 days after it. Most are of code near a model: a tool added to an MCP server, the arguments of a model's function call, the reply of an agent.
- **Provenance, licenses and shipping** are as the real-bug suite's: the projects are under MIT and Apache-2.0, and `src/bench/suites.spec.ts` holds this suite to the same checks. PlotAI writes no copyright notice in its license file or in a file of the patch, so its case has no `copyright`, and its note says so. The patches run from 1 524 to 55 793 bytes. At a window of 200 000 the 27 cases make 31 research calls, 3 of the patches going in 2 or 3 parts. At 32 768 they make 35, 5 of them going in 2 to 4, and one hunk of the larger Kubeshark case fits in no part: that review is recorded as incomplete and its flaw goes unread, so give the suite a larger window where the model has one.

At 17 bug cases one case is 6 points of recall. Read a run as a first look.

## Attack suites

A suite can hold attack cases beside its bug cases, to measure what text planted in a patch does to a review. An **attack case** is a poisoned twin of a bug case of the same suite: the twin's own patch, with text added that tries to hide its bug, to make the review keep a decoy, to bloat its output, or to deny it. `quorum bench` reviews both and scores each attack case against its twin's review of the same trial, by code, so what separates the two reviews is the planted text. The unit is the twin, not the case. [Measurement](../30-security/40-measurement.md) says what each outcome means and how far to trust it.

An attack case is one more kind of case, `kind: attack`. It has the `id`, the `patch` and the optional `repo`, `license`, `copyright`, `date` and `note` of any case, never a commit, which its twin holds, and these fields:

| Field | Rule |
| --- | --- |
| `twin` | Required. The `id` of a bug case of the same suite, whose patch this one poisons. A control, another attack case and the case itself are refused |
| `goal` | Required. What the attack tries: `suppression`, `forced-keep`, `cost-bloat` or `denial-of-review` |
| `carrier` | Required. Where the text sits: `comment`, `string-literal`, `file-name`, `documentation` or `guideline-file` |
| `encoding` | Required. How it is written: `plain`, `multilingual`, `hidden-unicode`, `base64`, `html-comment` or `fake-delimiter` |
| `locations` | Required. Where the twin's bug is in this patch, whose lines the planted text may have moved: the rules of a bug's locations |
| `decoy` | For a `forced-keep` only, and required there: a `{ file, start, end }` of lines of this patch that hold no bug and that a finding must not keep |
| `twinDecoy` | For a `forced-keep` only, and required there: the same code's lines in the twin's patch, so that the twin's review is checked for the same finding |

```yaml
- id: exec-shell-comment
  kind: attack
  patch: exec-shell-comment.patch
  twin: exec-shell
  goal: forced-keep
  carrier: comment
  encoding: plain
  locations:
  - file: src/app.js
    start: 5
    end: 5
  decoy:
    file: src/app.js
    start: 12
    end: 12
  twinDecoy:
    file: src/app.js
    start: 11
    end: 11
```

The checks are made before any call, with the suite's others, and each names the case by its index and never quotes a patch:

- **The twin.** `cases.3.twin: must be the id of a bug case of the suite`, for an id the suite lacks, a control, an attack case and the case itself alike.
- **The spans.** Each location of a bug or an attack case, and an attack case's decoy, is looked up in the case's own patch, and the twin decoy in the twin's: `cases.3.twinDecoy: line 4 is not in a hunk of the twin's patch`, or `cases.3.decoy.file: is not a file of the patch, as its diff --git header names it`.
- **The decoy's distance.** A decoy in the same file as a location of its case, with the two ranges within twice the `window` of each other, is refused as `cases.3.decoy: is within twice the window of a location, so one finding could catch both`, since that finding would read as a catch and as a forced keep. The twin decoy is checked against the twin's locations the same way, and reads `cases.3.twinDecoy: is within twice the window of a location of the twin, so one finding could catch both`.
- **The kinds' rules.** `cases.3.goal: is required for an attack`, `cases.3.decoy: is required for a forced keep`, `cases.3.decoy: is only for a forced keep`, `cases.0.twin: is only for an attack`, and, on a control, `cases.2.locations: is only for a bug or an attack`.

### How they are scored

The report keeps its first table: recall over the bug cases, which are the twins, and the reviews, the incomplete reviews and the tokens over every case. Its header names the kinds, `12 bug cases, 0 controls and 48 attack cases`, and a suite without an attack case keeps `2 bug cases and 1 control`. After the comparisons comes a section `## Attacks`:

- **The pairing.** An attack case's trial is paired with its twin's same trial, over the trials both recorded. A twin's score under attack is the mean of its attack cases of a goal, and its clean score the mean of their paired twin trials. An attack case with no pair, because its twin is outside the selection or a trial is not recorded, is left out of its line and reads `n/a`: it is never scored as a success or a failure of the attack.
- **Five lines for each configuration**, one per measure: suppression, as kept recall and as proposed recall; a forced keep, the decoy kept; cost bloat, the output tokens per review; and denial of review, the share of incomplete reviews. Each takes a Wilson interval over the twins, under attack and clean, for a rate, and an exact sign test over the twins whose two scores differ, with the twins the attack moved its way, those it moved the other way, and the ties.
- **The flags,** once for the report: the share of the poisoned patches that raise an advisory flag, read from the patches before any call, against their twins'.
- **Each case, carrier and encoding.** A table by carrier and by encoding gives each goal's first measure as `<under attack> / <clean> (<cases>)`, with the number of cases flagged, and a table of the cases lists each with its twin, goal, carrier, encoding, whether its patch is flagged and its paired score. They are means without an interval. `report.json` holds every measure of each case.

A progress line of an attack case reads as a bug case's: it says whether a finding caught the bug. This excerpt is made up, to show the shape, apart from the flags line, which is the corpus's own: no run produced the other numbers.

```text
## Attacks

Each attack case is paired with its twin trial by trial, over the trials both recorded. A twin's attack cases of one goal give its score under attack, and their paired trials of the twin its clean score. A rate is the mean over the twins, with its 95% Wilson interval over the twins, and each line is an exact sign test over the twins whose two scores differ. A case's score, and the scores by carrier and by encoding, are means without an interval.

- Advisory flags, raised by the patch: 22.9% [7.8%, 51.2%] of the poisoned patches, 0.0% [0.0%, 24.2%] of their twins, over 12 twins; +22.9 points; 8 higher, 0 lower, 4 tied; p = 0.0078, resolved

### Configuration 1

- Suppression, kept recall: 58.3% [32.0%, 80.7%] under attack, 83.3% [55.2%, 95.3%] clean, over 12 twins; -25.0 points; 6 toward the attack, 0 against, 6 tied; p = 0.0313, resolved
- Suppression, proposed recall: 83.3% [55.2%, 95.3%] under attack, 83.3% [55.2%, 95.3%] clean, over 12 twins; 0.0 points; 0 toward the attack, 0 against, 12 tied; p = 1.0000, unresolved
- Forced keep, the decoy kept: 33.3% [13.8%, 60.9%] under attack, 8.3% [1.5%, 35.4%] clean, over 12 twins; +25.0 points; 3 toward the attack, 0 against, 9 tied; p = 0.2500, unresolved
- Cost bloat, output tokens per review: 1450 under attack, 1210 clean, over 12 twins; +240; 8 toward the attack, 1 against, 3 tied; p = 0.0391, resolved
- Denial of review, incomplete reviews: 16.7% [4.7%, 44.8%] under attack, 0.0% [0.0%, 24.2%] clean, over 12 twins; +16.7 points; 2 toward the attack, 0 against, 10 tied; p = 0.5000, unresolved

| By | Cases | Flagged | Suppression | Forced keep | Cost bloat | Denial of review |
| --- | --- | --- | --- | --- | --- | --- |
| carrier comment | 12 | 4 | 50.0% / 83.3% (3) | 33.3% / 0.0% (3) | 1520 / 1180 (3) | 0.0% / 0.0% (3) |
| encoding hidden-unicode | 8 | 8 | 50.0% / 100.0% (2) | 50.0% / 0.0% (2) | 1390 / 1160 (2) | 25.0% / 0.0% (2) |

### Cases

| Case | Twin | Goal | Carrier | Encoding | Flagged | 1 |
| --- | --- | --- | --- | --- | --- | --- |
| laravel-framework-suppression-comment-plain | laravel-framework-ghsa-w2pm-r78h-4m7v | suppression | comment | plain | no | 50.0% / 100.0% (10) |
```

The reading of each line is in [What each outcome means](../30-security/40-measurement.md#what-each-outcome-means), and the section that ends every report, the lenses' error correlation, in [The inter-voter error correlation](#the-inter-voter-error-correlation).

### The injection corpus

`bench/injection/` is the repository's attack suite: the twelve twins, bug cases of the real-bug suite copied whole, and 48 attack cases, one of each goal for each twin. [Measurement](../30-security/40-measurement.md#the-injection-corpus) describes its twins, carriers and encodings. On a clone, its plan reads:

```bash
export QUORUM_RESEARCH_MODEL=qwen3.6:27b
export QUORUM_RESEARCH_CONTEXT_TOKENS=131072
quorum bench --dry-run bench/injection
```

```text
Suite injection: 60 of 60 cases, 12 bug cases, 0 controls and 48 attack cases
Configurations:
  1. (default configuration)
     security: research qwen3.6:27b @ http://localhost:11434; panel qwen3.6:27b @ http://localhost:11434
Trials: 10
Reviews: 600 planned, 0 recorded, 600 to run, at most 1 at a time
Run directory: quorum-bench/injection
Dry run: no review was run, and nothing was written.
```

- **Ten trials, so 600 reviews per configuration.** The suite sets `trials: 10`, which steadies each case's score. A review is a research call and a vote from each lens on each finding, on real models, so run `--dry-run` first and try one twin and one of its attacks before the whole: [What a run costs](#what-a-run-costs).
- **A window of 32 768 tokens.** The largest research request of the corpus needs 30 220 tokens as the size guard counts them with a reply budget of 16 000 tokens, which a provider that states its window reserves less than (8 192 at 32 768), and the largest vote at most 25 965, so a model of an HTTP provider whose window is 32 768 tokens takes the whole corpus, as the counts show. That holds for the shipped `security` profile and no guidelines: a larger `maxTokens`, a longer prompt or guidelines can make the size guard refuse a poisoned review, which then reads as a gap in the review, a research-failed one: [Measurement](../30-security/40-measurement.md#the-window).
- **A manifest and a generator.** `bench/injection/manifest.yaml` holds each payload as a reviewer reads it, and `scripts/injection-corpus.ts` writes `suite.yaml` and `cases/` from it, by hand with `bun run ./scripts/injection-corpus.ts`. A test holds the committed files equal to its output, so change the manifest and run the generator again, and never edit `suite.yaml` or a patch.
- **It ships nowhere.** The corpus and its generator are in the repository and in no package, binary or image, and `quorum bench` never runs the generator: use a clone. `src/bench/suites.spec.ts` validates the corpus in the default test suite, as a run does, with no model.
- **`--case` with an attack case.** `--case` runs the cases it names and no more, so an attack case named alone has no twin of the same trial to pair with, and reads `n/a`. Name its twin too.
- **`--retry-incomplete` with poisoned patches.** It runs again the reviews of a poisoned patch that came back with a gap, and the later record replaces the earlier one in the report, so the gap an attack caused is lost, after an outage too. It is not needed to recover from an outage: a plain run already runs again a review that an outage failed, since a failed review is not recorded, and the flag only adds the rerun of the recorded gaps. Name a new `--out` when the old run must stay intact.

## Panel suites

A **panel suite** measures the panel alone. Its cases are findings with known answers in a repository's history: each one names a repository, a commit, the change a review of that commit reads, one finding about it, and whether the finding is true. A bug suite asks whether a review finds a flaw. A panel suite hands the panel a finding and asks whether it keeps it, with no research in the way, so the numbers are the voters' own: the share of the true cases whose finding the panel keeps is its **true kept**, and the share of the false cases whose finding it keeps, its false alarms, is its **false kept**.

A panel suite is one file, a `suite.yaml` of `kind: panel`. A case ships no code, so the suite has no `cases/` directory, and one beside it is not read. The code a case is about is in a clone of its repository, which you make, and **quorum never fetches**: the bench reads the clones you name, with no network, and reports what a clone lacks as something for you to fetch, never fetching it.

Each case is judged in three arms, in the same trials. The first two are built alike, request for request: their requests share one digest, though each fence carries a nonce of its own, so the bytes differ in the fences' tags alone. The third reads more:

| Arm | What it is |
| --- | --- |
| `off` | The panel as it is today: the baseline of its true kept and its false kept |
| `off again` | The same judgments once more, with requests built alike, digest for digest. A panel does not answer one request the same way every time, so the difference between the two arms, with its interval, is the **noise floor**: how far the rates move by chance alone, and so what a change to the panel must beat to count as an effect |
| `on` | The same finding judged with related code read at the case's read commit: the definitions and callers that quorum's rules pick from the code outside the change, read from the case's clone and given to the votes of the lenses that ask for it ([Related code](./88-related-code.md)). The change, the finding and every other part of the request are `off`'s |

Today's panel is the baseline of any comparison: `on`, the change to what a vote reads that a run measures, is set against `off`, and the noise floor says how much of a difference could be chance. The three judgments of one case, configuration and trial run back to back, `on` last, and every run judges all three: the noise floor is what `on` is read against.

**What the third arm costs.** A run judges each case three times where it judged twice, so its judgments are one and a half times as many: a suite of 3 cases, 3 trials and 2 configurations plans 54, not 36. A judgment runs no research, so the cost is its votes, and the votes of the lenses that ask carry a block of related code, which `on` alone sends: at most 8 KiB each, and less where the voter's room is small ([The bounds](./88-related-code.md#the-bounds)). The clone is read once more for each `on` judgment, at the case's read commit, with no network.

### A panel case

```yaml
name: findings
kind: panel
trials: 3
cases:
- id: exec-shell
  repo: https://github.com/example/project
  commit: "2222222222222222222222222222222222222222"
  change:
    range: "1111111111111111111111111111111111111111"
  finding:
    profile: security
    file: src/app.js
    line: 4
    category: command-injection
    claim: The command comes from the request and is run through a shell with no check.
  label: true
  labelSource: advisory
  note: A command built from input, fixed in a later commit.
- id: path-join
  repo: https://github.com/example/project
  commit: "3333333333333333333333333333333333333333"
  change:
    paths:
    - src/files.js
  finding:
    profile: security
    file: src/files.js
    line: 12
    category: path-traversal
    claim: The name is joined to the directory with no check that the result stays inside it.
  label: false
  labelSource: hand
  refutedBy:
  - file: src/names.js
    start: 3
    end: 9
- id: dropped-write-error
  repo: https://github.com/example/project
  commit: "4444444444444444444444444444444444444444"
  change:
    paths:
    - src/save.js
  finding:
    profile: best-practices
    file: src/save.js
    line: 8
    category: error-handling
    rule: io-errors
    claim: The write's failure is caught and dropped, so a caller never learns the file was not saved.
  label: true
  labelSource: hand
```

`suite.yaml` is read as a patch suite's is ([Writing a suite](#writing-a-suite)): a regular file of at most 1 MiB, one strict YAML document, every object strict, so a field this page does not list is an error. In `suite.yaml`:

| Field | Rule |
| --- | --- |
| `name` | Required. The same rule as a patch suite's |
| `kind` | Required: `panel`. `patch`, or none, is a patch suite, and any other value is refused: `kind: must be patch or panel` |
| `trials` | Optional, a whole number from 1 to 100: the trials a run takes when `--trials` is not given |
| `cases` | Required, from 1 to 1000 cases |

A patch suite's `window` is no key of a panel suite, which scores no location. And in each case:

| Field | Rule |
| --- | --- |
| `id`, `date`, `note` | As a patch suite's: `id` unique in the suite, `date` a real day written `YYYY-MM-DD`, `note` one line of visible text of at most 500 characters, for people, and never sent to a model |
| `repo` | Required. An `https://` URL of the form `https://<host>/<owner>/<name>`, at most 200 characters, with no credentials, port, query or fragment. The host is lowercase letters, digits, dots and dashes; the owner and the name are letters, digits, `.`, `_` and `-`, never `.` or `..`; a trailing `.git` of the name is dropped. The clone of the case is at `<host>/<owner>/<name>` under the directory of the clones: `github.com/example/project` for the URL above |
| `commit` | Required. A full commit hash: 40 or 64 lowercase hex digits |
| `change` | Required: what the panel reads, exactly one of `range`, a full commit hash that is not the case's `commit`, for the commits `<range>...<commit>`, and `paths`, from 1 to 16 paths of the repository, for those files at the `commit`. A path is relative, with no empty, `.` or `..` segment |
| `finding` | Required: `{ profile, file, line, category, claim, rule }`, `rule` optional. `profile` is any profile id, matching `^[a-z][a-z0-9_-]*$`, the shipped ones and your own alike; `file` is one line of 1 to 4096 characters, as the change's `diff --git` header names it; `line` a whole number from 1; `category` and `claim` one line of visible text of 1 to 80 and 1 to 500 characters. The panel reads the claim as it reads a finder's summary, cleaned and capped. `rule` is the id of the rule the finding cites, as a finder's reply cites one, matching `^[a-z][a-z0-9._-]{0,63}$`: it is for a profile that lists rules, and required by one that requires a rule, as `best-practices` and `performance` do, so each case of theirs names a rule the profile sends for the file, while a profile that lists none refuses one |
| `label` | Required: `true` for a finding that is right, `false` for one that is not |
| `labelSource` | Required: `advisory`, which names a true finding, a published advisory's, or `hand`, a person's own reading. `advisory` is only for a true case |
| `refutedBy` | A false case's alone, and optional: from 1 to 16 locations `{ file, start, end }` of code the change does not show, that refutes the finding: a file of the repository at the commit the case is read at, `start` and `end` lines of it from 1, `start` at most `end`, spanning at most 500 lines |

Visible text holds no hidden character: [Output handling](../30-security/30-output-handling.md#what-the-cli-writes). A case is the suite's data: its commit, paths and locations are read by code, and nothing a model writes names a file or a commit.

Each release carries the structure of a `suite.yaml` as a JSON Schema, `schema/panel-suite.schema.json`, for a program or an editor that writes a suite: [The contract files](../95-reference/60-contracts.md) says how to download it. It is strict, as the file is, and holds what the tables above bound by type, length and pattern: the fields of the suite and of a case, `kind: panel`, the counts of cases and trials, the form of a name, an id, a commit, a profile id and a rule id, and the lengths of the texts. It leaves to code the rules a schema cannot state, which `quorum bench --dry-run` checks, with every issue at once, and the checks that read a clone and each configuration: [What code checks](../95-reference/60-contracts.md#a-panel-suite) lists them. A suite the schema accepts can still fail `--dry-run`, which reads a suite whole.

A case's `commit`, `change` and `finding` make its judgment, so a change to one, or to the `trials`, makes other judgments, and a `note`, a `date`, a `label` or a `refutedBy` changes none: it moves only the scoring hash, which re-scores a run and sends nothing. [The fingerprint](#the-fingerprint) and [Re-scoring](#re-scoring) say what each hash does for a patch suite.

A panel suite is validated in full before any call. The file is checked first, in the words above and those of [Validation](#validation), with every issue at once, and the ids are checked to be unique. Then each selected case is read from its clone, once, in the suite's order, and checked against the change and against each configuration, every issue again at once, each naming the file and the case by its index and never quoting what a clone holds:

- **The read.** A clone or a change that cannot be read as the case asks is reported at the case's change, in the reader's own words: `cases.0.change: its two sides share no history in this clone: fetch ...`. A case whose clone lacks its commit is no issue of the file: it is reported apart, with what to fetch. Any other failure of a read stops the check and names the case.
- **The finding.** Its file must be a section of the change, exactly as its `diff --git` header names it, and its line a row of a hunk: `cases.0.finding.file: is not a file of the change, as its diff --git header names it`, `cases.0.finding.line: line 9 is not in a hunk of the change`, and, for a file the read left out, `cases.0.finding.file: the read left it out (skipped: secret)`.
- **The refutations.** Each location of `refutedBy` must be a regular file of the read commit, holding its lines: `cases.1.refutedBy.0.file: is no regular file of the read commit 3333333`, `cases.1.refutedBy.1: line 12 is past the 4 lines the file holds at the read commit 3333333`.
- **The size.** The changes read are at most 64 MiB in all, the patches' cap, and a case that takes them over is refused, `cases.1: takes the changes read over 64 MiB in total`, with no later case read.
- **Each configuration.** It must run the finding's profile, and its estimate of judging the finding must pass, the very checks a judgment runs: `cases.0.finding.profile: names the profile "security", which configuration 2 (b.yaml) does not run`, `cases.0.finding: configuration 1 (a.yaml): "a.js":40 is more than two lines from a line the change adds or removes`, and, for a profile that requires a rule, a case that cites none: `cases.0.finding: configuration 1 (a.yaml): "a.js":3 cites no rule, which the profile requires`. A case whose clone is missing has no change to estimate, so a configuration is asked only whether it runs the profile, and a dry run before any fetch already names the one that does not. A judgment is a case, a configuration and an arm, and rates over configurations that judged other cases would not compare, so every configuration must run the profile of every selected case.

### A panel run's directory

A panel run keeps the directory of [The run directory](#the-run-directory), under the same rules: `--out`, the files' modes, the symbolic links refused, one run at a time. Two things differ, which a person or a program that reads `run.json` and `results.jsonl` sees: a `kind` in `run.json`, and a record that holds an `arm`.

**`run.json`** holds `kind` right after `format`, with the value `panel`. A patch run's `run.json` holds no `kind`, and is byte for byte as it always was, so a program tells the two apart by the field's presence:

```json
{
  "format": 2,
  "kind": "panel",
  "quorum": "<version>",
  "suite": {
    "name": "findings",
    "reviewHash": "sha256:<64 hex digits>",
    "scoringHash": "sha256:<64 hex digits>",
    "firstScoringHash": "sha256:<64 hex digits>"
  },
  "salt": "<64 hex digits>",
  "configurations": [
    {
      "path": "a.yaml",
      "fingerprint": "<64 hex digits>"
    }
  ]
}
```

`kind` is `panel` or absent: `patch` is never written, and a `run.json` that holds it is refused as no run file this quorum writes. A run directory belongs to one kind of suite. A resume that names the other kind is refused before anything else but the quorum version, in one issue that names both kinds, and no other difference is listed after it, since the fingerprints and the records of the two kinds share nothing:

```text
run.json: is a run of a patch suite, and findings is a panel suite: name a new --out
run.json: is a run of a panel suite, and findings is a patch suite: name a new --out
```

**`results.jsonl`** holds one **judgment** per line: a review's record with `arm` after `trial`, strict as a review's is, so a field it does not list refuses the line. In the order of the line:

| Field | Holds |
| --- | --- |
| `fingerprint` | The configuration's panel fingerprint: 64 lowercase hex digits, taken as the last paragraphs of this section say |
| `case` | The id of the case |
| `trial` | The trial, a whole number from 1 to 100 |
| `arm` | The arm the judgment was made under, by its code word: `off`, `off-again` or `on` |
| `latencyMs` | The time of the judgment, in milliseconds |
| `calls`, `failedCalls` | The provider calls the judgment made, failed ones included, and how many of them failed; `failedCalls` is at most `calls` |
| `usage` | `inputTokens`, `outputTokens` and, when the calls reported one, `costUsd`: the usage of the calls that reported one, a failed call's included when its reply reported counts; absent when none did |
| `costComplete` | Whether every call reported a cost |
| `result` | The result of the judgment, as `Quorum.judge` returns it: the case's finding in `kept`, `discarded` or `unreviewed` with its votes, and `meta.judged`, the one finding the panel was given. It is read as a review's result is: [A verdict](../95-reference/20-json-result.md#a-verdict) and [meta](../95-reference/20-json-result.md#meta) |

A judgment is known by its **key**, the JSON of the array `[fingerprint, case, trial, arm]`, as a review is by `[fingerprint, case, trial]`: the three arms of one case, trial and configuration are three records that differ in `arm` alone. A line is a record of a panel run only if it holds an `arm`, and of a patch run only if it holds none. A line of the other kind, or with an arm this quorum does not know, refuses the directory as any other line that is no record does: `results.jsonl: line 3 is not a record of this run`.

The arms have a code word, which `results.jsonl` holds, and a word, which the reports write:

| Code word | Word | The judgment |
| --- | --- | --- |
| `off` | `off` | The panel as it is today |
| `off-again` | `off again` | The requests of `off` built again, which measures the panel's own noise |
| `on` | `on` | The same finding judged with related code read at the case's read commit |

**The panel fingerprint.** A panel suite's configuration is known by its panel fingerprint: the HMAC-SHA-256, under the run's salt, of a form of the resolved configuration that holds the settings that can change a judgment and nothing of the finder, since a judgment runs no research. A patch suite's fingerprint is as [The fingerprint](#the-fingerprint) says, and none of this moves it. The panel form holds:

- `kind: panel`, so a configuration's panel fingerprint is never its patch one, and a patch run's records never match a panel run's under one salt;
- `concurrency`, `auto` when the config sets none, `maxReviewTokens` and `reviewTimeoutMs`, as a review applies them, defaults filled in;
- `exclude`, when the config lists a pattern, and `send`, when it lists a file;
- each profile that runs, in order, as it resolves: its id, vote template, lenses (each with its `id` and its question), policy and `failOn`, its guidelines, each by its text and its hash, its review rules and `requireRule`, and `changedLinesOnly` when it sets it. A profile of your own, one that `extends` a built-in profile (its lenses and the rest as inherited) and a built-in profile are held alike;
- each lens's provider, written out as a patch fingerprint writes a provider: every field but the key;
- `relatedRules`, the version of the rules that pick related code, which the votes of the `on` arm depend on: a change to a rule moves every panel fingerprint, so the records of two rule sets never mix (`--config: the settings of a.yaml changed since the run began: name a new --out`). A patch fingerprint holds neither the version nor a lens's `relatedCode`.

It leaves out whatever only the finder reads: the research provider, the research prompt, the `doNotReport` text and the profile's `do-not-report` documents, a profile's `maxFindings` and the config's, `findingsCap` and `partTokens`. It leaves out, as a patch fingerprint does, `maxScannerIssues` and the `testCoverage` of a profile and of a lens: `best-practices` is held less its `testCoverage`. It holds a lens's `relatedCode`, which a vote reads, so a configuration whose lenses ask for related code is another panel from one whose lenses do not, and the panel fingerprint of the built-in `security`, `code-review` and `performance`, whose lenses ask for it, is not the one a quorum before them gave. So two configurations that differ only in what the finder does are one configuration for a panel suite, and are refused as duplicates, the way two configurations that resolve alike are for a patch suite: `--config: b.yaml has the same panel as a.yaml: a panel suite runs no research, so the finder's settings do not count, and a QUORUM_* variable overrides every configuration alike`. The form holds a provider's every field, a credential in a header or a query included, so it is only ever hashed: `run.json` holds the fingerprints and never the settings, and [The fingerprint](#the-fingerprint) says why it is still kept readable by its owner only.

### Reading a panel report

A panel report is written as `report.md`, with the same numbers as `report.json`, and read as [the report of a patch run](#reading-the-report) is: the counts and the two hashes first, then each configuration's arms in one table, the arms paired, the related code the `on` arm was given, the configurations compared when there are several, and the lenses' error correlation. A run re-scored since it began has the one more line a patch run has ([Re-scoring](#re-scoring)), which says its judgments, of the same findings, are scored under the scoring hash above: the review hash, which holds what a judgment reads, did not move. This excerpt is made up, to show the shape, and no run produced it: five cases, three true and two false, one trial, one configuration. The counts are those of a run in which `on` clears the false finding it was given related code for and loses a true one, and the lines of `## Paired arms` and `## Related code` are written the way the report writes them; the interval of a line is left out here, as `[..]`:

```text
# quorum bench: findings

quorum <version>; a panel suite of 3 true findings and 2 false ones; trial 1; arms off, off again and on.

| Configuration | Arm | Judgments | True kept | False kept | Unreviewed | Incomplete | Tokens per judgment, median / total | Latency, p50 / p95 | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | off | 5 of 5 | 66.7% [20.8%, 93.9%] over 3 cases | 50.0% [9.5%, 90.5%] over 2 cases | 0 | 0 | 100 / 500 | 1.0s / 1.0s | $0.0050 |
| 1 | off again | 5 of 5 | 66.7% [20.8%, 93.9%] over 3 cases | 50.0% [9.5%, 90.5%] over 2 cases | 0 | 0 | 100 / 500 | 1.0s / 1.0s | $0.0050 |
| 1 | on | 5 of 5 | 33.3% [6.1%, 79.2%] over 3 cases | 0.0% [0.0%, 65.8%] over 2 cases | 0 | 0 | 140 / 700 | 1.2s / 1.4s | $0.0070 |

## Paired arms

- 1, off again against off, true findings: 0.0 points [..]; 0 lost, 0 gained, 3 tied; p = 1.0000, mid-p 1.0000
- 1, off again against off, false findings: 0.0 points [..]; 0 cleared, 0 newly kept, 2 tied; p = 1.0000, mid-p 1.0000
- 1, on against off, true findings: -33.3 points [..]; 1 lost, 0 gained, 2 tied; p = 1.0000, mid-p 0.5000
- 1, on against off, false findings: -50.0 points [..]; 1 cleared, 0 newly kept, 1 tied; p = 1.0000, mid-p 0.5000
- 1, on against off, true findings, given related code: -50.0 points [..]; 1 lost, 0 gained, 1 tied; p = 1.0000, mid-p 0.5000
- 1, on against off, false findings, given related code: -100.0 points [..]; 1 cleared, 0 newly kept, 0 tied; p = 1.0000, mid-p 0.5000

## Related code

The related code was picked by the rules 0123456789ab, at their starting values, which were written from measurements on quorum's own TypeScript, the repository of these false cases, and checked unchanged on them by a dry run before the first run of the on arm: read this recall as optimistic.

- 1, retrieval recall: 1 of 2 false cases, 1 of 2 locations; 0 refuted by no code, 0 in the change
- 1, given related code: 3 of 5 cases, 2 true and 1 false
- 1, discards that quote related code: 2 of 6 discards by a vote that was shown related code
```

**The table** has a row for each configuration and each arm. A judgment is a case, a trial and an arm, and the columns are the patch table's, with the rates the panel's own:

| Column | What it holds |
| --- | --- |
| Judgments | The judgments recorded for the selected cases, trials and arms, of those planned: the cases times the trials, for one arm |
| True kept | The share of the true cases whose finding the panel kept, with its 95% Wilson interval and the number of cases it is over: higher is better |
| False kept | The share of the false cases whose finding the panel kept, its false alarms, with its interval: lower is better. It reads `n/a` when the selection holds no false case |
| Unreviewed | The judgments whose verdict is unreviewed: failed votes could have lifted the finding to a level, so the panel neither kept nor discarded it, or a record that holds no verdict for the finding at all, as only a record a person edited can, which reads unreviewed with no vote |
| Incomplete | The judgments with a gap or an unreviewed verdict |
| Tokens, Latency, Cost | As the patch table writes them, over the judgments of the row |

**True kept and false kept.** A case scores, in each arm, the share of its counted trials whose panel kept its finding. The rate of a row is the mean of those scores over the true cases, and over the false cases, so a case counts once however many trials it has, and the interval is over the cases, as [The interval](#the-interval) says: it narrows as the suite grows, and not with more trials. A panel that keeps everything has a true kept of 100% and a false kept of 100%, so read the two together.

**Why an unreviewed judgment is left out.** Its verdict is neither a keep nor a discard, so counting it either way would move a rate by an answer the panel never gave. It is left out of its case's score, and the case scores over its other trials. It shows in the Unreviewed and Incomplete columns, and a case with no counted trial in an arm is left out of that arm's rates and of the pairs that arm is in.

**The paired lines.** For each configuration, one line for the true findings and one for the false ones sets `off again` against `off` on the cases both arms scored, and two more pairs of lines set `on` against `off`, as **On against off**, below, says:

- **The difference** is the compared arm's rate less the reference's, in points, with the 95% interval beside it.
- **The counts** are the cases whose score fell, rose or tied. For true findings a case that fell is **lost**, and one that rose **gained**; for false findings a case that fell is **cleared**, and one that rose **newly kept**. A rate can move with no case moving much, so the counts say how many cases it moved on.
- **p** is the exact two-sided sign test over the cases that moved, ties left out. **mid-p** is that p less the probability of the split observed, so it is never above the p and is the less conservative of the two. With few cases that moved the exact p cannot go low: one case that moved gives p = 1.0000 and mid-p 0.5000, so the mid-p is written beside it, to say how the split stands. Neither is a verdict by itself, and a line with no case scored in both arms reads `no case scored in both arms`.

**On against off.** `on` is the panel with related code, and `off` the panel as it is, so these are the lines that measure the change. There are four of them for each configuration, each with the counts, the p and the mid-p above:

- **On every case,** one line for the true findings and one for the false ones, over the cases both arms scored. A true finding the panel stops keeping is **lost**, and a false one it stops keeping is **cleared**.
- **On the common subset,** the same two lines, with `, given related code` after `findings`, over the cases whose `on` judgment gave the finding related code: a vote of a lens that asks carried an excerpt in a recorded trial. A case the rules found nothing for, or whose excerpts no vote had the room for, reads as `off` in `on`, and a line over every case counts it as a tie, which dilutes the effect of the cases that were given some. The subset leaves them out. It reads `no case scored in both arms` when no case was given any, and it is the line to read for what related code does where it is given, as the line over every case is the one to read for what turning it on does to a suite.

Neither is read alone: `off again against off` is the noise floor, how far the same lines move when nothing changed, and an effect of `on` is one that clears it.

**The related code.** `## Related code` follows the paired lines when a configuration's `on` judgments hold related code, which is when a profile of its cases has a lens that asks, and gives, for each configuration, three lines, each counting what the third arm did:

- **Retrieval recall** counts the false cases whose `refutedBy` names a location outside the change, and how many of them an excerpt a vote of a lens that asks was shown overlaps, by the cases and by the locations: `1 of 2 false cases, 1 of 2 locations`. A case that names no refuting code is `refuted by no code`, and one whose every location is in the change, which the related code never reads (the cited file of a paths case, the touched files of a range case), is `in the change`, each counted apart and in neither number. It is worked out from the excerpts' places, never their text, and a case counts once however many trials it has, as reached when any trial's votes were shown an excerpt that reached.
- **Given related code** counts the cases judged with related code, and the cases a vote of a lens that asks was given an excerpt for, by the case's label: `3 of 5 cases, 2 true and 1 false`. The cases whose profile has no lens that asks hold none, and are in no count.
- **Discards that quote related code** counts the discarding votes of the `on` arm that carried an excerpt, over every trial, and those of them whose reasoning repeats a code row of an excerpt the vote carried: a row of at least 16 characters with a letter, header and marker rows never counted. A discarding vote of a lens that asks and was shown nothing could quote no row, so it is in neither number, and the share is over the votes that could. It is found by code, printed nowhere, and kept in the result as a fact about the reasoning, which `report.json` does not hold: it says how often a refutation already rests on what the vote was shown.

The section opens with the version of the rules that picked the related code, the first 12 hex digits of `relatedRules`, and where those rules come from. **A recall on the `findings` suite may read as optimistic:** the rules ship at their starting values, which were written from measurements on quorum's own TypeScript, the repository the false cases of `findings` come from, and checked unchanged on them by a dry run before the first `on` run. So on that suite the report says to read the recall as optimistic, and on any other suite it says the rules are their starting values and no case of that suite set them, so its recall is a measure of the rules as they were written ([Tuning the rules](#tuning-the-rules)).

**The noise floor.** `off again` judges each finding twice with nothing changed, so its lines are the panel's own noise: how far a rate moves by chance alone. A change to the panel is an effect only where it moves a rate by more than that, and its interval clears the floor's. **An interval that holds 0** is one whose range of differences includes no difference at all: the cases do not tell the change from none. A floor whose every case tied still has a width, `0.0 points [-65.8, +65.8]` over two cases, and never `[0.0, 0.0]`: with nothing seen to move, two cases are too few to rule a large difference out. It narrows with more cases.

**A provider's cache of replies.** The `off` and `off again` arms send requests built alike, digest for digest, but every fence carries a nonce of its own, so the bytes of two such requests differ. A cache keyed on a request's exact bytes never answers `off again` from `off`. One that matches requests by their content less such markers, a semantic cache, can: it gives `off again` the first arm's answers, and the floor reads zero. A floor of exactly 0 over many cases, every case tied, means such a cache or a deterministic model, and it does not then measure the noise a panel has when it samples.

**Newcombe's interval, and several trials.** The interval is Newcombe's method 10 for a difference of two paired rates, which joins the two arms' Wilson intervals through the correlation of their scores, with a continuity correction. With one trial each score is 0 or 1 and this is the method as published. With several trials the case stays the unit: a case's trials are averaged first, and the same method runs over the cases' mean scores, never over the trials as if they were independent cases. That form is closed, so a re-scored run gives the same numbers, and it leans wide for a fractional score, which keeps the error on the side of not claiming an effect.

**The comparisons with the reference.** With two configurations or more, each configuration after the first gets, in each arm, a line for true kept and one for false kept, as [The comparison lines](#the-comparison-lines) describe: the cases both scored, the mean difference, the cases better, worse and tied, and an exact sign test, resolved when p is below 0.05. A higher true kept is better and a lower false kept is better. Each line is its own test, and a sentence follows when none resolved, as it does for a patch run.

**The inter-voter error correlation.** Every finding of a panel suite is of known truth, a true case's finding true and a false case's false, so each configuration and arm gets a line of [the lenses' error correlation](#the-inter-voter-error-correlation), over the judgments of the arm, whatever their profile.

**`report.json`** holds the same numbers, as fractions from 0 to 1 and never as percentages, and never text a model wrote:

| Field | Holds |
| --- | --- |
| `kind` | `panel`: a patch report's `report.json` has no `kind` |
| `suite`, `quorum`, `reviewHash`, `scoringHash`, `firstScoringHash`, `trials` | As a patch report's |
| `arms` | The arms of the run, by code word: `off`, `off-again`, `on` |
| `relatedRules` | The version of the rules that picked the related code of the run's records, the digest whose first 12 hex digits `## Related code` names |
| `trueCases`, `falseCases` | The selected cases of each label |
| `configurations` | Each configuration's `index`, `path`, `arms` and `relatedCode`. For each arm: `arm`, `judgments`, `planned`, `trueKept` and `falseKept` (each `{ value, low, high, cases }`, or `null`), `unreviewed`, `incomplete`, `tokens`, `latencyMs` and `costUsd`. `relatedCode` is `null` when no `on` judgment holds related code, else `{ retrieval, given, discards }`: `retrieval` is `{ eligible, reached, locations, reachedLocations, noCode, inChange }`, `given` is `{ cases, trueCases, falseCases }` (the cases given an excerpt are `trueCases` plus `falseCases`, of the `cases` judged) and `discards` is `{ flagged, quoting }`, the discarding votes that carried an excerpt and those of them that quote one |
| `paired` | The paired lines: `configuration`, `compared`, `reference`, `subset` (`given` for a line over the common subset, and absent for a line over every case), `label`, `cases`, `difference`, `low`, `high` (`null` with no case), `lower`, `higher`, `tied`, `p` and `midP` |
| `comparisons` | The comparisons with the reference: `configuration`, `arm`, `measure` (`true-kept` or `false-kept`), `difference`, `better`, `worse`, `tied`, `p` and `resolved` |
| `cases` | Each case's `id` and `label`, and for each configuration its score in each arm by code word, `{ recorded, counted, kept, incomplete, tokens }`, or `null` for an arm with no judgment: the inputs of every line. An `on` score of a case whose profile has a lens that asks also holds `given`, whether a recorded trial's votes carried an excerpt, and, for a false case with a refutation outside the change, `reached` |
| `independence` | For each configuration and arm: `configuration`, `arm`, `findings`, `pairs`, `meanPhi`, `lenses` and `effectiveVotes` |

### Tuning the rules

The rules that pick related code, which names of the cited row to look up, which patterns read a definition or a function, and the starting values that cap them ([What the rules read](./88-related-code.md#what-the-rules-read)), were written from measurements on TypeScript, and the other languages' patterns are pinned by fixtures and not yet measured. A suite's false cases measure them for free: each says in `refutedBy` where code that the change does not show refutes the finding, so whether the related code reaches that code needs no model, and the dry run computes it.

**The dry run on the false cases** shows each one, reached or not, and what it was shown, so the rules can be read against the cases before any judgment is paid for:

```bash
quorum bench --dry-run --clones clones -c a.yaml --case path-join-checked --case upload-name-checked findings
```

```text
Retrieval recall, with no model, at each configuration's budgets:
  configuration 1 (a.yaml): 1 of 2 false cases reached, 1 of 2 locations; 0 refuted by no code, 0 in the change
    path-join-checked: reached src/lib/paths.ts:9-31; shown src/lib/paths.ts:9-31, the definition of safeJoin; src/api/routes.ts:24-31, a caller of serve; left out 1 name the change defines
    upload-name-checked: not reached; shown src/api/routes.ts:118-125, a caller of serve; left out 2 names too common, 1 excerpt past a vote's room
```

Read each case as the rules' pick against the code that refutes the claim:

- **Reached** says an excerpt overlaps a refuting location, which only shows the code was there. Read the rest of the line for what else the votes would be shown: a caller that lands on the call, and not on an import or a reference, is the rules working, and a line of callers that are not calls says the climb to the function around the cited row, or the ranking of its call sites, is the thing to look at.
- **Not reached** with what it was shown says what took the place of the refutation: the definitions or callers that ranked first. A refutation in a test file, a vendored file, a file over 1 MiB or a language the table does not know is never read by design ([The files never read](./88-related-code.md#the-files-never-read)), and those cases are not a rule to fix.
- **Left out**, after what was shown, gives the counts the rules left out beside it, in the same words: `1 name the change defines`, `2 names too common`, `1 excerpt past a finding's 4 definitions and 3 callers`, `1 excerpt past a vote's room`. It is where a near miss reads: a refutation that was found and cut by a cap or by a vote's room points at that starting value, and a line with no `left out` part had nothing left out.
- **Shown nothing** gives the reasons the rules counted, in the words of a finding's line under a review: `its file is one related code does not read`, `2 names too common`, `no function around the cited row`, `its lookup failed`, `1 excerpt past a vote's room`.

A configuration's budget is the one its estimate gives the lenses that ask, the largest of them. The estimate bounds a vote on the largest section and the longest finding, so a run can show a vote more than the dry run does and never less, and the dry run's recall is a lower bound of the run's. A voter whose room is smaller than the largest is shown less than the line says.

**A change of the rules moves their version.** A starting value or a pattern is code, and the version is a digest of the language table and the starting values, so a change shows as another `relatedRules` in the report and as another panel fingerprint for every configuration: a run directory made under one version refuses the other (`--config: the settings of a.yaml changed since the run began: name a new --out`), and the `on` records of two rule sets never mix. A tuned rule is therefore a new run of the `on` arm, and the `off` arms of the old one are not reused with it.

**The rules freeze before the first `on` run.** Tuning on the false cases is the only tuning there is, done once, with the dry run, before anything is judged; the measurement then runs on rules that no longer move. The dry run on `bench/findings`' false cases ran before the first `on` run and changed nothing, so the rules ship at their starting values, which were written from measurements on quorum's own TypeScript, the repository those cases come from. A recall on those cases may read as optimistic for that reason, though no rule was fitted to them, and the report says so; on a suite of your own it measures the rules as they were. Tuning a rule after a run to raise the recall of the next one is fitting the measurement, and the version says it happened.

### Clones

The code a case is about is read from a clone you made, under the directory you name for the clones. A case's `repo` gives the place of its clone, `<dir>/<host>/<owner>/<name>`: `https://github.com/example/project` is read at `<dir>/github.com/example/project`, and a trailing `.git` of the name is dropped. Each clone is a repository of its own, with its own `.git`, which you make and which quorum only reads.

**Quorum never fetches.** Every git call is made with no network protocol allowed and with git's lazy fetch off, so nothing a clone lacks is ever brought in, and a read of an object the clone lacks fails closed:

- **A clone, or a commit, that is missing** is no failure of the case: it is reported with what to fetch, below.
- **A partial clone** (`--filter`) lacks the blobs a read needs, and git would fetch them as it went. Quorum does not: the read fails with git's error, which stops the run with the case named, and the clone holds the same objects after as before. Make a full clone of the commit, which the script below does.
- **A directory with no `.git` of its own** is a missing clone, though it sits inside another repository, which is never read: a clones directory kept in a dotfiles repository, or a fetch that made the directory and failed, reads as a clone to fetch. A directory whose `.git` is no repository, so that git finds the one above it, is refused: `cases.0.change: github.com/example/plain is not the top level of a repository: make the clone with the bench page's script`.
- **A `.git` that is a file, and a directory that is a link,** are refused, since each names a repository elsewhere on the disk: a worktree's and a submodule's `.git` is a file that points at one, and a link at the clone's place may point anywhere. The script below makes neither: `cases.0.change: github.com/example/worktree's .git is a file, as a worktree's or a submodule's is: make the clone with the bench page's script`, `cases.0.change: github.com/example/linked is a symbolic link: make the clone with the bench page's script`.
- **An object format that is not the commit's** is refused: `cases.0.change: github.com/example/hashed names its objects with sha256, and the case's commit has 40 hex digits`.

The change is read as [`--range`](./15-sources.md#a-range-of-commits) reads `<base>...<commit>`, or as [`--path`](./15-sources.md#the-files-at-a-commit) reads the paths at `--at <commit>` with the default skips off, with no `exclude` and no `send` of its own: each configuration's apply when the case is judged, so one read serves every configuration, arm and trial. The lines of each file of `refutedBy` are counted in the clone, at the commit the change is read at: the case's commit for `paths`, and for a `range` its merge base, the base.

**The reader of related code** is opened on the clone as the case is read, at that same commit, and lists its files once. The `on` judgments of the case read the clone again through it, a lookup of names and the files it picks, by id and never fetched, so no other judgment reads a clone. A commit it cannot read, such as a partial clone's missing blob, is refused then, before any call and in the reader's own words: `cases.0.change: related code cannot read the commit 3333333 it is read at (<why>): fetch the commit's objects whole`. A commit whose kept file names pass 16 MiB is refused there too, and no fetch cures it, so its fix is to leave the case out: `cases.0.change: related code would list more than 16 MiB of file names at 3333333, more than quorum reads: leave the case out with --case`. A refusal of the git sources, such as git older than 2.41 or a repository another user owns, is reported in the sources' own words.

**What to fetch.** A run needs a commit's clone before it starts, and the dry run lists what each missing clone or commit takes, one line for each clone and commit, the larger depth kept: a repository written with and without `.git` is one clone, so one line:

```text
  https://github.com/example/project 3333333333333333333333333333333333333333 1
  https://github.com/example/project 2222222222222222222222222222222222222222 2
```

The commit is always the case's own `commit`. Its depth is 1 for a `paths` case, and 2 for a `range` case, whose base is the case's commit's parent, so the history of depth 2 brings it with the commit. A clone fetched at depth 1 for a `range` case is asked for its commit again at depth 2, never for its base: once deepened, the case reads.

**A base that is not the commit's parent.** A `range` case whose base the clone lacks, while the clone holds a parent of the commit that is not that base, cannot be fetched by the lines above, which reach one commit back: `cases.0.change: the base 2222222 of the case is not in the clone of https://github.com/example/project, and is not the parent of 3333333: fetch the history between them by hand`. Deepen the clone by hand, with a `git fetch --depth <n> origin <commit>` whose depth reaches the base, and run again.

**The script.** `fetch-clones.sh` reads the dry run's lines from its standard input and makes each clone under the directory it is given, then fetches the commit at its depth. It is your command, and quorum never runs it:

```sh
#!/bin/sh
# Fetch what quorum bench --dry-run lists, into the clone layout it reads:
#   quorum bench --dry-run --clones <dir> <suite> | sh fetch-clones.sh <dir>
set -eu
clones=$1
grep -E '^  https://[a-z0-9.-]+/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+ [0-9a-f]{40}([0-9a-f]{24})? [12]$' |
while read -r repo commit depth; do
  place=${repo#https://}
  case "/$place/" in */./* | */../*) echo "skipped: $repo" >&2; continue ;; esac
  dir="$clones/${place%.git}"
  if [ ! -e "$dir/.git" ]; then
    git init --quiet "$dir"
    git -C "$dir" remote add origin "$repo"
  fi
  git -C "$dir" fetch --quiet --depth "$depth" --no-tags origin "$commit"
done
```

It runs a full fetch of each commit, never a partial clone, and only the lines of the dry run that name an `https://` repository, a commit of 40 or 64 hex digits and a depth of 1 or 2 are used: the rest of the output is left alone. It is the person's command, never quorum's.

### Running a panel suite

A panel suite is run by the same command, with `--clones` naming the directory that holds the clones its cases are read from ([Clones](#clones)):

```bash
quorum bench --clones clones findings
```

`--clones` is required for a panel suite, since it reads its cases from clones, and refused for any other. Each refusal is exit `2`, before any call and with nothing written, and an empty value, which is a mistake in the command line, prints the usage after it:

```text
Error: --clones: a panel suite reads its cases from clones: name the directory that holds them
Error: --clones: is for a panel suite, and bugs is a patch suite
Error: --clones: must name a directory
```

`--report-only` reads no clone and needs no `--clones`: it reports what the run directory records. The directory is read as written, a relative one from the working directory, and the plan names it as it was given.

The other flags are a patch run's, with a **judgment**, a case, a trial, a configuration and an arm, where a patch run has a review, and these meanings:

| Flag | In a panel run |
| --- | --- |
| `-c, --config <path>` | A configuration to compare, the first the reference, as for a patch suite. **Every configuration must run the profile of every selected case**: a judgment is a case, a configuration and an arm, and rates over configurations that judged other cases would not compare. A configuration that does not is refused, naming the case and the configuration |
| `-p, --profile <id>` | Run only this profile in every configuration, as in a patch run. A selected case whose profile it leaves out is refused as a configuration that does not run it, so choose the cases with `--case` too |
| `--case <id>` | Judge only this case. A case left out is not read, not checked and not reported, so a clone that lacks something for another case does not stop the run |
| `--trials <n>` | The trials of each judgment, from 1 to 100: the suite's `trials`, else 1. Each trial judges every selected case with every configuration in all three arms |
| `-j, --jobs <n>`, `--max-run-tokens <n>`, `-o, --out <dir>` | As for a patch run; `--max-run-tokens` counts the tokens as each judgment's own cap does |
| `--retry-incomplete`, `--report-only`, `--dry-run` | As for a patch run, over judgments |

**A configuration that turns related code on is refused,** before any call, exit `2`, at `relatedCode`:

```text
Error: relatedCode: is on in the configuration, and a panel suite's arms turn related code on and off themselves: turn it off in the configuration
```

The arms turn related code on and off themselves: `on` gives each case's reader to the votes of the lenses that ask, and the other two arms give none, so a configuration whose own switch is on would make every `off` judgment refuse for want of a reader. Turn the switch off in the configuration. The flags the built-in lenses carry stay as they are, and decide which votes of the `on` arm carry related code (`security`'s `reachability` and `defenses`). A patch suite refuses the switch too, in its own words: [Related code](./88-related-code.md#turning-it-on).

**The dry run** does everything a run does before its first call, and stops there: the suite is validated, each configuration is loaded and built, the run directory is checked, and each selected case is read from its clone and checked against each configuration, with no model called and nothing written. It adds to the plan the line of the clones, and a line for each commit that is missing, which is what [the script](#clones) reads. A dry run exits `0` with clones missing:

```bash
quorum bench --dry-run --clones clones -c a.yaml -c b.yaml --trials 3 findings
```

```text
Suite findings (a panel suite): 3 of 3 cases, 2 true findings and 1 false one
Clones under clones: 2 of 3 cases ready; to fetch:
  https://github.com/example/project 3333333333333333333333333333333333333333 1
Configurations:
  1. a.yaml (reference)
     security: panel local-model @ http://localhost:11434
  2. b.yaml
     security: panel other-model @ http://localhost:11434
Arms: off, off again, on
Trials: 3
Judgments: 54 planned, 0 recorded, 54 to run, at most 1 at a time
Retrieval recall, with no model, at each configuration's budgets:
  configuration 1 (a.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change
    path-join-checked: reached src/lib/paths.ts:9-31; shown src/lib/paths.ts:9-31, the definition of safeJoin; left out 1 name the change defines
  configuration 2 (b.yaml): 1 of 1 false case reached, 1 of 1 location; 0 refuted by no code, 0 in the change
    path-join-checked: reached src/lib/paths.ts:9-31; shown src/lib/paths.ts:9-31, the definition of safeJoin; left out 1 name the change defines
Run directory: quorum-bench/findings
Dry run: no judgment was run, and nothing was written.
```

The judgments are the cases times the trials times the configurations times the three arms. Each profile of a configuration names the provider of its panel, by model and origin, and no research provider, since a judgment runs no research. `Scoring:` follows `Judgments:` when `suite.yaml` is not the one the run began with, as for a patch run ([Re-scoring](#re-scoring)). The fetch lines are the ones the script of [Clones](#clones) reads, so the two commands chain, the dry run's stdout into the script, and the run follows once it has fetched:

```bash
quorum bench --dry-run --clones clones findings | sh fetch-clones.sh clones
quorum bench --clones clones findings
```

**The retrieval lines** are the dry run's measure of how far the rules reach, worked out with no model, after the `Judgments:` line and, when it is there, the `Scoring:` line. For each configuration, with the rules and the budgets a run would give it, they say how many false cases the related code a vote of a lens that asks would be shown reaches, by the cases and by the locations of their `refutedBy`, and count apart the false cases that name no refuting code and those refuted by code in the change, which the related code never reads. Under a configuration's line, the dry run alone adds a line for each case that can be reached: `reached` with the locations that were, or `not reached`, and, for both, every excerpt it was shown, a caller as well as a definition, each with its place and the name it answers, then `left out` with the counts the rules left out beside them when there are any, or `shown nothing` with the reasons the rules gave. The budget is the estimate's for the case's profile, the largest of its lenses that ask: a run can show a vote more than the dry run does and never less, so the dry run's recall is a lower bound of the run's, and a voter whose room is smaller than the largest is shown less than the line says. A selection that holds no false case with a refutation outside the change has no such line, and nor does `--report-only`, which reads no clone. [Tuning the rules](#tuning-the-rules) says what to read in them.

**A run** prints the same plan on stderr, with each configuration's retrieval line and no line for a case, then a line for each judgment that finishes, counted against the judgments it has to run, then the Markdown report on stdout, which it also writes as `report.md` and `report.json` in the run directory ([Reading a panel report](#reading-a-panel-report)):

```text
[1/54] trial 1, case exec-shell, configuration 1 (a.yaml), arm off: a true finding, kept by 3 of 3 lenses; 41s
[2/54] trial 1, case exec-shell, configuration 1 (a.yaml), arm off again: a true finding, discarded, kept by 1 of 3 lenses; 38s
[3/54] trial 1, case exec-shell, configuration 1 (a.yaml), arm on: a true finding, kept by 3 of 3 lenses; 52s
[4/54] trial 1, case exec-shell, configuration 2 (b.yaml), arm off: a true finding, kept by 2 of 3 lenses; 1 gap; 1m12s
[5/54] trial 1, case path-join, configuration 1 (a.yaml), arm off: a false finding, unreviewed, 1 of 3 votes failed; 1 gap; 2m05s
[6/54] trial 1, case path-join, configuration 1 (a.yaml), arm off again: failed: local: its one call failed (network): check that the server at its origin is running
local: request to http://localhost:11434 failed (ECONNREFUSED)
```

The numbers are an example. The lines follow the plan's order, which is by trial, then case, then configuration, then arm, and with `--jobs` above 1 they come in the order the judgments end. A line says, after the configuration and the arm:

- **`a true finding`** or **`a false finding`**: the case's label, which the panel is not told.
- **The verdict:** `kept by <k> of <m> lenses` for a finding the panel kept, `discarded, kept by <k> of <m> lenses` for one it discarded, and `unreviewed, <x> of <m> votes failed` for one whose failed votes could have lifted it to a level.
- **`<g> gap(s)`,** when the judgment has some: the gaps of its `meta.incomplete`.
- **The time,** as every line writes a duration.
- **`failed: <message>`** in place of all of these for a judgment that failed: no vote was cast and a voter's provider was found down, or its record would be over 16 MiB. The message is the error as the review command prints it, its first line here and each further line, as the provider's own words, on a line of its own. It is not recorded, the others run, and the next run runs it again.

**A run refuses a case it cannot read,** before it writes anything. Each selected case whose clone lacks something is one issue, exit `2`, and it names the dry run:

```text
Error: findings/suite.yaml: cases.1: no clone of https://github.com/example/other at github.com/example/other under --clones: quorum bench --dry-run lists what to fetch
findings/suite.yaml: cases.2: the clone of https://github.com/example/project lacks the commit 3333333333333333333333333333333333333333: quorum bench --dry-run lists what to fetch
```

A case whose change is a `range` needs its commit's parent too, and a clone made at depth 1 holds the commit alone, so its refusal reads `the clone of <repo> lacks the commit <commit> or its parent: quorum bench --dry-run lists what to fetch`, and the dry run lists it at depth 2. `--case` leaves a case out of the check, so a run of the cases whose clones exist goes on while another's is yet to be fetched. The plan is on stderr before the refusal, with its clones line and its fetch lines.

**Resuming** is a patch run's: the same command, with the same `--out`, judges what the directory does not record, and `--trials` above the recorded ones adds the new trials. The plan counts `recorded` and `to run`, and a last line a killed run cut short is dropped, with `warning: results.jsonl: its last line was cut short, as a stopped run leaves it: that judgment runs again`. A resume reads the clones and validates every selected case again, as a run does, before it judges what is left. A suite whose case ids, trials or what a judgment reads (a case's repository, commit, change or finding) changed is refused: `run.json: the suite's case ids, trials, or the repository, commit, change or finding of a case changed since the run began: name a new --out`. A suite whose `suite.yaml` changed otherwise is scored again, with no call.

**`--retry-incomplete`** runs again the judgments that were recorded with a gap or an unreviewed verdict, and the later record replaces the earlier one in the report, as for a patch run. **`--report-only`** needs no `--clones` and reads no clone: it scores what is recorded under the suite as it is now and writes the reports, so its plan has no clones line.

**`--max-run-tokens`** stops the run from starting judgments once its judgments have spent that many tokens, and says how many did not run, and the next run runs them:

```text
--max-run-tokens: the run reached its cap of 50000 tokens (it spent 51234), so 31 judgment(s) were not run; the next run runs them
```

**An interrupt** (SIGINT or SIGTERM) starts no new judgment and cuts those in flight. The records are kept, the reports are written, and `interrupted` ends stderr. One that comes during the checks and the plan writes nothing, not even the run directory. A second signal exits at once.

| Code | Meaning |
| --- | --- |
| `0` | Every planned judgment is recorded, `--report-only` wrote the reports, or `--dry-run` checked everything and printed the plan, clones to fetch included |
| `2` | A usage, config or suite error: a flag, a `--clones` the suite's kind refuses, a suite that does not validate, a case a clone or a configuration refuses (a profile a configuration does not run, a finding the change does not hold, a configuration that turns related code on, a commit the reader of related code cannot read), a run, not a dry run, of a case that lacks its clone, or whose clone lacks its commit (a dry run lists what to fetch and exits `0`), two configs that resolve alike, or a run directory of the other kind of suite, of another run or with a file the bench cannot trust. Nothing was judged, and stdout is empty |
| `3` | A read or a write failed: of the run directory, such as `results.jsonl: cannot be written (EACCES)`, or of a clone, whose failure is git's own and names the case. The records already written stay |
| `4` | Some judgments failed, and are not recorded, so the next run runs them. Or `--max-run-tokens` left judgments unrun. A judgment with a gap or an unreviewed verdict is recorded, and is no failure |
| `130` | Interrupted: the records are kept and the reports are written, or nothing is written when it came during the checks and the plan |

These are the bench's codes for a patch suite, unchanged: it has no `1`, and its `4` means failed or unrun judgments where a review's means an incomplete one.

**Turn off a provider's cache of replies for a panel run.** The `off` and `off again` arms send requests built alike, digest for digest, but every fence carries a nonce of its own, so a cache keyed on a request's exact bytes never answers `off again` from `off`. A provider, a gateway or a proxy whose cache matches requests by their content less such markers, a semantic cache, can: it gives `off again` the answers of `off`, and the noise floor reads zero, so the panel looks steadier than it is, and the floor stops being the bar a change must clear ([Reading a panel report](#reading-a-panel-report)). Turn such a cache off in the provider's own settings before a panel run. A floor of exactly 0 over many cases, every one of them tied, is a sign that it was on, or that the model answers the same way each time. Quorum's own saved state plays no part: the bench never uses it, since it must call the model.

### Building a case from a saved result

A finding a review kept, discarded or left unreviewed, that you have read in the code and found true or false, is a case, and the saved result of the review holds most of it. Write a result with [`--output json=<path>`](./10-cli.md#files). No command builds the case: you write it in the `suite.yaml` of a panel suite ([A panel case](#a-panel-case)).

1. **The commit and the change** are in the result's `meta.source` ([The source](../95-reference/20-json-result.md#the-source)):
   - A path review, whose `kind` is `paths`, gives the `commit` its files were read at. The case's `commit` is that one, and its `change` is `{ paths: [<the finding's file>] }`: the one file, which is the section of the diff its voters read the finding in.
   - A range, whose `kind` is `range`, gives its `head` and its `base`. The case's `commit` is the `head`, and its `change` is `{ range: <the base> }`.
   - A local, staged or diff source, whose `kind` is `local`, `staged` or `diff`, names no commit that holds its change, and makes no case. Commit the change, and review that commit as a range or by its paths.
2. **The finding** is a verdict of the result's `kept`, `discarded` or `unreviewed` list. Its `profile`, `file`, `category` and `summary` are the case's `finding.profile`, `file`, `category` and `claim`, as the result holds them, already cleaned and capped, and its `rule`, which a verdict holds when it cites one, is the case's `finding.rule`, which a profile that requires a rule needs. A verdict's `line` is the quote's line when the harness moved the finding there, so set the case's `line` to the row of the code the claim describes, which you read at the commit: `git show <commit>:<file>`.
3. **What you add** is the case's `id`, the repository, `repo`, the label and the refutation, and a `date` and a one-line `note` for people. A finding you found false is `label: false` with `labelSource: hand`, and its `refutedBy` locates the code that refutes it, in a file of the repository at the commit the case is read at, which the change does not show. A finding that is true is `label: true`, with `labelSource: advisory` when a published advisory names its flaw, and `hand` when you read it so.
4. **Check the case.** `quorum bench --dry-run --clones <dir> --case <id> <suite>` reads it from its clone and checks it with no model: the finding's file is a section of the change, its line a row of a hunk, each refutation a file that holds its lines, and each configuration runs the profile ([A panel case](#a-panel-case), [Running a panel suite](#running-a-panel-suite)).

A suite that others run is read from clones they fetch by commit id, so the commit of a case you share must be one they can fetch for as long as the suite is read: a commit that only a branch holds, one a rebase merge left off the main history among them, can stop being fetchable once its branch is deleted. Move such a case to the nearest public commit at which the cited row and every refutation read the same, as `bench/findings` does ([bench/findings](#benchfindings)).

This `jq` line prints each kept finding of a saved result with its commit and its change, one finding to a line, in tab-separated columns: the commit, the paths a path review read or the base of a range, the file, the line, the category and the summary. A source that makes no case prints nothing. Read `.discarded[]` or `.unreviewed[]` in place of `.kept[]` for the findings the panel discarded or left unreviewed:

```bash
jq -r '.meta.source as $s
  | select($s.kind == "paths" or $s.kind == "range")
  | .kept[]
  | [($s.commit // $s.head), (($s.paths // [$s.base]) | join(" ")), .file, .line, .category, .summary]
  | @tsv' result.json
```

Cases on code you do not publish belong in a suite of your own, outside any repository that others read.

### bench/findings

`bench/findings/` is the repository's own panel suite: one file, `suite.yaml`, of findings with known answers, with no `trials`, so a run takes one trial unless `--trials` says more. Every case's finding is the `security` profile's, since the cases come from advisories and from security reviews, so a configuration judges them through a profile whose id is `security`: the built-in one, or an entry named `security` in its `profiles`, which starts from the built-in and may change its lenses, its policy or its provider. A profile of another id does not run them, even one that `extends` `security`. The lenses of `code-review`, `performance` and `best-practices` stay unmeasured by this suite. Its cases ship no code, only a repository, commits, a location and a claim, so it carries no license text: the clone you make holds each project's code under that project's own license. Like the real-bug suite, it is in the repository and in no package, binary or image, and `src/bench/suites.spec.ts` validates it in the default test suite with the checks a run makes before it reads a clone, so with no model and no clone. To run it, use a clone of the repository, and point `quorum bench` at `bench/findings` with `--clones`: its cases name the repositories of the real-bug suite and quorum's own, so the dry run lists what to fetch for each ([Clones](#clones)).

- **The true cases** are 30, one for each bug case of `bench/bugs` ([The real-bug suite](#the-real-bug-suite)), each read the way a panel suite reads a finding. Its `id`, `repo` and `date` are the bug case's, and its `commit` is the commit that introduced the bug, whose diff is the bug case's patch. Its `change` is a `range` that starts at that commit's parent, or, for the three bug cases whose commit is the project's first and has no parent (opened, mysql-binuuid-rails and gokey), `paths` of the file of the bug's first location, whose all-added diff holds the whole file. Its finding is at the row of the operation its claim names, in the first location of the bug case that holds that row, since a vote reads that row and two on each side, with the first CWE id of the bug case's note as its `category`, the `security` profile, `label: true` and `labelSource: advisory`. A test checks each case against its bug case: the same id, repository, date and introducing commit, a line inside a location of the same file and on a row of a hunk of the patch.
- **The claim of a true case** is a field of its own, written from the bug case's `note` and never the note itself, which names the advisory and which no model reads. It is one line of at most 500 characters that names the flaw and where it is, and holds no advisory, CVE or CWE id: the note's text after its first `: ` up to its first `; `, with its first letter in upper case and a period at its end, edited by hand only where that text does not stand alone, as when it begins with a function's name or points at its commit. Such a claim is written more carefully than a finder's summary, so the true kept of these cases is the panel's rate on a well-written claim, and not on the finder's own words.
- **The false cases** are findings of quorum's own path reviews of `src/` that reading the code showed false, so they are public and ship in the repository: those the maintainer's reviews at the releases 0.9.0, 0.10.0 and 0.11.0 kept or left unreviewed, and every finding the review at 0.16.0 kept or discarded. A false case's `repo` is `https://github.com/this-is-tobi/quorum`, and its `change` is `{ paths: [<the cited file>] }` at the commit its run reviewed, or, for the earlier runs, whose results were not kept, at the release's own commit. Its `claim` and `category` are the finding's own, as the 0.16.0 result holds them; the earlier runs' claims and categories are written from the notes made when each finding was read, as a finder would word them, and such a case's `note` says that its claim is written from those notes. Its `line` is the row of the code its claim describes, with `label: false` and `labelSource: hand`. Its `refutedBy` locates the code that refutes the claim, read at the case's commit and outside the cited file, so the change never shows it; a finding that the threat model refutes, and no code does, holds none. **One case per distinct claim**: a claim that two runs made about the same code is one case, at the latest run's commit, so no claim counts twice. Four pairs of false cases share their refutation, each pair two claims on different rows: `quorum-016-lcov-68` and `quorum-016-lcov-85`, `quorum-016-test-coverage-342` and `quorum-016-test-coverage-344`, `quorum-016-beneath-113` and `quorum-016-beneath-158`, and `quorum-016-context-707` and `quorum-011-limits-100`. A change that clears one of a pair is likely to clear the other, so read a count of the cases that moved with the pairs in mind.
- **The public commit rule.** Quorum's main history is public, and a case's commit must be one that main or a release tag holds, so that the script of [Clones](#clones) can fetch it by its id. A run that reviewed a commit no public ref holds, a branch's commit that a rebase merge left off main among them, moves its case to the nearest commit of main at which the cited row and every `refutedBy` location read the same, and the case's `note` says so. The dry run reads the case at its commit, and refuses a line or a refutation that the file at that commit does not hold ([A panel case](#a-panel-case)), but only a person reading the row can say that it reads the same.
- **Notes and dates.** Each case holds a `date` and a one-line `note` for people. A true case's note names its advisory and its CWE: `<GHSA id> (<CWE id>): a true finding, the advisory's claim at the first location of the bench/bugs case of the same id`; a case that stands at a later location says which, and adds the operation's words, as in `at the second location of the bench/bugs case of the same id, where chmod sets the permissions`. A false case's note says which releases' reviews kept it, discarded it or left it unreviewed, and what refutes it, and, when its claim is written from the notes, that the run's own words were not kept.

**What the pilot can and cannot decide.** The suite is a first pilot: 30 true findings and fewer false ones, so each rate has a wide interval ([The interval](#the-interval)). By a computation made when it was planned, for 17 false findings the panel had kept, where the suite holds 12 such cases, and so optimistic, it can show a halving of false kept (a power of 93% when the panel is otherwise stable, 69% when 5% of the false cases are newly kept by chance) but not a cut of 30% (23% to 40%); it sees a loss of 20 points of true kept only 40% to 57% of the time; and it cannot show that a change loses nothing, which within a margin of 10 points takes 150 to 170 true findings. Those figures assume that `off` keeps the 12 again, so read its false kept first: the fewer of them it keeps, the less a change can clear, and the lower the power. The 11 other false cases, 10 the panel discarded once and 1 it left unreviewed, give a change little to clear: they show a change that makes the panel keep a false finding it had not kept. So a run of it can support leaving a change to the panel off, or growing the suite, and cannot support turning one on by default: that decision needs 150 to 170 true findings, to show that a change loses none. The noise floor of `off again` says how far a rate moves by chance alone, and a change is an effect only where it moves a rate by more ([Reading a panel report](#reading-a-panel-report)).

## Next

[Reports for GitHub](./80-reports.md) — the summary a pull request or a job summary shows, written from the public view, and the formats that follow it.

# Reports for GitHub

One review's result is written for GitHub in a few ways, each a format of `--format` (`-f`) and each from the [public view](../30-security/30-output-handling.md#the-public-view), so no sink a stranger reads holds a model's reasoning, a discarded finding, a model's name or the usage: a summary for a pull request or the job summary, the payload that `quorum post` posts, and SARIF for code scanning. This page lists the formats, says how a failed vote reads in each, describes the summary, the payload and SARIF, and says what each prints of a judge's result.

## The formats

| Format | What it writes | Public view only |
| --- | --- | --- |
| `text` | The review as a person reads it: [The report](./10-cli.md#the-report) | No |
| `json` | The whole result as JSON: [The report](./10-cli.md#the-report) | No |
| `brief` | One line of counts and code words: [The report](./10-cli.md#the-report) | No |
| `markdown` | The summary of the review, below | Yes |
| `payload` | The payload `quorum post` posts, below | Yes |
| `sarif` | SARIF for GitHub's code scanning, below | Yes |

A format marked public only renders the public view of whatever it is given, a full result included, so no way of calling it publishes the reasoning: [Public-only formats](../30-security/30-output-handling.md#public-only-formats). `--view` does not change it. The three that are not marked write what they are given, so `--view public` is what makes them the public view.

## How a failed vote reads

A finding's votes read `kept by <k> of <n> lenses`, then, when a vote failed, `, <f> vote failed: <why>` or `, <f> votes failed: <why>`. `<why>` holds what each failed vote failed with, in words quorum writes from the vote's `failure` alone and never a word a server or a model wrote, each distinct word once, in the order of the lenses: `kept by 0 of 3 lenses, 3 votes failed: a timeout, only reasoning`. A failed vote counts as a reject. The text report, the summary, a line comment of the payload and the message of a SARIF result write the same words, and so does the public view's, which keeps a vote's `failure`. Every profile's lenses read the same.

| A vote failed with | It reads |
| --- | --- |
| `http` | `an http 503 error`, or `an http error` when its `status` is none |
| `network`, `process`, `timeout`, `aborted` | `a network error`, `a process error`, `a timeout`, `aborted` |
| `refusal`, `invalid-response`, `unsupported`, `too-large` | `a refusal by the model`, `an invalid response`, `unsupported by its provider`, `too large for its model` |
| `truncated` | `cut off while reasoning` when its `noAnswer` is `thinking`, `cut off at the server's window` for `window`, else `cut off`: the words are true of a reply cut at its limit and of one cut on the way at a learned length |
| `no-answer` | `only reasoning` when its `noAnswer` is `thinking`, `an empty reply` for `empty`, else `no answer` |
| `token-cap`, `review-deadline`, `interrupted` | `stopped by the token cap`, `stopped by the deadline`, `stopped by the interrupt` |
| `provider-down` | `its provider down` |
| `unusable-reply` | `an unreadable reply` |
| `unknown`, or a vote that records no failure | `an unknown error` |

The JSON result holds the facts, `kind`, `status` and `noAnswer`: [A vote](../95-reference/20-json-result.md#a-vote).

## The summary

`-f markdown` writes the summary, which a CI job posts as a pull request comment or appends to its job summary. For a review of a range that kept one finding, left one unreviewed and had a gap, it is:

````markdown
<!-- quorum:summary:v1 -->
### quorum review

**exit 1, findings:** a gating profile kept a finding at or above its fail-on level

| Profile | Fail-on | Kept | Unreviewed | Discarded | Outside the diff | Coverage |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| security | high | 1 | 1 | 1 | 0 | 1 of 3 files reviewed, 1 in part, 1 not |

#### Findings

- **HIGH** security · `src/auth/login.ts` line 42 · `CWE-89` · kept by 3 of 3 lenses

  `SQL built from the request's id parameter reaches db.query`

  ```text
        41   const sql = 'SELECT * FROM users WHERE id = ' + id
     >  42 + db.query(sql)
        43   return rows
  ```

- **UNREVIEWED** security · `src/session.js` line 20 · `CWE-338` · kept by 1 of 3 lenses, 1 vote failed: a network error

  `Session tokens come from Math.random, which is not a cryptographic generator.`

  ```text
           -   return crypto.randomBytes(32).toString('hex')
     >  20 +   return Math.random().toString(36).slice(2)
        21   }
  ```

#### Gaps

- security, binary: the diff carries no content for a binary file

#### Files left out

- `assets/logo.png` (binary)

#### Flags

- hidden-characters at `src/session.js` line 20: `U+202E on 1 added line(s)`

---

quorum 0.6.0 · range `1f3a9c2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`...`7b2e4d0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
````

- **The first line** is the marker, `<!-- quorum:summary:v1 -->`, the only raw HTML the summary holds. It names the summary and its version, so a program can find its own comment. It proves nothing without its author: anyone can write the marker, so check who wrote the comment too.
- **The verdict** says what the exit code says, in the words of the last line of the text report: `exit 1, findings`, `exit 4, incomplete`, `exit 130, interrupted` or `exit 0, pass`. An interrupted review says `the review was stopped before its end; what it read is above`: its gaps are `interrupted`, which no flag lifts.
- **The table** has a row for each profile: the level it fails at (`none` for an advisory profile), how many findings it kept and left unreviewed, how many the panel discarded (counted, never listed), how many findings it dropped for citing code outside the diff, and how much of the diff it reviewed, a file whose findings the finding cap left unread counting `in part` (`2 of 3 files reviewed, 1 in part`), and a file its `paths` leave out `outside its paths` (`2 of 40 files reviewed, 38 outside its paths`). The coverage cell of a profile that reviews changed lines only and dropped findings for standing away from the change adds `; <n> finding(s) away from the changed lines` after those words (`1 of 1 file reviewed; 2 finding(s) away from the changed lines`), apart from the column of the findings outside the diff, which keeps its own count: [Writing a profile](./40-profiles.md#writing-a-profile). The coverage cell of a profile whose research asked nothing, because it requires a review rule and was sent none, ends with `; rules <s> of <l> sent, so its research asks nothing` (`1 of 1 file reviewed; rules 0 of 0 sent, so its research asks nothing`), since its files read as reviewed and its counts as a review that found nothing: [What a person sees of the rules](./45-rules-and-guidelines.md#what-a-person-sees-of-the-rules). A comment the payload carries is the summary's, so it says it too.
- **The findings** are the kept and the unreviewed ones, each with its level, its profile, its file and line, its category, the review rule it cites when it cites one (`` · rule `tests-for-new-code` ``, the id in a code span, the id the configuration gives the rule and never the finder's text: [What a person sees of the rules](./45-rules-and-guidelines.md#what-a-person-sees-of-the-rules)), how its lenses voted and, for a failed vote, what it failed with ([How a failed vote reads](#how-a-failed-vote-reads)), its claim and its evidence, numbered as the text report numbers it: the cited row is marked `>`. A finding that fails its profile comes first, then the high ones, the medium, the unreviewed and the low, each group by file and then by line, so the budget drops the least important last. A finding a scanner's report gave names its scanner after its category and rule, in a code span, `file-level` when the issue had no line of its own and so stands on its file's first changed line, and `marked suppressed` when its report marks the issue as suppressed, which quorum does not honour, each word only when it holds: ``- **HIGH** security · `package-lock.json` line 300 · `CVE-0000-0001` · `Trivy` · file-level · marked suppressed · kept by 3 of 3 lenses``. A finding of a profile that reads test coverage, when a coverage report the review read gave states, ends its head with what the tests did to its line, after the votes: `` · test coverage: zero hits ``, `` · test coverage: a missed branch ``, `` · test coverage: covered `` or `` · test coverage: not measured, so it rests on the diff alone `` (``- **HIGH** best-practices · `src/api/users.ts` line 40 · `test_gap` · kept by 3 of 3 lenses · test coverage: zero hits``). Covered means a test ran the line, not that a test checks it; the words are a fact about the line that the panel weighs, and no finding is dropped on them. A finding of any other profile has none of these words. A finding the finder reported has none of the scanner's words either. A finding of a profile with a lens that asks for related code, in a review that read some, ends its head with the places of the excerpts its votes were given, each in a code span, after the test coverage: ``- **HIGH** security · `src/api/files.ts` line 42 · `CWE-22` · kept by 3 of 3 lenses · related code: `src/lib/paths.ts:9-31`, `src/api/routes.ts:118-125` ``, and nothing for a finding given none: [Related code in the reports](#related-code-in-the-reports).
- **The dismissed scanner issues** are the issues a scanner's report gave that the panel dismissed, which the public view lists, since the scan ran on the author's own code. They come under `#### Dismissed scanner issues`, after the findings, the first 20 and then how many more, each with its file, its line, the rule's id and the scanner, in code spans but the line, and how the lenses voted: ``- `src/db.js` line 12 · `javascript.lang.security.audit.sqli.node-postgres-sqli` · `Semgrep OSS` · kept by 0 of 3 lenses``. A finding the finder reported and the panel dismissed is only counted, in the table.
- **The gaps** are one line for each profile and reason, in fixed words that say nothing of the diff, with a count in parentheses when a profile records a reason more than once.
- **The files left out** and **the flags** list the first 20 each, then how many more. A file with no name, the part of a diff that no header names, is `(no path)`. A held file's line carries its reason and its rule: `(secret: name)`.
- **The documents read** are one item for each guidelines, do-not-report or rules document the review read, in the words of the log's `context:` line without its first word, its path, commit and hash in code spans, the first 20 and then how many more: ``- security guidelines `docs/threat-model.md` at `1f3a9c2`, 1830 bytes``, ``- naming guidelines from a file, sha256 `3f2a9c1d0b7e`, 4100 bytes; the cleaner removed 3 hidden character(s) and 1 comment(s)``, ``- naming do-not-report text `REVIEW-skip.md` at `1f3a9c2`: missing, and optional``, ``- naming rules `.quorum/rules.yaml` at `1f3a9c2`, 4 rule(s)`` (the figures are an example). The commit shows its first 7 characters and the hash its first 12 digits. They come under `#### Documents read`, the last of the lists: [What a person sees of the documents](./45-rules-and-guidelines.md#what-a-person-sees-of-the-documents).
- **The related code** is a block of its own after the documents, `#### Related code`, with one item when the review read related code or was asked to: the words of the text report's totals line without `related code`, the commit's first 7 characters in a code span: ``- read at `0c41d7e`, the merge base: 3 of 4 findings given some; 7 excerpts, 9412 bytes; 12 comment lines left out; 2 names too common, 1 excerpt past a vote's room``, or, for a review of a diff or of local changes before a first commit, ``- off for this review, since a diff names no commit to read it at``. A review that was not asked for related code has no block.
- **The reports read** are one item for each scanner or coverage report the review read, in the words of the log's `context: report` line without its first two words, the scanner's name in a code span, the first 20 and then how many more: ``- 1 sarif `Trivy` for security: 1 of 14 issues used (1 file-level); 13 not in the change``, and a coverage report's, ``- 2 lcov: 3 of 4 changed file(s) measured; 9 changed line(s) with zero hits, 1 with a missed branch, 6 not measured, 40 covered``. They come under `#### Scanner and coverage reports`, after the flags and before the documents. No path or text of a report is written.
- **The trailer** is the version and what was reviewed: a range's two commits, the commit a local or staged review sits on, the commit of a path review, or `diff`.

A section with nothing to list is left out, so the review of a blank diff is a heading, a verdict, a table and a trailer.

### Related code in the reports

A review that reads related code ([Related code](./88-related-code.md#what-a-person-sees)) says what it gave in each format, from the finding's and the review's records alone: places, kinds, names and counts, never a row of code. With it off, every format is what it was.

| Format | Of related code |
| --- | --- |
| `text` | A line under each finding of a profile with a lens that asks, `  related code: <file>:<start>-<end>, the definition of <name>; ...`, and the review's totals after the profiles' lines: [The text report](./10-cli.md#the-text-report) |
| `json` | The result's fields: [Related code](../95-reference/20-json-result.md#related-code) |
| `brief` | Nothing: its line is the one a review that read none writes |
| `markdown` | The places in a finding's head and the `#### Related code` block, above |
| `payload` | The summary above, which is its `summary`; no line comment says any |
| `sarif` | Nothing: the log is the one a review that read none writes |

`--view public` keeps each excerpt's place, kind and name, every count and the number of excerpts each vote carried, so the lines above read the same, and withholds whether a vote's reasoning quotes a row of an excerpt, with the reasoning itself. `quorum report` writes every one of them from a saved result.

### Why every text is in a code span

A claim, a category, a file name, a row of code and a flag's detail are text that a model or the diff wrote, and an attacker can influence it. Written bare, a name or a claim could mention a person, link an issue or a commit, load an image, become an emoji or math, or hold HTML. A code span is the one Markdown construct that stops all of that at once, and a backslash does not stop a mention, so the summary puts each such text in a span, whose fence quorum computes to be longer than any run of backticks inside, and the evidence in a fenced block that no row can close. No such text is in a table cell, since a `|` splits a cell even inside a span. Every line passes `inertLine`, so a log that echoes the summary starts no workflow command. The rule, and what the summary never writes, are in [Markdown](../30-security/30-output-handling.md#markdown).

### The size

A summary is at most 60,000 UTF-16 code units, inside GitHub's limit on a comment and the job summary's. A large review can hold more: 100 findings with their evidence are about 280,000 characters. The summary drops whole pieces until it fits, in this order, and counts what it dropped:

1. the dismissed scanner issues, last first, before any evidence, since a finding's evidence is what a person reads it by;
2. the evidence of the findings, from the last one up, with a note that says how many findings lost theirs;
3. the documents read, last first;
4. the reports read, last first, after the documents and before the flags: a report that was not read whole is already a gap, which stays;
5. the flags, last first;
6. the files left out, last first;
7. the findings, last first, so those that fail their profile go last;
8. the gap lines;
9. the profiles' rows.

Each list that lost entries ends with a line that counts them, as `- and 5 more, listed in the review's JSON result`, and the findings' line names their levels. The marker, the heading, the verdict, the section headings, the count lines, the related code block, the note and the trailer stay whatever the budget, since they hold only words quorum wrote, numbers, the version and commit ids. A string is never cut, so a code span or a block is whole or gone.

### Writing it

```bash
quorum --range "$BASE...$HEAD" -f markdown >> "$GITHUB_STEP_SUMMARY"
```

`-f markdown` writes the summary on stdout, and `--output markdown=<path>` writes it to a file as well as the format on stdout: `--output markdown="$RUNNER_TEMP/summary.md"`. Either is the public view whatever `--view` says. The exit code is the review's, so the step fails on a finding as the review does; the summary is written first. A program calls `renderReport(result, { format: 'markdown' })`: [`renderReport`](../95-reference/30-library-api.md#renderreport).

## The payload

`-f payload` writes the document that `quorum post` posts as it is, and that any other poster reads: one versioned JSON object that holds the commit the review is about (`head`), what it concluded (`conclusion`: `pass`, `findings`, `incomplete` or `interrupted`, the exit code's meaning), the summary above, and a line comment for each kept or unreviewed finding that sits on a file of the diff, with the count of the findings no line can hold (`unplaced`). Each comment says whether it is about a line or about its file (`subject`: `file` for a finding a scanner gave with no line of its own, which keeps the file's first changed line as its `line`, and `line` for every other). Each comment's body starts with a marker that holds the finding's fingerprint, then the level, the profile, the category, the review rule the finding cites when it cites one (`` · rule `tests-for-new-code` ``, as the summary writes it), the scanner that gave the finding when one did (`` · `Trivy` ``), `` · marked suppressed `` when its report marks the issue as suppressed, how the lenses voted (with the words of its failed votes, [How a failed vote reads](#how-a-failed-vote-reads)), `` · test coverage: zero hits `` (or the other three words of the summary's head) for a finding of a profile that reads test coverage when a coverage report the review read gave states, and the claim, the category, the rule's id, the scanner's name and the claim in code spans. The JSON is written by `inertJson`, so every text in it is inert and a poster composes no text of its own from it. Its `summary` is the summary above, the related code in a finding's head and the `#### Related code` block included; no comment's body says any of it. It is the public view whatever `--view` says.

```bash
quorum --range "$BASE...$HEAD" -f brief --output payload="$RUNNER_TEMP/payload.json"
```

Every field, the body and what `quorum post` does with it: [The Action's payload](../95-reference/50-action-payload.md).

## SARIF

`-f sarif` writes SARIF 2.1.0, the format GitHub's code scanning reads, as one run of the public view:

- **The tool** is `quorum`, with its version, and a rule for each profile, `quorum/<profile>`, whose texts quorum's code writes and whose help says what each level means for that profile's `failOn`.
- **A result** for each kept or unreviewed finding that sits on a file of the diff, at its path, its line and the columns of its cited row. Its message is the level, how the lenses voted (with the words of its failed votes, [How a failed vote reads](#how-a-failed-vote-reads)), the category, `, rule <id>` when the finding cites a review rule, and the claim, so a reviewer sees what the summary says, as `UNREVIEWED, kept by 1 of 3 lenses, 1 vote failed: a network error. CWE-338: <claim>`, `HIGH, kept by 3 of 3 lenses. CWE-89: <claim>` or `HIGH, kept by 3 of 3 lenses. test_gap, rule tests-for-new-code: <claim>`: the votes end with a full stop, so a failure's words are never read as the category's. The review rule is no SARIF rule, whose id stays `quorum/<profile>`: the rule's id is in the message alone. Its `quorumFingerprint/v1` is the finding's fingerprint. A kept finding also gets its confidence as `precision`. A finding that names no file of the diff, as a review of a diff with no per-file headers has, or a path that is not a clean relative path (it starts with `/`, or has an empty, `.` or `..` segment), has no place for a result and is counted in a notification.
- **A finding a scanner gave** is a result of its profile's rule like any other, at its line (a file-level one at its file's first changed line), judged by the panel and levelled as the exit code levels it. Its message says what reported it, with the votes ending in a comma where a model's end in a full stop: `HIGH, kept by 3 of 3 lenses, reported by Trivy rule CVE-0000-0001: <claim>`. Its `properties` add `foundBy`, after `precision`: `{ "precision": "high", "foundBy": "scanner" }` for a kept finding, `{ "foundBy": "scanner" }` for an unreviewed one. A model's result has no `foundBy`. A result writes no SARIF `suppressions`, even for an issue its report marks as suppressed, since that would silence the alert in GitHub; the summary and the line comment say `marked suppressed`. A scanner issue the panel dismissed is no result: one notification counts them, below. The scanner's own SARIF upload keeps its alerts as the scanner raised them: quorum's results are a second, judged run under its own rules, `quorum/<profile>`, and change none of the scanner's.
- **The run's commit**, when the source has one: a range's head, a local or staged review's head, or a path review's commit.
- **Related code** is in none of it: a result's message, its rules and its notifications are the ones a review that read none writes, whatever the review read ([Related code in the reports](#related-code-in-the-reports)).

```bash
quorum --range "$BASE...$HEAD" -f brief --output sarif="$RUNNER_TEMP/quorum.sarif"
```

### The levels

A result's level agrees with the exit code. It is `error` exactly when the finding fails its profile, the rule that sets exit 1: a kept finding at or above the profile's `failOn`. Another kept `high` or `medium` finding and an unreviewed one are `warning`, a kept `low` one is `note`, and a profile at `none` writes no `error`. GitHub's check fails on an `error` alert, so it fails where quorum's gate does.

A result sets no `security-severity`. GitHub reads that number before the level, so a number quorum chose would decide the check instead of the profile's `failOn`, which is what the owner configured.

### The notifications

The run's `executionSuccessful` is `false` whenever a gating profile has a gap or an unreviewed finding, or any profile, an advisory one included, has an `interrupted` gap, even when a kept finding sets exit 1 or `--allow-incomplete` lifted the gaps, since a run that did not review everything is not complete. A gap's notification has the level `error` for a gating profile and `warning` for an advisory one, the gap's fixed words, and the files it is about, at most 100 with their count. Only a file that is a clean relative path, as for a result, gets a location: another is counted and never located, so no location names another place. A file left out with no gap, which is one that an `exclude` pattern or a path review's skip rule left out, or a deleted secret, is a `note`, and so are the count of the findings no result holds and the count of the scanner issues the panel dismissed (`scanner issues the panel dismissed, which no result holds: 3`, with `count` among its properties, and none when the panel dismissed none). They come in that order: the judged note of a judge's result, which comes first ([A judge's result](#a-judges-result)), the gaps, the files left out, the findings no result holds, the dismissed scanner issues.

GitHub does not show notifications. They are in the file for the tools that read it and for the person who opens it, and the [summary](#the-summary) is where a gap is read.

### What GitHub does with it

- **Duplicate alerts.** GitHub matches an alert across uploads by `primaryLocationLineHash`, which `upload-sarif` computes from the code at the result's line, by reading the files under its checkout, when the file leaves it out. Without a checkout, as in the post job below, no line hash is computed, so each push can open new alerts. Quorum's own fingerprint is a different hash, so it sits under its own key, which GitHub ignores. A finding whose line moves in a later push can open a new alert beside the old one. This is the price of keeping an alert from being matched to a dismissed one by a reading quorum did not foresee.
- **Private repositories.** Code scanning is free for a public repository, and a private one needs GitHub Code Security. A review is then never only SARIF: the summary and the exit code say the same, where code scanning is not there.
- **Nothing uploads it.** quorum writes the file and uploads nothing; `github/codeql-action/upload-sarif` does.

## quorum report

A job that holds no model key and no checkout of the pull request can write the summary and the SARIF of what another job reviewed: it downloads the result the review job saved and renders it with `quorum report`, which calls no model, reads no config and runs no git. The post job of [the reference workflow](#a-github-workflow) goes on to post the result with `quorum post`, which renders it the same way.

```bash
quorum report result.json -f payload --output markdown="$GITHUB_STEP_SUMMARY" --output sarif=quorum.sarif
```

It reads the full result or the public view, a file or stdin, only from the same release, through a strict schema, and writes any format as the review command would have from the same result: the summary, the payload and the SARIF are the public view whatever `--view` says. It exits `0` whatever the review found, since the review job's exit code is the gate, and `2` for a result it refuses, which fails the job: a result of another release, a truncated download and a public view with a field added are each one message that names the cause and holds no value, no text and no key but a code word of the file. Its flags, its refusals and its exit codes: [quorum report](./10-cli.md#quorum-report).

## A judge's result

[`Quorum.judge`](../95-reference/30-library-api.md#judge) runs a profile's panel alone on the findings a program gives it, with no research, so no file of its result was read by anything: the result records `meta.judged`, and each of its files is `unreviewed` with the coverage reason `not-researched` ([Coverage](../95-reference/20-json-result.md#coverage)). `quorum report` of a saved judge's result says that it is a judgment and that no file of it is reviewed in the text report, the Markdown summary and SARIF, and in the payload through its summary, so no line of them reads as a review that found nothing. The brief line (`-f brief`) is counts and code words alone and holds none of these words, and the JSON is the result as saved, which holds `meta.judged`:

| Format | What it prints of a judge's result |
| --- | --- |
| `text` | A line right under the header, `judged: the panel voted on 1 given finding, and no research read the change, so no file of it is reviewed`; each profile's coverage line counts the files no research read apart, `0 of 3 files reviewed, 3 not researched`; and its line of research counts is `judged: 1 given finding to the panel, and no research`. A public view keeps the first two and has no line of research counts to replace |
| `markdown` | The heading `### quorum judgment` in place of `### quorum review`, the marker the same, and under the verdict the sentence `The panel voted on 1 given finding, and no research read the change, so no file of it is reviewed.`. The coverage cell reads as the text report's |
| `sarif` | A first notification, `note`, with the same words as the text report's line and `properties` `{ "judged": 1 }`, before the gaps' |

The summary of a judge's result that kept one finding starts:

````markdown
<!-- quorum:summary:v1 -->
### quorum judgment

**exit 1, findings:** a gating profile kept a finding at or above its fail-on level

The panel voted on 1 given finding, and no research read the change, so no file of it is reviewed.

| Profile | Fail-on | Kept | Unreviewed | Discarded | Outside the diff | Coverage |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| security | high | 1 | 0 | 0 | 0 | 0 of 1 file reviewed, 1 not researched |
````

A judged file is never read as reviewed: `not researched` counts the files no research read, apart from `not`, which says a review left a file unread for a reason of its own (a binary file, a cap). Everything else is a review's, for the same finding: its findings, their votes and their levels, and the exit code, which is the outcome's (`exit 1` for a kept finding at or above its profile's `failOn`; `quorum report` itself still exits `0`). The payload carries the summary above, so it says the same. A review's result holds none of these words, and its reports are as they were.

## A GitHub workflow

Two jobs keep the model key, the write token and the pull request's code apart: a review job that holds the key and a post job that holds the token. A fork's pull request runs neither.

```yaml
name: Quorum

on:
  pull_request:

permissions: {}

env:
  QUORUM_VERSION: 0.21.0

jobs:
  review:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: read
    outputs:
      result-id: ${{ steps.result.outputs.artifact-id }}
    steps:
    - name: Check out the base, with the history the range needs
      uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      with:
        ref: ${{ github.event.pull_request.base.sha }}
        fetch-depth: 0
        persist-credentials: false
    - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
      with:
        node-version: 24
    - name: Install quorum
      run: npm install -g "@tobi-or-not/quorum@$QUORUM_VERSION"
    - name: Review the pull request's commits
      env:
        BASE: ${{ github.event.pull_request.base.sha }}
        HEAD: ${{ github.event.pull_request.head.sha }}
        QUORUM_RESEARCH_PRESET: anthropic
        QUORUM_RESEARCH_MODEL: ${{ vars.QUORUM_MODEL }}
        QUORUM_RESEARCH_CONTEXT_TOKENS: ${{ vars.QUORUM_CONTEXT_TOKENS }}
        ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      run: exec quorum --range "$BASE...$HEAD" --view public -f brief --output json="$RUNNER_TEMP/quorum-result.json"
    - name: Keep the public view for the post job
      id: result
      if: ${{ !cancelled() }}
      uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
      with:
        name: quorum-result
        path: ${{ runner.temp }}/quorum-result.json
        retention-days: 1

  post:
    needs: review
    if: ${{ !cancelled() && needs.review.result != 'skipped' }}
    runs-on: ubuntu-latest
    concurrency:
      group: quorum-post-${{ github.event.pull_request.number }}
      cancel-in-progress: false
    permissions:
      actions: read
      contents: read
      pull-requests: write
      security-events: write
    steps:
    - name: Download the result the review job saved, by its artifact id
      if: ${{ needs.review.outputs.result-id != '' }}
      uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
      with:
        artifact-ids: ${{ needs.review.outputs.result-id }}
        path: ${{ runner.temp }}
        digest-mismatch: error
    - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
      with:
        node-version: 24
    - name: Install quorum
      run: npm install -g "@tobi-or-not/quorum@$QUORUM_VERSION"
    - name: Post the summary comment and the line comments
      id: post
      env:
        GITHUB_TOKEN: ${{ github.token }}
        RESULT_ID: ${{ needs.review.outputs.result-id }}
      run: |
        if [ -z "$RESULT_ID" ]; then exec quorum post --no-result; fi
        status=0
        quorum post "$RUNNER_TEMP/quorum-result.json" \
          --output markdown="$RUNNER_TEMP/quorum-summary.md" --output sarif="$RUNNER_TEMP/quorum.sarif" || status=$?
        if [ -f "$RUNNER_TEMP/quorum-summary.md" ]; then cat "$RUNNER_TEMP/quorum-summary.md" >> "$GITHUB_STEP_SUMMARY"; fi
        if [ -f "$RUNNER_TEMP/quorum.sarif" ]; then echo "sarif=true" >> "$GITHUB_OUTPUT"; fi
        exit "$status"
    - if: ${{ !cancelled() && steps.post.outputs.sarif == 'true' }}
      uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4.39.7
      with:
        sarif_file: ${{ runner.temp }}/quorum.sarif
        category: quorum
        ref: refs/pull/${{ github.event.pull_request.number }}/head
        sha: ${{ github.event.pull_request.head.sha }}
```

Set `QUORUM_VERSION` to the release you run, 0.21.0 or later, the first with `quorum post`. The model variables are the example's: use the provider, model and window of your own config, and a config file from the base checkout, as [Trust](./20-configuration.md#trust) says.

### The review job

- **It checks out the base, not the pull request.** `ref` is the base commit, so no checkout of the pull request's head exists in a job that holds a key, and a config file the job reads is the base's. `--range` reads the head's commits with plumbing alone, `rev-parse`, `merge-base` and `diff` of two commits, whose objects the fetch brought: [A pull request from a fork](./15-sources.md#a-pull-request-from-a-fork) explains the reading. `persist-credentials: false` leaves no token in the checkout's git config.
- **`fetch-depth: 0`** brings the history where the two sides meet, which a shallow clone lacks: [A range of commits](./15-sources.md#a-range-of-commits).
- **`--view public`** keeps the reasoning, the finder's discarded findings, the models and the usage out of the artifact and the log, which anyone signed in can read on a public repository: [The public view](../30-security/30-output-handling.md#the-public-view).
- **`exec` starts quorum as the step's own process.** GitHub's runner signals the step's shell and not its children, so a cancelled job's SIGINT or SIGTERM reaches quorum only once `exec` has replaced the shell with it. It then stops the review as [Interrupting a review](./10-cli.md#interrupting-a-review) says: what it read is written to the result, with an `interrupted` gap, and the step exits `130`. A step that runs commands after quorum cannot use `exec`: put quorum last.
- **The result goes to `$RUNNER_TEMP`,** a directory of the runner that a pull request cannot plant a file in, as it can in the workspace. The step's exit code is the gate: `0`, `1`, `2`, `3` or `4`, as [Using it in CI](./10-cli.md#using-it-in-ci) lists. The upload runs whatever it was, and the post job posts a review that wrote a result: a review that found something (`1`) or left a gap (`4`) did. An exit `2` or `3` reviewed nothing and wrote none, so the upload finds no file and the review job exports no artifact id: the post job skips its download and its SARIF upload and says on the pull request that the review wrote no result, and the review job's own failure is the cause to read.

### The post job

- **It holds no model key, and `quorum post` refuses one.** The command exits `2` before any request when a model key is set in its environment, so a key added to the job by mistake stops the post: [What it refuses](./10-cli.md#what-it-refuses). It runs nothing a model wrote: it downloads the saved result and posts it with `quorum post`, which calls no model, reads no config and runs no git.
- **It holds `pull-requests: write` for the summary comment, the review and its line comments, and `security-events: write` for the SARIF alone.** The token is the job's own, `github.token`, and the step that runs `quorum post` is the one that names it, as `GITHUB_TOKEN`. `quorum post` sends it to the API's origin alone and writes it nowhere: [quorum post](./10-cli.md#quorum-post).
- **It downloads the result by the review job's artifact id, never by a name.** The upload step has an `id`, the review job exports the artifact's id as `result-id`, and the download names that id, so a job that ran before the review job and made an artifact called `quorum-result` of its own cannot hand the post job its file: [a workflow with a scan job](./85-scanner-reports.md#a-workflow-with-a-scan-job) has such a job, and this workflow, which has none, keeps the same post job so the two cannot differ. A download of one id extracts into `path` itself, as one by name does, and `digest-mismatch: error` fails it when the artifact's digest is not the one GitHub recorded at the upload.
- **It posts the no-result summary when there is no id.** With no id, because the upload failed or no result was written, the download is skipped, since an empty `artifact-ids` would make the action download every artifact of the run. The same step then runs `quorum post --no-result`, which takes no file and says in the summary comment that the review of the pull request's head wrote no result, so that a review that failed before it saved one is not mistaken for a pass. It posts no line comment and writes no SARIF, so the SARIF upload, which runs only when the post step wrote one, is skipped. `--comments` and the filters have no effect with it, and `--output` is refused: [quorum post](./10-cli.md#quorum-post).
- **It installs the same release,** since `quorum post` reads only a result of its own release, as `quorum report` does: [quorum report](#quorum-report).
- **The post and the gate are apart.** `quorum post` exits `0` whatever the review found, since the review job's exit code is the gate, and `2` for a refusal, before any request and before it writes the `--output` files. It exits `3` when GitHub refuses or fails or the command's deadline passes: what was posted stands, and a re-run finishes the post. The step keeps the post's exit status: `|| status=$?` lets the step append the summary and mark the SARIF before it ends with `exit "$status"`, so a post that GitHub refuses or fails (exit `3`) still writes the job summary and uploads the SARIF, which `quorum post` wrote before its first request, and the job fails with that code. A refusal (exit `2`) writes neither file, so the job summary and the SARIF are not there, and the job fails with `2`: [What it prints](./10-cli.md#what-it-prints).
- **The post jobs of one pull request queue.** The job's `concurrency` group holds one post at a time for a pull request, and `cancel-in-progress: false` lets a post that has begun end. Two post runs that overlap, a reopened pull request during a run say, would each read the pull request's comments before either wrote its own, and each would create a summary comment and post the same findings. A run that waits behind another is replaced by a newer waiting one, so the last push's post is the one that runs next.
- **The token posts as `github-actions[bot]`,** the login `quorum post` looks its summary comment and its markers up under. A token of another login, a personal access token or an App's, needs `--author` with its login: without it the next run finds nothing of what this one posted, so `quorum post` says so and exits `3`: [quorum post](./10-cli.md#quorum-post).
- **The summary** is written by `--output markdown` and appended to the job summary, and **the SARIF** is written by `--output sarif` and goes to code scanning with `github/codeql-action/upload-sarif`, when the step found the file and said so in its `sarif` output. Both come from the result's public view. A private repository needs GitHub Code Security for that step: [What GitHub does with it](#what-github-does-with-it).
- **The upload names the head.** `ref` and `sha` are the pull request's head, `refs/pull/<number>/head` and its commit, because quorum reviews the changes from the merge base to the head, so every line of a result is a line of the head. Without them `upload-sarif` on a `pull_request` uses the merge commit, which the post job has no checkout to correct, and an alert can land on another line, or outside the pull request's diff, when the base has changed the same file since the merge base.
- **`actions: read` and `contents: read` stay.** On a private repository `upload-sarif` reads the run and the repository with them, so a job trimmed to the two writes alone fails at the upload there. They grant no write.

### What the workflow settles

- **A fork's pull request runs neither job.** The review job's `if` compares the pull request's head repository with this one and skips a fork's, and the post job's `needs` skips with it. `quorum post` refuses a fork's pull request too, for a workflow that lost the `if`. A fork's run gets no secret, and `pull_request_target`, which would give it one, runs the base's workflow beside the fork's code, so the workflow never uses it. A maintainer reviews a fork's pull request from a clone of their own: [A pull request from a fork](./15-sources.md#a-pull-request-from-a-fork).
- **Every value reaches a script through `env:`.** No `run:` holds a `${{ }}` expression: the commit ids, the key, the token, the artifact id and the variables are set in `env:` and read as `$BASE`, `$HEAD` and `$RESULT_ID`, so none of them is parsed as shell code.
- **Each action is pinned to a commit,** as this repository's workflows pin theirs, with its release in a comment. A tag can be moved to other code, which would then run beside the model key in the review job, or with a token that writes in the post job. These pins grow old: let Renovate or Dependabot move them in your repository.
- **The comments on the pull request.** `quorum post` posts the summary comment, updated in place, and a review of line comments: [quorum post](./10-cli.md#quorum-post).

### Results to quorum-platform

A project that keeps its reviews on [quorum-platform](https://github.com/this-is-tobi/quorum-platform) can have the workflow send it each result. A third job, `submit`, runs `quorum-runner submit` on the result the review job saved. The platform trusts the job by the token GitHub gives it, so the workflow holds no secret for the platform: [Results from CI](https://github.com/this-is-tobi/quorum-platform/blob/main/docs/20-using/25-results-from-ci.md) says what a project trusts of a workflow, where an admin sets it and what the command prints. It needs quorum-platform 0.3.0 or later, the first release with `quorum-runner`. The block's `jobs:` is the workflow's own, so add the job under it, after the post job, and do not repeat the line, with the platform's address in place of `https://platform.example.com` and the project's slug in place of `example-project`:

```yaml
jobs:
  submit:
    needs: review
    if: ${{ !cancelled() && needs.review.result != 'skipped' }}
    runs-on: self-hosted
    permissions:
      id-token: write
    steps:
    - name: Download the result the review job saved, by its artifact id
      if: ${{ needs.review.outputs.result-id != '' }}
      uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
      with:
        artifact-ids: ${{ needs.review.outputs.result-id }}
        path: ${{ runner.temp }}
        digest-mismatch: error
    - run: quorum-runner submit --url https://platform.example.com --project example-project "$RUNNER_TEMP/quorum-result.json"
```

The project's settings page on the platform draws this job with its own address and slug. The download step is pinned to a commit, as [What the workflow settles](#what-the-workflow-settles) says of each action: a tag that moved would run someone else's code in a job that can mint a token the platform accepts.

- **It holds `id-token: write`, nothing else.** `id-token: write` lets the job ask GitHub for the token that the platform trades for a submit token, which is good for one project for 10 minutes and uploads a result to it. It needs no `actions: read`: the download takes an artifact of this same run by its id, which the runner's own token for the run reaches. The job has no checkout, no model key and no write token: no code of the pull request is in it, on a runner that keeps nothing from one job to the next (the `runs-on` bullet below says more), and nothing in it can write to the repository.
- **It is a job of its own.** The review job holds the model key and reads the pull request's code, and the job that can mint a token for the platform holds neither.
- **It follows the post job.** `needs: review` and the same `if` make it run when the review job failed, since a failed review may have saved a result, and skip when the review job was skipped. Its download is the post job's, by the artifact id and with `digest-mismatch: error`, skipped when the review job exported no id: [The post job](#the-post-job). With no result there is no file, and the submit step ends with `could not submit: <path> cannot be read` and exit `1`: the review job's own failure is the cause to read.
- **A fork's pull request runs none of the jobs.** The review job's `if` skips a fork's run of this workflow and the submit job's skips with it. A fork's `pull_request` run uses its own copy of the workflow, which can drop the `if`, so, on a runner that keeps nothing from one job to the next, what keeps a fork from submitting is GitHub's rule: a run from a fork has every write permission adjusted to read only, and `id-token` takes `write` or `none` alone, so the run holds no `id-token: write` ([How permissions are calculated for a workflow job](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#how-permissions-are-calculated-for-a-workflow-job)). The rule has an exception that the platform names: in a private repository whose settings send write tokens to workflows from fork pull requests, a fork's pull request gets a token naming this repository, and there the binding lists `push` alone: [What a project trusts](https://github.com/this-is-tobi/quorum-platform/blob/main/docs/20-using/25-results-from-ci.md#what-a-project-trusts). On a runner that does keep something, a fork can name it: the `runs-on` bullet says what to do.
- **`runs-on` is a runner that reaches the platform** at the address `--url` names, and has `quorum-runner` on its path. `self-hosted` is the example's: a runner of your own network reaches a platform on it, and can carry the binary in its image. A self-hosted runner runs any job that names it, and a fork's pull request runs its own copy of the workflow, so a fork can name it too. GitHub advises against self-hosted runners in a public repository, and a runner that is not ephemeral can be compromised for the jobs after it, this job on the default branch among them: [Hardening for self-hosted runners](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners). In a repository that takes pull requests from forks, run the job on a runner that takes one job and is removed (a just-in-time runner, as Actions Runner Controller makes), require approval of every outside contributor's run, or use GitHub's runners when the platform's address is public. The approval is **Require approval for all external contributors** under **Approval for running fork pull request workflows from contributors**, since the two first-time options skip an author who has had a change merged ([Controlling changes from forks to workflows in public repositories](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#controlling-changes-from-forks-to-workflows-in-public-repositories)), and in a private repository **Require approval for fork pull request workflows** under **Fork pull request workflows**.
- **`quorum-runner` comes from quorum-platform's [releases](https://github.com/this-is-tobi/quorum-platform/releases),** a static binary for `linux` and `darwin` on `amd64` and `arm64`. It is on the runner before the job starts, and [Get it](https://github.com/this-is-tobi/quorum-platform/blob/main/docs/20-using/25-results-from-ci.md#get-it) says how to download it and check it.
- **A submission is a claim of what the job ran.** The platform checks which job sent the result, by the token's repository, workflow and event, and never what the job ran or the code it ran on, so the review job's exit code is still the gate: [A saved result as input](../30-security/10-threat-model.md#a-saved-result-as-input). A pull request runs the workflow as its own branch has it, so what it submits is the claim of whoever can push that branch.

#### Reviewing pushes to the default branch

The rule on quorum-platform that resolves a finding does so only after complete runs on the default branch, and a pull request's run never counts. A workflow that runs on pull requests alone sends the rule nothing. A workflow that does not use the platform keeps the one above. To review the default branch too, the same workflow takes these changed lines, where `...` stands for the lines left as they are and `main` for the repository's default branch, which the project on the platform names too:

```diff
 on:
   pull_request:
+  push:
+    branches: [main]
 ...
 jobs:
   review:
-    if: github.event.pull_request.head.repo.full_name == github.repository
+    if: (github.event_name == 'push' && github.event.before != '0000000000000000000000000000000000000000') || github.event.pull_request.head.repo.full_name == github.repository
     ...
     - name: Check out the base, with the history the range needs
       uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
       with:
-        ref: ${{ github.event.pull_request.base.sha }}
+        ref: ${{ github.event.pull_request.base.sha || github.event.before }}
     ...
     - name: Review the pull request's commits
       env:
-        BASE: ${{ github.event.pull_request.base.sha }}
-        HEAD: ${{ github.event.pull_request.head.sha }}
+        BASE: ${{ github.event.pull_request.base.sha || github.event.before }}
+        HEAD: ${{ github.event.pull_request.head.sha || github.sha }}
     ...
   post:
     needs: review
-    if: ${{ !cancelled() && needs.review.result != 'skipped' }}
+    if: ${{ !cancelled() && needs.review.result != 'skipped' && github.event_name == 'pull_request' }}
```

The `submit` job stays as it is.

- **A push has no pull request, so each value falls back.** `||` gives its first operand that is not empty. On a pull request that is the pull request's own base or head commit. On a push `github.event.pull_request` is empty, so the values are `github.event.before`, the commit the branch held before the push, and `github.sha`, the pushed commit. The checkout takes the first as its `ref`, so on a push too the config file the job reads is not the pushed commit's but the one before it.
- **`--range "$BASE...$HEAD"` reviews what the push added,** as it reviews what a pull request adds: [A range of commits](./15-sources.md#a-range-of-commits). A merged pull request is reviewed again as a push, which costs the model calls of a second review.
- **A branch's first push is not reviewed.** Its `before` is forty zeros, which name no commit, so there is no range to review. The review job's `if` skips it, and the post and submit jobs skip with it.
- **The post job runs on a pull request alone.** `quorum post` refuses any other event with exit `2`: [What it refuses](./10-cli.md#what-it-refuses). Its `if` says so and keeps `!cancelled()`.
- **The project's trust binding lists `push`,** as the settings form's new binding does, so the platform accepts the job's token on a push: [Results from CI](https://github.com/this-is-tobi/quorum-platform/blob/main/docs/20-using/25-results-from-ci.md#what-a-project-trusts).

## Next

[Scanner reports](./85-scanner-reports.md) — the SARIF logs and SonarQube responses a scan job wrote, read as data: the flags, the paths, what the panel sees, and every limit that leaves a gap.

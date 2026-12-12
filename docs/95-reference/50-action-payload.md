# The Action's payload

The document `-f payload` writes, and `quorum post` posts as it is: the commit the review is about, what it concluded, the summary, and a line comment for each finding that sits on a file of the diff. Every text in it is inert, so a poster composes no text of its own from it. The payload is the public view's: it holds no reasoning, no discarded finding, no model and no usage. [Reports for GitHub](../20-using/80-reports.md#the-payload) says how to write it.

## The document

For the review of a range that kept one finding and left one unreviewed, with the summary shortened (a finding a scanner gave is shown [below](#a-comment)):

```json
{
  "version": 2,
  "head": "7b2e4d0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "conclusion": "findings",
  "summary": "<!-- quorum:summary:v1 -->\n### quorum review\n\n**exit 1, findings:** a gating profile kept a finding at or above its fail-on level\n\n...",
  "comments": [
    {
      "fingerprint": "a1b2c3d4e5f60718:1",
      "profile": "security",
      "confidence": "high",
      "path": "src/auth/login.ts",
      "line": 42,
      "side": "RIGHT",
      "subject": "line",
      "body": "<!-- quorum:finding:v1 a1b2c3d4e5f60718:1 -->\n**HIGH** security · `CWE-89` · kept by 3 of 3 lenses\n\n`SQL built from the request's id parameter reaches db.query`"
    },
    {
      "fingerprint": "b1c2d3e4f5061728:1",
      "profile": "security",
      "confidence": "unreviewed",
      "path": "src/session.js",
      "line": 20,
      "side": "RIGHT",
      "subject": "line",
      "body": "<!-- quorum:finding:v1 b1c2d3e4f5061728:1 -->\n**UNREVIEWED** security · `CWE-338` · kept by 1 of 3 lenses, 1 vote failed: a network error\n\n`Session tokens come from Math.random, which is not a cryptographic generator.`"
    }
  ],
  "unplaced": 0
}
```

The JSON is written by `inertJson`, so a hidden character in a string is a `\uXXXX` escape that a JSON parser reads back, and no line starts a workflow command. The keys are in this order, and a comment's too.

| Field | Type | Holds |
| --- | --- | --- |
| `version` | `2` | The version of the document's shape: [Versions](#versions) |
| `head` | string or `null` | The commit the changes sit on, 40 or 64 hex characters |
| `conclusion` | `pass`, `findings` or `incomplete` | What the review came to, as the exit code says it |
| `summary` | string | The Markdown summary, at most 60,000 UTF-16 code units |
| `comments` | comment[] | A line comment for each kept or unreviewed finding on a file of the diff |
| `unplaced` | number | How many such findings no line comment holds |

## `head`

`head` is the commit the review's changes sit on, so a poster can check that the pull request still has it before it posts. It depends on the source:

| Source | `head` |
| --- | --- |
| A range, `--range` | The range's head |
| The local or the staged changes | The commit they sit on, or `null` before a first commit |
| A path review, `--path` | The commit it reads |
| A diff file or stdin | `null` |

## `conclusion`

`conclusion` is the `outcome` the review's exit code is made of: `findings` for exit 1, `incomplete` for exit 4, and `pass` for exit 0. A run that `--allow-incomplete` lifted concludes `pass`, as its exit code does, and its summary says so. The conclusion is not a poster's to compute: it reads it here.

## `summary`

The summary is the text `-f markdown` writes, without its last line feed, whole: [The summary](../20-using/80-reports.md#the-summary). Its first line is the marker `<!-- quorum:summary:v1 -->`.

## A comment

| Field | Type | Holds |
| --- | --- | --- |
| `fingerprint` | string | The finding's fingerprint: [fingerprint of a finding](./10-glossary.md) |
| `profile` | string | The profile that found it |
| `confidence` | `high`, `medium`, `low` or `unreviewed` | The level the finding reached |
| `path` | string | The file, as the diff writes it, never empty |
| `line` | number | The line in the new file |
| `side` | `RIGHT` | Always the new file's side |
| `subject` | `line` or `file` | What the comment is about: [`subject`](#subject) |
| `body` | string | The text to post, below |

A finding is a comment when its file is a clean relative path of its profile's coverage, a file of the diff: no leading `/`, and no empty, `.` or `..` segment. The comments go by file, then line, as the text report orders its findings.

**The body** is four lines, the third blank, with no line feed after the last:

```markdown
<!-- quorum:finding:v1 a1b2c3d4e5f60718:1 -->
**HIGH** security · `CWE-89` · kept by 3 of 3 lenses

`SQL built from the request's id parameter reaches db.query`
```

- **The marker** is the first line and the only raw HTML in the body. It holds the finding's fingerprint, which a push that moves the finding's line keeps, so a poster finds the comment it posted for a finding by the marker and does not post that fingerprint twice: a fingerprint whose rank changes is a new one, as [Deduping by fingerprint](#what-quorum-post-does) says. It proves nothing without its author: anyone can write the marker.
- **The second line** is the level, the profile, the category, `` · rule `<id>` `` when the finding cites a review rule (``**MEDIUM** naming · `test_gap` · rule `tests-for-new-code` · kept by 2 of 3 lenses``), `` · `<scanner>` `` when a scanner's report gave the finding (``**HIGH** security · `CVE-0000-0001` · `Trivy` · kept by 3 of 3 lenses``), `` · marked suppressed `` when that report marks the issue as suppressed, which quorum does not honour (``**HIGH** security · `CVE-0000-0001` · `Trivy` · marked suppressed · kept by 3 of 3 lenses``), and how the lenses voted, with the words of its failed votes: [How a failed vote reads](../20-using/80-reports.md#how-a-failed-vote-reads). For a finding of a profile that reads test coverage, when a coverage report the review read gave states, the line ends with `` · test coverage: <words> `` (``**HIGH** best-practices · `test_gap` · kept by 3 of 3 lenses · test coverage: zero hits``): what the tests did to the line the finding stands on, `zero hits`, `a missed branch`, `covered` or `not measured, so it rests on the diff alone`, the words the summary writes. Covered means a test ran the line, not that a test checks it. A finding of any other profile has none of it, byte for byte, and `version` stays 2, since the shape is the same. The category, the rule's id and the scanner's name are in code spans, the id the configuration gives the rule and never the finder's text: [What a person sees of the rules](../20-using/45-rules-and-guidelines.md#what-a-person-sees-of-the-rules). A file-level finding says nothing of it in its body: `subject` does.
- **The claim** is in a code span. No evidence is written: the comment sits on the code.
- **Every line passes `inertLine`,** and the category, the rule's id, the scanner's name and the claim are in code spans, as [Markdown](../30-security/30-output-handling.md#markdown) describes.

**`side` is always `RIGHT`:** the line is a line of the new file. **A line of 0** stays 0: a finding on a file the change empties has no line, and no line comment can sit on it, so a poster puts it on the file: `quorum post` does, before any request.

### `subject`

`subject` says what the comment is about. It is `file` for a finding a scanner's report gave with no line of its own (a Trivy result on a lock file, which states line 1, or an issue with no line), which quorum places on its file's first changed line, and `line` for every other finding, a model's and a scanner's on a line. A `file` comment keeps its `line`, so a poster posts it as a comment on the file, and may fall back to that line when GitHub refuses the file comment: `quorum post` leaves it in the summary alone. A poster that ignores `subject` posts every comment on `line`, which is where the finding stands: the comment is then on the file's first changed line, as a line comment, and nothing else changes.

For the finding Trivy gave on `package-lock.json`, whose lock file changed from line 300:

```json
{
  "fingerprint": "d1e2f30405162738:1",
  "profile": "security",
  "confidence": "high",
  "path": "package-lock.json",
  "line": 300,
  "side": "RIGHT",
  "subject": "file",
  "body": "<!-- quorum:finding:v1 d1e2f30405162738:1 -->\n**HIGH** security · `CVE-0000-0001` · `Trivy` · kept by 3 of 3 lenses\n\n`The locked version of a library is affected by CVE-0000-0001.`"
}
```

## `unplaced`

`unplaced` counts the kept and unreviewed findings with no line comment, in two cases: their file is no file of the diff, or it is a path that is not a clean relative path (it starts with `/`, or has an empty, `.` or `..` segment, as `a//b.js` has), which a diff's author can write and which no comment's path may be. A diff with no per-file headers, such as a plain `diff` of two trees, has findings that carry the finder's name for the file, not a path. The summary lists each of them, so none is lost; the count tells a poster how many comments it cannot post.

## What `quorum post` does

The payload is data, and `quorum post` posts it: [quorum post](../20-using/10-cli.md#quorum-post). It builds the payload from the public view of a saved result, as `-f payload` writes it, and posts its texts as they are. The payload stays the contract for any other poster, and these are the duties it leaves to one, as `quorum post` meets them:

- **The marker and its author.** It finds the comments to update by their marker, `<!-- quorum:summary:v1 -->` or `<!-- quorum:finding:v1 <fingerprint> -->`, and by their author too, the login the token posts as (`--author`, `github-actions[bot]` by default), since anyone can write a marker. A comment of anyone else that holds one is ignored.
- **Every page read.** It reads every page of the pull request's comments, review comments and files before it decides that a comment is missing, and a list of more than 50 pages stops the post before anything is written.
- **`COMMENT` reviews only.** It posts the line comments as one review of the type `COMMENT`, never `APPROVE` or `REQUEST_CHANGES`: the review job's exit code is the gate.
- **Pacing.** It sends one request at a time, with a second between two writes, and waits out a rate limit as GitHub says instead of posting faster.
- **The fallback.** A comment about line 0, about a line no hunk of the pull request shows, or whose `subject` is `file` goes on its file, before any request. When GitHub refuses the review, it sends each comment alone, and a comment GitHub refuses on its line goes on its file too. A comment the file refuses stays in the summary alone.
- **Deduping by fingerprint.** It posts no comment whose fingerprint a comment of the author already holds, on a line, on a file, outdated or resolved, from this push or an earlier one. **A known limit:** a finding whose fingerprint's rank changes between pushes, because a finding with the same hash came or went, is posted again; the summary and the gate are unaffected.
- **The summary, updated in place.** It updates the author's oldest summary comment, and creates it when it is missing. The summary is written last, so that its last line counts what was posted.
- **`head` checked.** It refuses a result that is no review of a range of commits, or whose range ends at another head than the event's pull request has, before any request, and reads the pull request again before it writes: a pull request that has moved past `head`, or is closed, gets nothing.
- **The number from the event.** It takes the pull request's number from the event that started the run, never from the payload.

## Versions

`version` is `2`. A change of the document's shape, a field added, removed or retyped, raises it, so a poster that reads a `version` it does not know refuses the payload instead of misreading it. Version 2 added each comment's `subject`, which is `line` in every comment of a review that read no scanner's report. The texts a poster posts are not part of the shape: the summary and a comment's body can change within a version, and the markers `quorum:summary:v1` and `quorum:finding:v1` carry their own.

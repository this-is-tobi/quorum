# The contract files

The files under `schema/` that a program written in another language reads: the structure of a result, of its public view and of a config, as JSON Schema. They are generated from the zod schemas the code checks with, committed, and attached to every release beside the binaries. This page says what each file describes, what a schema leaves to code, and how to check a file you downloaded.

## The files

| File | Describes | Generated from |
| --- | --- | --- |
| `schema/quorum.schema.json` | A YAML or JSON config, for the editors that read a schema: [A config file](../20-using/20-configuration.md#a-config-file) | `configFileSchema`, `src/config/schema.ts` |
| `schema/result.schema.json` | A result, as a review writes it and [`readResult`](./30-library-api.md#readresult) reads it: [The JSON result](./20-json-result.md) | `resultSchema`, `src/core/result-schema.ts` |
| `schema/public-view.schema.json` | The public view of a result, which every public sink renders and which `readResult` reads too, told apart by `meta.view` | `publicViewSchema`, `src/core/result-schema.ts` |

`bun run schema` writes every file of the table from the code, and a test of the suite fails a committed file that differs from what the code writes, byte for byte, and a file in `schema/` the table does not list. So a file is never stale: it is what the commit's code writes. Each is written as `inertJson` writes a result, so none holds a raw hidden character.

Each file is draft-07, the draft every validator of the ecosystem reads, and the input side of its zod schema: the shape of the file as it is written, never a value the code reads out of it. The result's and the view's open with `$schema`, `title` and `description`, in that order. The description says the schema is structural and names this page.

## Where a release attaches them

A release lists every file of the table beside its binaries, flat, and `SHA256SUMS` lists them after the binaries. The CD attests each with the binaries, so a contract is checked as a binary is. Download the files you read, with the checksums, replacing `<version>` with the release's version:

```bash
gh release download v<version> --repo this-is-tobi/quorum --pattern result.schema.json --pattern public-view.schema.json --pattern SHA256SUMS
```

Check them against the checksums, with the `sha256sum` of GNU coreutils (`shasum -a 256` on macOS), where `--ignore-missing` leaves out the files you did not download:

```bash
sha256sum -c SHA256SUMS --ignore-missing
```

The checksums come from the same release as the files, so they catch a damaged download and not a swapped one. The attestation of a file does: it is a signed record that GitHub Actions in this repository built that file.

```bash
gh attestation verify result.schema.json --repo this-is-tobi/quorum
```

A file names no release: the release's version is set after the files are committed. Keep the files of each release you read results of, and read a result with the files of the release its `meta.version` names. `readResult` refuses a result of any other release, as [The JSON result](./20-json-result.md) says. [A release binary](../10-getting-started/10-installation.md#a-release-binary) covers the binaries the same way.

## What a schema says

A schema states structure: the type of each field, the fields an object requires, the closed lists a value belongs to, the pattern of an id, a hash or a commit, and a string's most characters. It is strict: `additionalProperties` is `false` wherever a file names an object's fields, so a key the code does not write is refused, in `meta` and in a verdict as at the top. A result and a public view differ by what the view withholds, and each file refuses the other's fields, so a full result read as a view fails, and a view read as a full result fails too.

One record is open: a provider's settings, `meta.settings.providers.<id>`. The schema says it is an object whose keys are strings of at most 4096 characters, and leaves its values open (`additionalProperties: {}`), since code checks each field one by one, as the next section says. A schema holds no order of keys either: the order [The JSON result](./20-json-result.md) lists is the order the core writes, and no validator checks it.

## What code checks

A JSON Schema cannot hold these rules, so a document the schema accepts can still be one quorum refuses. `readResult` reads a result whole, and a program that needs the full check calls it. These are the checks `src/core/result-schema.ts` makes beyond the structure, and the one `readResult` makes before it:

- **The release.** `readResult` refuses a result whose `meta.version` is another release's, before it reads the shape. The schema takes any string as `meta.version`, so a result of another release that has this release's structure passes it.
- **Every verdict and every gap names a profile of the result.** Each verdict of `kept`, `discarded` and `unreviewed`, and each entry of `meta.incomplete`, has a `profile` that is a key of `meta.profiles`.
- **A kept verdict alone has a confidence.** The schema makes `confidence` optional in every verdict. A kept verdict holds one, and a discarded or an unreviewed verdict holds none.
- **A scanner's verdict names a report of its profile.** A verdict whose `foundBy.kind` is `scanner` has a `foundBy.report` that is the place of a record of `meta.context.reports` read for the verdict's own profile.
- **A public view lists the scanner's discarded verdicts alone.** The finder's discarded findings are withheld from the view and counted, so each verdict of the view's `discarded` is a scanner's.
- **A source's ids.** The ids of a `range`, `local`, `staged` or `paths` source are full commit ids of the source's `objectFormat`: 40 lowercase hexadecimal digits for `sha1` and 64 for `sha256`, and a `local` or `staged` source's `head` may be `null`. The schema says only that each is a string.
- **A context document's origin, status and kind.** A document of origin `repository` has a `path` and a `commit`, and no other origin has either. A document that is `missing` has no bytes and no hash. A document of kind `rules` holds `rules`, its count of rules, which is 0 when the document is missing, and no other kind holds `rules`.
- **A context report's fields by its kind.** A report of format `lcov`, a coverage report, holds `lines` and neither `profile` nor `issues`, and no other report holds `lines`.
- **At least one profile.** `meta.profiles` holds an entry for each profile the review ran, so it is never empty.
- **Each field of a provider's record.** The record holds only the fields a review records of a provider, each in its shape, and a field outside the list is refused: no base URL, no origin, no command, no argument and no key, and a header's or a query's value is the word `[redacted]`.
- **An `extraBody`'s values.** Each entry of a provider's `extraBody` holds at most 64 values, each object and array counted as one, and each string of one, a key too, is at most 64 code points.
- **The entries of a record.** `meta.settings.providers`, `meta.settings.profiles`, a provider's record, its `headers`, its `query`, its `extraBody` and each object inside it, and a profile's `lenses` and `replyTokens.votes` each hold at most 256 entries. A list's 256 is `maxItems`, which the schema holds.
- **Code points, not UTF-16 units.** `maxLength` counts code points, where zod counts the UTF-16 units of a string, a character outside the Basic Multilingual Plane being two. So a string of characters outside that plane, emoji for instance, may pass a schema at a length `readResult` refuses, since it holds the string to the bound in units. A string the code bounds in code points, an `extraBody`'s, carries no `maxLength`.

## Related

- [The JSON result](./20-json-result.md) — every field of a result and of its public view, in the order they are written.
- [Library API](./30-library-api.md#readresult) — `readResult`, the reader that makes the checks this page lists.
- [Architecture](./40-architecture.md#the-release) — how the CD builds, attaches and attests the files.
- [Installation](../10-getting-started/10-installation.md#a-release-binary) — downloading and checking a release's files.

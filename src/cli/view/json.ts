/**
 * The writers of the two modes that draw nothing: JSON mode, for a tool, which writes each event of the review and each
 * line of the CLI's own as one JSON line, and the quiet mode, which writes the warnings and the errors alone.
 */

import { inertJsonLine, inertLine } from '../../core/sanitize.ts'
import type { ReportView } from '../../report/view.ts'
import { relatedWarning } from './lines.ts'
import type { LineLevel, ViewWriter } from './writer.ts'

/** What a writer that holds no timer and draws nothing does to end: nothing. */
export const NOTHING = {
  begin: (): void => {},
  summary: (): void => {},
  close: (): Promise<void> => Promise.resolve(),
  restore: (): void => {},
}

/**
 * JSON mode: each event as `inertJsonLine(event)`, as the library hands it, and each line of the CLI's as
 * `{"type":"cli:line","level":...,"text":<the inert line>}`, so stderr parses line by line. It writes no summary: a
 * tool has the events, and the result on stdout.
 */
export function jsonWriter(write: (line: string) => void): ViewWriter {
  return {
    ...NOTHING,
    sink: (event) => {
      write(inertJsonLine(event))
    },
    line: (level, text) => {
      write(inertJsonLine({
        type: 'cli:line',
        level,
        text: inertLine(text),
      }))
    },
  }
}

/** The levels the quiet mode writes. */
const QUIET_LEVELS: ReadonlySet<LineLevel> = new Set(['warning', 'error'])

/**
 * The mode `none`: the `warning` and `error` lines alone, as plain text, and no banner, estimate, notice or summary, and of the review's events none but
 * the two whose line is a warning of related code: the review's reading none though it was asked to, and a lookup git failed, which under the public `view` names no file.
 */
export function quietWriter(write: (line: string) => void, view: ReportView = 'full'): ViewWriter {
  return {
    ...NOTHING,
    sink: (event) => {
      const warning = relatedWarning(event, view)
      if (warning !== undefined) write(inertLine(warning))
    },
    line: (level, text) => {
      if (QUIET_LEVELS.has(level)) write(inertLine(text))
    },
  }
}

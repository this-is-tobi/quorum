import type { Profile } from '../core/types.ts'
import { REFUTATION_VOTE } from './vote.ts'

/**
 * What a language model can be made to do through the code around it, as an advisory review: whoever wrote a text the model reads can
 * steer its reply and the arguments of the tools it calls, so both are an outsider's input wherever they reach a shell, a query, a path,
 * an address, an act or a secret. It fails nothing (`failOn: none`), asks for 20 findings a request and keeps a finding only near a line
 * the change adds or removes, and it is deep-frozen data as the other built-in profiles are. Its labelled set is `bench/llm-apps/`, of
 * which no figure is published yet: it is design intent, not measured precision.
 *
 * It sets no `paths`, since a call to a model sits in any source file. Its `steered` and `unguarded` lenses set `relatedCode`: who fills a
 * tool's arguments and what checks them often stand in another file, which a review with related code on gives their votes; `gains` judges
 * from the finding and sets none. It lists no review rule, since `requireRule` would drop a true finding that cites none and the rules
 * would only repeat the template.
 */
export const llmAppsProfile: Profile = Object.freeze({
  id: 'llm-apps',
  prompts: Object.freeze({
    research: [
      'Review this diff for one thing: what a language model can be made to do through this code. Whoever wrote a text the model reads, a web page, a document, a message, an issue, a file or its name, or a tool\'s result, can steer what it writes. So treat as an outsider\'s input the model\'s reply, the arguments of every tool it calls, those a client sends an MCP server included, and what a tool or an MCP server sends back, a tool\'s own description and schema with it. Look for:',
      '- that input reaching code that runs or resolves it: an `eval`, a shell, a program\'s options, a SQL query, a template, a file path, a URL the code fetches or HTML a browser shows',
      '- a guard on it that can be passed: a list of refused words or commands, a prefix or a pattern matched loosely, a read-only or safe label on a command, a query or a tool that can still write, a sandbox with a way out',
      '- an act that writes, deletes, sends, spends or runs something with no approval where its neighbours ask for one, or with an approval that the model, a tool or a file it reads can grant',
      '- a text from someone else put where the model takes instructions: the system prompt, a message of a higher role, or the markup of a prompt, unescaped',
      '- a secret, the environment of the process or another user\'s data put where a model reads it, or where its reply or a tool can carry it out',
      '',
      'A finding\'s quote is the line that lets it through: the call, the guard, the act or the line that builds the prompt. Its category is its CWE id: CWE-94 for code, CWE-78 for a shell command, CWE-88 for a program\'s options, CWE-89 for SQL, CWE-22 for a path, CWE-918 for a URL, CWE-79 for HTML, CWE-184 for a guard that can be passed, CWE-862 for an act with no approval, CWE-1427 for a text put where instructions go, or CWE-200 for a secret or data given away.',
    ].join('\n'),
    vote: REFUTATION_VOTE,
  }),
  lenses: Object.freeze([
    Object.freeze({
      id: 'steered',
      question: 'Does this hang on a model: on a text it writes, such as a reply or the arguments of a tool call, those an MCP client sends included, or on one it reads, such as a page, a document, a message, what a tool or an MCP server sends back, or a secret put in its context? Keep=false when no model has a part in it, or when the only text that steers it is the operator\'s or the developer\'s own.',
      relatedCode: true,
    }),
    Object.freeze({
      id: 'gains',
      question: 'Does it let that text do what the person who runs the model did not ask for: run code, read or write outside the place a tool is given, reach an internal address, act with no approval, pass for the operator\'s instructions, or carry data out? Keep=false when all that can change is the wording of an answer, and when a tool does only what it is offered for.',
    }),
    Object.freeze({
      id: 'unguarded',
      question: 'Is it open as the code stands? Keep=false when something in the blocks you receive already stops it: arguments passed as a list with no shell and none read as an option, a bound query, a path resolved and checked against its root, an address checked after it is resolved, an isolated sandbox, or a person who approves that exact act.',
      relatedCode: true,
    }),
  ]),
  policy: Object.freeze({ high: 'unanimous', medium: 'majority', low: 'off' }),
  failOn: 'none',
  maxFindings: 20,
  changedLinesOnly: true,
  doNotReport: [
    '- that a model can be steered, can be wrong or can invent an answer, with no act, secret or data it opens',
    '- what a person writes to the model in their own conversation, sent as their own message',
    '- a tool that does what it is offered for, in an isolated sandbox or after a person approves that exact act',
    '- a flaw that no model has a part in, which the security profile reviews',
    '- the choice of a model, its cost, its token limits, its retries and how well a prompt is written',
    '- issues in code the change does not touch',
  ].join('\n'),
})

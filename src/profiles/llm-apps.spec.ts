import { describe, expect, it } from 'vitest'
import { llmAppsProfile } from './llm-apps.ts'
import { REFUTATION_VOTE } from './vote.ts'

describe('llmAppsProfile', () => {
  it('judges each finding from steered, gains and unguarded, the first and the last with related code', () => {
    expect(llmAppsProfile.id).toBe('llm-apps')
    expect(llmAppsProfile.prompts.vote).toBe(REFUTATION_VOTE)
    expect(llmAppsProfile.lenses).toEqual([
      {
        id: 'steered',
        question: 'Does this hang on a model: on a text it writes, such as a reply or the arguments of a tool call, those an MCP client sends included, or on one it reads, such as a page, a document, a message, what a tool or an MCP server sends back, or a secret put in its context? Keep=false when no model has a part in it, or when the only text that steers it is the operator\'s or the developer\'s own.',
        relatedCode: true,
      },
      {
        id: 'gains',
        question: 'Does it let that text do what the person who runs the model did not ask for: run code, read or write outside the place a tool is given, reach an internal address, act with no approval, pass for the operator\'s instructions, or carry data out? Keep=false when all that can change is the wording of an answer, and when a tool does only what it is offered for.',
      },
      {
        id: 'unguarded',
        question: 'Is it open as the code stands? Keep=false when something in the blocks you receive already stops it: arguments passed as a list with no shell and none read as an option, a bound query, a path resolved and checked against its root, an address checked after it is resolved, an isolated sandbox, or a person who approves that exact act.',
        relatedCode: true,
      },
    ])
  })

  it('is advisory, reads every file, and asks for no more than the other unmeasured profiles do', () => {
    expect(llmAppsProfile).toMatchObject({
      policy: { high: 'unanimous', medium: 'majority', low: 'off' },
      failOn: 'none',
      maxFindings: 20,
      changedLinesOnly: true,
    })
    for (const unset of [
      'paths',
      'rules',
      'requireRule',
      'testCoverage',
      'guidelines',
    ]) expect(Object.hasOwn(llmAppsProfile, unset), unset).toBe(false)
  })

  it('tells its finder that a model\'s reply and its tool calls are an outsider\'s input', () => {
    expect(llmAppsProfile.prompts.research).toContain('So treat as an outsider\'s input the model\'s reply, the arguments of every tool it calls, those a client sends an MCP server included, and what a tool or an MCP server sends back, a tool\'s own description and schema with it.')
  })

  it('counts a file\'s name as a text the model reads, and a label that only claims to be read-only as a guard that can be passed', () => {
    expect(llmAppsProfile.prompts.research).toContain('a message, an issue, a file or its name, or a tool\'s result, can steer what it writes')
    expect(llmAppsProfile.prompts.research).toContain('a read-only or safe label on a command, a query or a tool that can still write')
  })

  it('names each kind of flaw it looks for by its CWE id', () => {
    for (const id of [
      'CWE-94',
      'CWE-78',
      'CWE-88',
      'CWE-89',
      'CWE-22',
      'CWE-918',
      'CWE-79',
      'CWE-184',
      'CWE-862',
      'CWE-1427',
      'CWE-200',
    ]) expect(llmAppsProfile.prompts.research).toMatch(new RegExp(`${id}\\b`))
  })

  it('leaves out that a model can be steered at all, and what no model has a part in', () => {
    expect(llmAppsProfile.doNotReport?.split('\n')).toEqual([
      '- that a model can be steered, can be wrong or can invent an answer, with no act, secret or data it opens',
      '- what a person writes to the model in their own conversation, sent as their own message',
      '- a tool that does what it is offered for, in an isolated sandbox or after a person approves that exact act',
      '- a flaw that no model has a part in, which the security profile reviews',
      '- the choice of a model, its cost, its token limits, its retries and how well a prompt is written',
      '- issues in code the change does not touch',
    ])
  })

  it('says what its quote and its category hold, and leaves the fields to quorum\'s request', () => {
    expect(llmAppsProfile.prompts.research).toMatch(/A finding's quote is the line that lets it through/)
    expect(llmAppsProfile.prompts.research).not.toContain('`summary`')
    expect(llmAppsProfile.prompts.research).not.toContain('verbatim')
    expect(llmAppsProfile.prompts.research).not.toContain('{{')
  })
})

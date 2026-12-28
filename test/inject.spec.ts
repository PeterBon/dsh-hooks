import { describe, expect, it } from 'vitest'
import {
  buildInjectedText,
  capInjectOutput,
  createHookContextMessage,
  INJECT_TRUNCATION_NOTICE,
  MAX_INJECT_BYTES,
} from '../src/inject.js'

describe('capInjectOutput', () => {
  it('trims short output and leaves it untouched', () => {
    expect(capInjectOutput('  hello hook\n')).toEqual({ text: 'hello hook', truncated: false })
    expect(capInjectOutput('   \n\t ')).toEqual({ text: '', truncated: false })
  })

  it('caps multibyte output by UTF-8 bytes and appends the truncation notice', () => {
    const result = capInjectOutput('汉'.repeat(6000))
    expect(result.truncated).toBe(true)
    expect(result.text.endsWith(INJECT_TRUNCATION_NOTICE)).toBe(true)
    expect(result.text).not.toContain('\uFFFD')
    const body = result.text.slice(0, -INJECT_TRUNCATION_NOTICE.length)
    expect(body).toBe('汉'.repeat(Math.floor(MAX_INJECT_BYTES / 3)))
    expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(
      MAX_INJECT_BYTES + Buffer.byteLength(INJECT_TRUNCATION_NOTICE, 'utf8'),
    )
  })

  it('does not truncate output that lands exactly on the byte limit', () => {
    const exact = 'a'.repeat(MAX_INJECT_BYTES)
    expect(capInjectOutput(exact)).toEqual({ text: exact, truncated: false })
  })
})

describe('buildInjectedText', () => {
  it('merges hook outputs in order with 1-based hook headers', () => {
    expect(buildInjectedText([{ index: 1, text: 'first' }, { index: 3, text: 'third' }])).toBe(
      '[dsh-hooks SessionStart hook #1]\nfirst\n\n[dsh-hooks SessionStart hook #3]\nthird',
    )
    expect(buildInjectedText([])).toBe('')
  })
})

describe('createHookContextMessage', () => {
  it('builds a frozen user-role notice message with a unique id', () => {
    const text = '[dsh-hooks SessionStart hook #1]\nhello'
    const message = createHookContextMessage(text, 1)
    expect(message.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(message).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text }],
      source: {
        kind: 'dsh-hooks',
        form: 'notice',
        summary: 'SessionStart hook output (1 hook)',
      },
    })
    expect(createHookContextMessage(text, 1).id).not.toBe(message.id)
    expect(createHookContextMessage(text, 3).source.summary).toBe('SessionStart hook output (3 hooks)')
    expect(createHookContextMessage(text, 3).source.summary.length).toBeLessThanOrEqual(120)
    // DSH freezes published messages: the payload must be immutable at every level.
    expect(Object.isFrozen(message)).toBe(true)
    expect(Object.isFrozen(message.content)).toBe(true)
    expect(Object.isFrozen(message.content[0])).toBe(true)
    expect(Object.isFrozen(message.source)).toBe(true)
  })
})

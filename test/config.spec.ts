import { describe, expect, it } from 'vitest'
import { Config, HOOK_EVENTS, TURN_END_REASONS, validateHookInject } from '../src/config.js'

describe('Config schema', () => {
  it('accepts an empty hooks list', () => {
    const result = Config({ hooks: [] })
    expect(result.hooks).toEqual([])
  })

  it('defaults hooks to []', () => {
    const result = Config({})
    expect(result.hooks).toEqual([])
  })

  it('defaults guidance to enabled and accepts boolean/string values', () => {
    expect(Config({}).guidance).toBe(true)
    expect(Config({ guidance: true }).guidance).toBe(true)
    expect(Config({ guidance: false }).guidance).toBe(false)
    expect(Config({ guidance: 'zh' }).guidance).toBe('zh')
    expect(Config({ guidance: 'en' }).guidance).toBe('en')
    expect(Config({ guidance: 'Custom guidance text.' }).guidance).toBe('Custom guidance text.')
  })

  it('accepts a well-formed hook', () => {
    const result = Config({
      hooks: [{ on: 'turn/end', when: 'completed', run: 'echo hi', timeoutMs: 500 }],
    })
    expect(result.hooks).toHaveLength(1)
    expect(result.hooks?.[0]).toMatchObject({
      on: 'turn/end',
      when: 'completed',
      run: 'echo hi',
      timeoutMs: 500,
    })
  })

  it('defaults timeoutMs to 10000', () => {
    const result = Config({ hooks: [{ on: 'turn/start', run: 'echo hi' }] })
    expect(result.hooks?.[0]?.timeoutMs).toBe(10000)
  })

  it('rejects an unknown event type', () => {
    expect(() => Config({ hooks: [{ on: 'tools/pre-execute', run: 'x' }] })).toThrow()
  })

  it('accepts a hook without run (run/notify exclusivity is enforced at runtime)', () => {
    const result = Config({ hooks: [{ on: 'turn/start' }] })
    expect(result.hooks).toHaveLength(1)
    expect(result.hooks?.[0]?.run).toBeUndefined()
  })

  it('accepts every known turn/end reason kind as when', () => {
    for (const kind of ['completed', 'error', 'aborted', 'blocked', 'max-tokens', 'interrupted', 'forked']) {
      const result = Config({ hooks: [{ on: 'turn/end', when: kind, run: 'x' }] })
      expect(result.hooks?.[0]?.when).toBe(kind)
    }
  })

  it('rejects an unknown when value', () => {
    expect(() => Config({ hooks: [{ on: 'turn/end', when: 'compleated' as never, run: 'x' }] })).toThrow()
  })

  it('declares the v1 event surface', () => {
    expect(HOOK_EVENTS).toContain('turn/end')
    expect(HOOK_EVENTS).toContain('approval/asked')
    expect(HOOK_EVENTS).toContain('agent/error')
    expect(HOOK_EVENTS).toContain('SessionStart')
    expect(HOOK_EVENTS).toHaveLength(19)
  })

  it('declares and accepts every synthetic event', () => {
    for (const event of ['tree/settled', 'hook/failed', 'usage/daily']) {
      expect(HOOK_EVENTS).toContain(event)
      const result = Config({ hooks: [{ on: event as never, run: 'x' }] })
      expect(result.hooks?.[0]?.on).toBe(event)
    }
  })

  it('declares the firehose extension events', () => {
    for (const event of ['step/end', 'tool/call', 'tool/result', 'user/message', 'session/title', 'session/created', 'session/disposed']) {
      expect(HOOK_EVENTS).toContain(event)
    }
  })

  it('accepts a hook on every firehose extension event', () => {
    for (const event of ['step/end', 'tool/call', 'tool/result', 'user/message', 'session/title', 'session/created', 'session/disposed']) {
      const result = Config({ hooks: [{ on: event, run: 'x' }] })
      expect(result.hooks?.[0]?.on).toBe(event)
    }
  })

  it('declares all turn/end reason kinds', () => {
    for (const kind of ['completed', 'error', 'aborted', 'blocked', 'max-tokens', 'interrupted', 'forked']) {
      expect(TURN_END_REASONS).toContain(kind)
    }
  })

  it('compiles match regexes and defaults the execution fields', () => {
    const result = Config({
      hooks: [{ on: 'tool/call', match: { tool: '^pw', sessionName: '构建' }, run: 'x' }],
    })
    expect(result.hooks?.[0]?.match?.tool).toBeInstanceOf(RegExp)
    expect(result.hooks?.[0]?.input).toBe('env')
    expect(result.hooks?.[0]?.retries).toBe(0)
    expect(result.hooks?.[0]?.retryDelayMs).toBe(500)
  })

  it('rejects an invalid match regex', () => {
    expect(() => Config({ hooks: [{ on: 'tool/call', match: { tool: '[' }, run: 'x' }] })).toThrow()
  })

  it('accepts the stdin input mode and rejects unknown modes', () => {
    const result = Config({ hooks: [{ on: 'tool/call', input: 'stdin', run: 'x' }] })
    expect(result.hooks?.[0]?.input).toBe('stdin')
    expect(() => Config({ hooks: [{ on: 'tool/call', input: 'pipe' as never, run: 'x' }] })).toThrow()
  })

  it('accepts retries and retryDelayMs', () => {
    const result = Config({ hooks: [{ on: 'turn/end', retries: 3, retryDelayMs: 1000, run: 'x' }] })
    expect(result.hooks?.[0]).toMatchObject({ retries: 3, retryDelayMs: 1000 })
  })

  it('accepts a built-in webhook notification', () => {
    const result = Config({
      hooks: [{ on: 'turn/end', notify: { channel: 'webhook', url: 'https://hooks.example/x' } }],
    })
    expect(result.hooks?.[0]?.notify).toMatchObject({ channel: 'webhook', url: 'https://hooks.example/x', slack: false })
    expect(result.hooks?.[0]?.run).toBeUndefined()
  })

  it('accepts a desktop notification with defaults', () => {
    const result = Config({ hooks: [{ on: 'approval/asked', notify: { channel: 'desktop' } }] })
    expect(result.hooks?.[0]?.notify).toMatchObject({ channel: 'desktop', slack: false })
  })

  it('accepts the built-in feishu notification channel', () => {
    const result = Config({ hooks: [{ on: 'turn/end', notify: { channel: 'feishu' } }] })
    expect(result.hooks?.[0]?.notify).toMatchObject({ channel: 'feishu' })
    expect(result.hooks?.[0]?.run).toBeUndefined()
  })

  it('rejects unknown notify channels', () => {
    expect(() =>
      Config({ hooks: [{ on: 'turn/end', notify: { channel: 'telegram' as never } }] }),
    ).toThrow()
  })

  it('accepts history settings with defaults', () => {
    const result = Config({ history: { enabled: true, max: 100 } })
    expect(result.history).toMatchObject({ enabled: true, max: 100 })
    expect(Config({}).history).toBeUndefined()
    expect(Config({ history: {} }).history).toMatchObject({ enabled: true, max: 500 })
  })

  it('accepts per-hook execution options with defaults', () => {
    const result = Config({
      hooks: [{ on: 'turn/end', run: 'x', enabled: false, cwd: 'session', maxConcurrent: 2, debounceMs: 250 }],
    })
    expect(result.hooks?.[0]).toMatchObject({
      enabled: false,
      cwd: 'session',
      maxConcurrent: 2,
      debounceMs: 250,
    })
    const defaults = Config({ hooks: [{ on: 'turn/end', run: 'x' }] })
    expect(defaults.hooks?.[0]?.enabled).toBe(true)
    expect(defaults.hooks?.[0]?.cwd).toBeUndefined()
    expect(defaults.hooks?.[0]?.maxConcurrent).toBeUndefined()
    expect(defaults.hooks?.[0]?.debounceMs).toBeUndefined()
  })

  it('accepts cwd as an absolute path string', () => {
    const result = Config({ hooks: [{ on: 'turn/end', run: 'x', cwd: 'D:\\work\\demo' }] })
    expect(result.hooks?.[0]?.cwd).toBe('D:\\work\\demo')
  })

  it('accepts hook-level projects globs and leaves an omitted field undefined', () => {
    const scoped = Config({ hooks: [{ on: 'turn/end', run: 'x', projects: ['~/work/repo', '/srv/app/**'] }] })
    expect(scoped.hooks?.[0]?.projects).toEqual(['~/work/repo', '/srv/app/**'])
    const unscoped = Config({ hooks: [{ on: 'turn/end', run: 'x' }] })
    expect(unscoped.hooks?.[0]?.projects).toBeUndefined()
  })

  it('defaults projectHooks to an empty trust list and accepts explicit patterns', () => {
    expect(Config({}).projectHooks).toEqual([])
    const trusted = Config({ projectHooks: ['~/work/**'] })
    expect(trusted.projectHooks).toEqual(['~/work/**'])
  })

  it('compiles numeric comparison match objects and string syntax', () => {
    const result = Config({
      hooks: [{ on: 'tool/result', match: { toolDurationMs: { gt: 10000 } }, run: 'x' }],
    })
    expect(result.hooks?.[0]?.match?.toolDurationMs).toEqual({ gt: 10000 })
    const stringy = Config({ hooks: [{ on: 'tool/result', match: { toolDurationMs: '>10000' }, run: 'x' }] })
    expect(stringy.hooks?.[0]?.match?.toolDurationMs).toBeInstanceOf(RegExp)
    expect((stringy.hooks?.[0]?.match?.toolDurationMs as RegExp).source).toBe('>10000')
  })

  it('rejects a numeric match object with a non-number operand', () => {
    expect(() =>
      Config({ hooks: [{ on: 'tool/result', match: { toolDurationMs: { gt: 'many' } }, run: 'x' }] }),
    ).toThrow()
  })

  it('accepts SessionStart and defaults inject to false', () => {
    const plain = Config({ hooks: [{ on: 'SessionStart', run: 'echo hi' }] })
    expect(plain.hooks?.[0]).toMatchObject({ on: 'SessionStart', run: 'echo hi', timeoutMs: 10000 })
    expect(plain.hooks?.[0]?.inject).toBe(false)
    const injected = Config({ hooks: [{ on: 'SessionStart', run: 'echo hi', inject: true }] })
    expect(injected.hooks?.[0]?.inject).toBe(true)
  })
})

describe('validateHookInject', () => {
  it('accepts unset/false injection and valid SessionStart + run declarations', () => {
    expect(validateHookInject({ on: 'turn/end', run: 'x' }, 'hook #1')).toBeNull()
    expect(validateHookInject({ on: 'turn/end', run: 'x', inject: false }, 'hook #1')).toBeNull()
    expect(validateHookInject({ on: 'SessionStart', run: 'x', inject: true }, 'hook #1')).toBeNull()
    expect(
      validateHookInject({ on: 'SessionStart', run: 'x', inject: true, debounceMs: 0 }, 'hook #1'),
    ).toBeNull()
  })

  it('rejects invalid injection declarations with hook-labelled errors', () => {
    expect(validateHookInject({ on: 'turn/end', run: 'x', inject: true }, 'hook #2')).toContain('hook #2')
    expect(validateHookInject({ on: 'turn/end', run: 'x', inject: true }, 'hook #2')).toContain('SessionStart')
    expect(
      validateHookInject({ on: 'SessionStart', run: 'x', notify: { channel: 'desktop' }, inject: true }, 'hook #1'),
    ).toContain('notify')
    expect(validateHookInject({ on: 'SessionStart', inject: true }, 'hook #1')).toContain('run')
    expect(validateHookInject({ on: 'SessionStart', run: '   ', inject: true }, 'hook #1')).toContain('run')
    expect(
      validateHookInject({ on: 'SessionStart', run: 'x', debounceMs: 100, inject: true }, 'hook #1'),
    ).toContain('debounceMs')
    expect(validateHookInject({ on: 'SessionStart', run: 'x', inject: 'yes' as never }, 'hook #1')).toContain('布尔')
  })
})

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  describeHook,
  drainHooks,
  describeOutcome,
  evaluateHooks,
  applyMockFields,
  loadHooks,
  MOCK_BOOLEAN_FIELDS,
  MOCK_NUMERIC_FIELDS,
  MOCK_OVERRIDE_FIELDS,
  MOCK_STRING_FIELDS,
  mockContext,
  runDryRun,
} from '../src/dry-run.js'
import type { HookSpec } from '../src/config.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dsh-hooks-dry-run-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

function writePatch(hooks: unknown[]) {
  const file = join(tmp, 'cordis.patch.yml')
  writeFileSync(
    file,
    '- id: dsh-hooks\n  name: dsh-hooks\n  config:\n    hooks:\n' +
      hooks
        .map((h) => {
          const spec = h as Record<string, unknown>
          let yaml = `      - on: ${JSON.stringify(spec.on)}`
          if (spec.when) yaml += `\n        when: ${JSON.stringify(spec.when)}`
          if (Array.isArray(spec.projects)) {
            yaml += '\n        projects:'
            for (const pattern of spec.projects) yaml += `\n          - ${JSON.stringify(pattern)}`
          }
          if (spec.run) yaml += `\n        run: ${JSON.stringify(spec.run)}`
          if (spec.inject !== undefined) yaml += `\n        inject: ${String(spec.inject)}`
          if (spec.debounceMs !== undefined) yaml += `\n        debounceMs: ${String(spec.debounceMs)}`
          if (spec.match) {
            // Flow style keeps the helper tiny; YAML accepts JSON here.
            const entries = Object.entries(spec.match as Record<string, unknown>)
              .map(([key, value]) => `\n          ${JSON.stringify(key)}: ${JSON.stringify(value)}`)
              .join('')
            yaml += `\n        match:${entries}`
          }
          if (spec.notify) {
            yaml += `\n        notify:\n          channel: ${spec.notify.channel}`
            if (spec.notify.url) yaml += `\n          url: ${spec.notify.url}`
          }
          return yaml
        })
        .join('\n') +
      '\n',
    'utf8',
  )
  return file
}

describe('loadHooks', () => {
  it('extracts and normalizes the dsh-hooks block', () => {
    const file = writePatch([{ on: 'turn/end', when: 'completed', run: 'echo hi' }])
    const { hooks, source } = loadHooks('web', { patchFile: file })
    expect(source).toBe(file)
    expect(hooks).toHaveLength(1)
    expect(hooks[0]).toMatchObject({ on: 'turn/end', when: 'completed', run: 'echo hi', timeoutMs: 10000 })
  })

  it('throws when the patch file is missing or has no dsh-hooks block', () => {
    expect(() => loadHooks('web', { patchFile: join(tmp, 'missing.yml') })).toThrow('未找到')
    const other = join(tmp, 'other.yml')
    writeFileSync(other, '- id: something-else\n  name: x\n', 'utf8')
    expect(() => loadHooks('web', { patchFile: other })).toThrow('没有 id: dsh-hooks')
  })

  it('throws on invalid config (bad regex)', () => {
    const patch = join(tmp, 'bad.yml')
    writeFileSync(
      patch,
      '- id: dsh-hooks\n  name: dsh-hooks\n  config:\n    hooks:\n      - on: tool/call\n        match:\n          tool: "["\n        run: x\n',
      'utf8',
    )
    expect(() => loadHooks('web', { patchFile: patch })).toThrow()
  })

  it('validates hook-level projects globs at load time', () => {
    const bad = writePatch([{ on: 'turn/end', run: 'x', projects: ['relative/path'] }])
    expect(() => loadHooks('web', { patchFile: bad })).toThrow(/绝对路径/)
  })

  it('loads valid SessionStart inject hooks and rejects misplaced inject', () => {
    const file = writePatch([{ on: 'SessionStart', run: 'echo context', inject: true }])
    const { hooks } = loadHooks('web', { patchFile: file })
    expect(hooks[0]).toMatchObject({ on: 'SessionStart', run: 'echo context', inject: true })

    const invalid = writePatch([{ on: 'turn/end', run: 'x', inject: true }])
    expect(() => loadHooks('web', { patchFile: invalid })).toThrow(/SessionStart/)
    const debounced = writePatch([{ on: 'SessionStart', run: 'x', inject: true, debounceMs: 100 }])
    expect(() => loadHooks('web', { patchFile: debounced })).toThrow(/debounceMs/)
  })
})

describe('mockContext', () => {
  it('builds a synthetic context with overrides', () => {
    const ctx = mockContext('turn/end', { reason: 'completed', sessionName: '自定义' })
    expect(ctx).toMatchObject({
      event: 'turn/end',
      reason: 'completed',
      sessionName: '自定义',
      sessionId: 'dry-run',
      turn: 1,
    })
  })

  it('carries the session header lineage defaults on session-backed events', () => {
    const ctx = mockContext('session/created')
    expect(ctx.subagent).toBe(false)
    expect(ctx.delegationDepth).toBe(0)
    expect(typeof ctx.sessionCreatedAt).toBe('number')
    expect(ctx.sessionCreatedAt).toBeLessThanOrEqual(Date.now())
    // Optional header fields stay absent for a top-level session; they are
    // explicitly overridable when simulating a child.
    expect(ctx.parentSessionId).toBeUndefined()
    expect(ctx.agentPreset).toBeUndefined()
  })

  it('does not invent session header fields on synthetic and agent events', () => {
    for (const event of ['hook/failed', 'usage/daily', 'agent/created', 'agent/status']) {
      const ctx = mockContext(event)
      expect(ctx.subagent, event).toBeUndefined()
      expect(ctx.delegationDepth, event).toBeUndefined()
      expect(ctx.sessionCreatedAt, event).toBeUndefined()
    }
  })

  it('defaults SessionStart source to startup, carries lineage, and allows source overrides', () => {
    const ctx = mockContext('SessionStart')
    expect(ctx).toMatchObject({ event: 'SessionStart', source: 'startup', subagent: false, delegationDepth: 0 })
    expect(typeof ctx.sessionCreatedAt).toBe('number')
    expect(ctx.sessionCreatedAt).toBeLessThanOrEqual(Date.now())

    const resumed = applyMockFields(ctx, { source: 'resume', subagent: true, parentSessionId: 'parent-1' })
    expect(resumed.ignored).toEqual([])
    expect(resumed.ctx).toMatchObject({
      event: 'SessionStart',
      source: 'resume',
      subagent: true,
      parentSessionId: 'parent-1',
    })
  })

  it('seeds event-specific source defaults', () => {
    expect(mockContext('user/message').source).toBe('user')
    expect(mockContext('session/title').source).toBe('fallback')
    expect(mockContext('turn/end').source).toBeUndefined()
  })
})

describe('evaluateHooks', () => {
  const hooks = [
    { on: 'turn/end', when: 'completed', run: 'node a.mjs' },
    { on: 'turn/end', when: 'error', run: 'node b.mjs' },
    { on: 'tool/call', run: 'node c.mjs' },
    { on: 'tool/call', match: { tool: /^ssh/ }, run: 'node d.mjs' },
  ] as HookSpec[]
  const ctx = mockContext('turn/end', { reason: 'completed' })

  it('marks matching hooks and explains the skipped ones', () => {
    const lines = evaluateHooks(hooks, 'turn/end', ctx, 'completed')
    expect(lines.map((l) => l.matched)).toEqual([true, false, false, false])
    expect(lines[0].why).toBe('')
    expect(lines[1].why).toContain('completed')
    expect(lines[2].why).toContain('事件不匹配')
    expect(lines[3].why).toContain('事件不匹配')
  })

  it('applies match filters to matching events', () => {
    const toolCtx = mockContext('tool/call', { tool: 'ssh_exec' })
    const lines = evaluateHooks(hooks, 'tool/call', toolCtx)
    expect(lines.map((l) => l.matched)).toEqual([false, false, true, true])
    const nonSsh = mockContext('tool/call', { tool: 'read' })
    expect(evaluateHooks(hooks, 'tool/call', nonSsh).map((l) => l.matched)).toEqual([false, false, true, false])
  })

  it('explains enabled: false hooks', () => {
    const disabled = [{ on: 'turn/end', run: 'x', enabled: false }] as HookSpec[]
    const lines = evaluateHooks(disabled, 'turn/end', ctx, 'completed')
    expect(lines[0].matched).toBe(false)
    expect(lines[0].why).toContain('enabled: false')
  })

  it('evaluates numeric match filters in dry-run', () => {
    const numeric = [{ on: 'tool/result', match: { toolDurationMs: { gt: 10000 } }, run: 'x' }] as HookSpec[]
    expect(evaluateHooks(numeric, 'tool/result', mockContext('tool/result', { toolDurationMs: 15000 }))[0].matched).toBe(true)
    expect(evaluateHooks(numeric, 'tool/result', mockContext('tool/result', { toolDurationMs: 500 }))[0].matched).toBe(false)
  })

  it('matches documented session-lineage filters without extra overrides', () => {
    const lineage = [
      { on: 'session/created', match: { subagent: /^false$/, delegationDepth: /^0$/ }, run: 'x' },
      { on: 'session/created', match: { parentSessionId: /^parent-1$/ }, run: 'y' },
    ] as HookSpec[]
    const lines = evaluateHooks(lineage, 'session/created', mockContext('session/created'))
    expect(lines.map((l) => l.matched)).toEqual([true, false])
  })
})

describe('describeHook', () => {
  it('renders run, notify, when, and match', () => {
    expect(describeHook({ on: 'turn/end', when: 'completed', run: 'echo hi' })).toBe('[turn/end when=completed] run: echo hi')
    expect(describeHook({ on: 'approval/asked', notify: { channel: 'desktop' } })).toBe('[approval/asked] notify: desktop')
    expect(describeHook({ on: 'tool/call', match: { tool: /^pw/ }, run: 'x' })).toContain('"tool":"^pw"')
  })

  it('renders execution options and numeric match values', () => {
    const summary = describeHook({ on: 'step/end', run: 'x', cwd: 'session', maxConcurrent: 2, debounceMs: 250 })
    expect(summary).toContain('cwd:session')
    expect(summary).toContain('maxConcurrent:2')
    expect(summary).toContain('debounceMs:250')
    expect(describeHook({ on: 'step/end', run: 'x', enabled: false })).toContain('enabled:false')
    expect(describeHook({ on: 'SessionStart', run: 'x', inject: true })).toContain('inject:true')
    expect(describeHook({ on: 'tool/result', match: { toolDurationMs: { gt: 10000 } }, run: 'x' })).toContain('"toolDurationMs":"{\\"gt\\":10000}"')
    expect(describeHook({ on: 'tool/result', match: { toolDurationMs: />10000/ }, run: 'x' })).toContain('">10000"')
  })
})

describe('runDryRun', () => {
  it('prints a report and never executes without --execute', async () => {
    const file = writePatch([
      { on: 'turn/end', when: 'completed', run: 'echo hi' },
      { on: 'tool/call', run: 'echo x' },
    ])
    const lines: string[] = []
    const result = await runDryRun({
      profile: 'web',
      event: 'turn/end',
      reason: 'completed',
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    expect(result).toEqual({ matched: 1, total: 2 })
    const text = lines.join('\n')
    expect(text).toContain('✅ [1]')
    expect(text).toContain('⏭ [2]')
    expect(text).toContain('--execute')
  })

  it('waits for the hook and reports its real outcome with --execute', async () => {
    // A tiny script keeps the command free of shell metacharacters, so the test
    // exercises the real spawn on every platform.
    const script = join(tmp, 'exits-zero.mjs')
    writeFileSync(script, 'process.exit(0)\n')
    const file = writePatch([{ on: 'turn/end', when: 'completed', run: `node "${script}"` }])
    const lines: string[] = []
    await runDryRun({
      profile: 'web',
      event: 'turn/end',
      reason: 'completed',
      execute: true,
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    const text = lines.join('\n')
    // Reporting used to stop at "spawned" and exit on top of the child.
    expect(text).toContain('exit-0')
    expect(text).toContain('退出码 0')
    expect(text).not.toContain('fire-and-forget')
  })

  it('surfaces a non-zero exit instead of implying success', async () => {
    const script = join(tmp, 'exits-three.mjs')
    writeFileSync(script, 'process.exit(3)\n')
    const file = writePatch([{ on: 'turn/end', when: 'completed', run: `node "${script}"` }])
    const lines: string[] = []
    await runDryRun({
      profile: 'web',
      event: 'turn/end',
      reason: 'completed',
      execute: true,
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    const text = lines.join('\n')
    expect(text).toContain('exit-nonzero')
    expect(text).toContain('退出码 3')
  })

  it('previews inject hook stdout on --execute and states that nothing was injected', async () => {
    const script = join(tmp, 'inject-output.mjs')
    writeFileSync(script, "process.stdout.write('hello from SessionStart\\nsecond line\\n')\n")
    const file = writePatch([{ on: 'SessionStart', inject: true, run: `node "${script}"` }])
    const lines: string[] = []
    const result = await runDryRun({
      profile: 'web',
      event: 'SessionStart',
      execute: true,
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    expect(result).toEqual({ matched: 1, total: 1 })
    const text = lines.join('\n')
    expect(text).toContain('inject:true')
    expect(text).toContain('未注入模型上下文')
    expect(text).toContain('[1] stdout 预览')
    expect(text).toContain('hello from SessionStart')
    expect(text).toContain('second line')
  })

  it('reports non-zero inject hooks without printing a stdout preview', async () => {
    const script = join(tmp, 'inject-fails.mjs')
    writeFileSync(script, "process.stdout.write('partial output\\n'); process.exit(2)\n")
    const file = writePatch([{ on: 'SessionStart', inject: true, run: `node "${script}"` }])
    const lines: string[] = []
    await runDryRun({
      profile: 'web',
      event: 'SessionStart',
      execute: true,
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    const text = lines.join('\n')
    expect(text).toContain('exit-nonzero')
    expect(text).toContain('退出码 2')
    expect(text).not.toContain('stdout 预览')
    expect(text).not.toContain('partial output')
  })

  it('simulates numeric fields so count-based matches become reachable', async () => {    const file = writePatch([
      { on: 'turn/end', match: { runningSubagents: '^0$' }, run: 'echo idle' },
      { on: 'turn/end', match: { runningSubagents: { gt: 0 } }, run: 'echo busy' },
    ])
    const idleLines: string[] = []
    const idle = await runDryRun({
      profile: 'web',
      event: 'turn/end',
      paths: { patchFile: file },
      print: (l) => idleLines.push(l),
    })
    // The turn/end mock carries the count the runtime always provides (0),
    // so the documented `runningSubagents: '^0$'` pattern is reachable again.
    expect(idle.matched).toBe(1)
    expect(idleLines.join('\n')).toContain('✅ [1]')

    const busyLines: string[] = []
    const busy = await runDryRun({
      profile: 'web',
      event: 'turn/end',
      fields: { runningSubagents: 3 },
      paths: { patchFile: file },
      print: (l) => busyLines.push(l),
    })
    expect(busy.matched).toBe(1)
    expect(busyLines.join('\n')).toContain('模拟字段：runningSubagents=3')
    expect(busyLines.join('\n')).toContain('✅ [2]')
  })

  it('names fields it cannot simulate instead of dropping them silently', async () => {
    const file = writePatch([{ on: 'turn/end', run: 'echo hi' }])
    const lines: string[] = []
    await runDryRun({
      profile: 'web',
      event: 'turn/end',
      fields: { nope: 1, durationMs: 'soon', turn: 7 },
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    const text = lines.join('\n')
    expect(text).toContain('已忽略无法模拟的字段：nope, durationMs')
    expect(text).toContain('模拟字段：turn=7')
  })

  it('simulates documented string, boolean, and nested numeric context fields', async () => {
    const file = writePatch([
      {
        on: 'user/message',
        match: {
          subagent: '^true$',
          parentSessionId: '^parent-1$',
          delegationDepth: '^1$',
          agentPreset: '^standard$',
          source: '^agent$',
        },
        run: 'echo child',
      },
    ])
    const lines: string[] = []
    const result = await runDryRun({
      profile: 'web',
      event: 'user/message',
      fields: {
        subagent: true,
        parentSessionId: 'parent-1',
        delegationDepth: 1,
        agentPreset: 'standard',
        source: 'agent',
      },
      paths: { patchFile: file },
      print: (l) => lines.push(l),
    })
    expect(result.matched).toBe(1)
    const text = lines.join('\n')
    expect(text).toContain('模拟字段：subagent=true, parentSessionId=parent-1, delegationDepth=1, agentPreset=standard, source=agent')
    expect(text).toContain('✅ [1]')
  })

  it('evaluates hook-level projects against the simulated cwd (--field cwd / --cwd)', async () => {
    const scope = join(tmp, 'work', 'repo')
    const file = writePatch([{ on: 'user/message', projects: [scope], run: 'echo scoped' }])

    const insideLines: string[] = []
    const inside = await runDryRun({
      profile: 'web',
      event: 'user/message',
      fields: { cwd: join(scope, 'src') },
      paths: { patchFile: file },
      print: (l) => insideLines.push(l),
    })
    expect(inside).toEqual({ matched: 1, total: 1 })
    expect(insideLines.join('\n')).toContain('projects:')
    expect(insideLines.join('\n')).toContain('✅ [1]')

    const outsideLines: string[] = []
    const outside = await runDryRun({
      profile: 'web',
      event: 'user/message',
      fields: { cwd: `${scope}-other` },
      paths: { patchFile: file },
      print: (l) => outsideLines.push(l),
    })
    expect(outside.matched).toBe(0)
    expect(outsideLines.join('\n')).toContain('项目范围不匹配（projects）')
  })
})

describe('applyMockFields', () => {
  it('applies finite numbers for whitelisted fields only', () => {
    const { ctx, ignored } = applyMockFields(mockContext('turn/end'), { turn: 4, durationMs: 900, nope: 1 })
    expect(ctx.turn).toBe(4)
    expect(ctx.durationMs).toBe(900)
    expect(ignored).toEqual(['nope'])
  })

  it('rejects non-finite and non-numeric values', () => {
    const { ctx, ignored } = applyMockFields(mockContext('tool/result'), {
      durationMs: Number.NaN,
      runningSubagents: '2',
      usageInputTokens: Number.POSITIVE_INFINITY,
    })
    expect(ignored).toEqual(['durationMs', 'runningSubagents', 'usageInputTokens'])
    expect(ctx.durationMs).toBeUndefined()
    expect(ctx.usageInputTokens).toBeUndefined()
  })

  it('returns the context untouched without fields, and never mutates the input', () => {
    const base = mockContext('turn/end')
    expect(applyMockFields(base, undefined)).toEqual({ ctx: base, ignored: [] })
    applyMockFields(base, { turn: 9 })
    expect(base.turn).toBe(1)
  })

  it('accepts documented string fields and boolean fields (including CLI text literals)', () => {
    const { ctx, ignored } = applyMockFields(mockContext('user/message'), {
      parentSessionId: 'parent-1',
      agentPreset: 'custom',
      source: 'agent',
      subagent: 'true',
      delegationDepth: 2,
      sessionCreatedAt: 1750000000000,
    })
    expect(ignored).toEqual([])
    expect(ctx).toMatchObject({
      parentSessionId: 'parent-1',
      agentPreset: 'custom',
      source: 'agent',
      subagent: true,
      delegationDepth: 2,
      sessionCreatedAt: 1750000000000,
    })

    expect(applyMockFields(mockContext('session/created'), { subagent: false }).ctx.subagent).toBe(false)
    expect(applyMockFields(mockContext('session/created'), { subagent: 'false' }).ctx.subagent).toBe(false)
  })

  it('rejects wrong types for string/boolean fields instead of coercing them', () => {
    const { ctx, ignored } = applyMockFields(mockContext('session/created'), {
      parentSessionId: 42,
      agentPreset: false,
      source: 7,
      subagent: 'yes',
      delegationDepth: '1',
      sessionCreatedAt: 'now',
    })
    expect(ignored).toEqual(['parentSessionId', 'agentPreset', 'source', 'subagent', 'delegationDepth', 'sessionCreatedAt'])
    expect(ctx.parentSessionId).toBeUndefined()
    expect(ctx.subagent).toBe(false)
    expect(ctx.delegationDepth).toBe(0)
  })
})

describe('mockContext field presence', () => {
  it('carries the always-present turn/end fields', () => {
    expect(mockContext('turn/end').runningSubagents).toBe(0)
    expect(mockContext('step/end').runningSubagents).toBeUndefined()
  })

  it('exposes a documented whitelist of simulatable fields', () => {
    for (const field of [
      'runningSubagents',
      'durationMs',
      'usageInputTokens',
      'usageOutputTokens',
      'delegationDepth',
      'sessionCreatedAt',
    ]) {
      expect(MOCK_NUMERIC_FIELDS).toContain(field)
      expect(MOCK_OVERRIDE_FIELDS).toContain(field)
    }
    for (const field of ['parentSessionId', 'agentPreset', 'source', 'cwd']) {
      expect(MOCK_STRING_FIELDS).toContain(field)
      expect(MOCK_OVERRIDE_FIELDS).toContain(field)
    }
    for (const field of ['subagent']) {
      expect(MOCK_BOOLEAN_FIELDS).toContain(field)
      expect(MOCK_OVERRIDE_FIELDS).toContain(field)
    }
  })
})

describe('drainHooks / describeOutcome', () => {
  it('waits until nothing is in flight', async () => {
    let inFlight = 2
    const runner = { stats: () => ({ inFlight }) }
    setTimeout(() => {
      inFlight = 0
    }, 40)
    expect(await drainHooks(runner, 2000)).toBe(true)
    expect(inFlight).toBe(0)
  })

  it('gives up at the deadline and reports that children are still running', async () => {
    const runner = { stats: () => ({ inFlight: 1 }) }
    expect(await drainHooks(runner, 60)).toBe(false)
  })

  it('formats a finished record in one line', () => {
    expect(describeOutcome({ kind: 'run', event: 'turn/end', command: 'node x', outcome: 'exit-0', exitCode: 0, durationMs: 42 })).toBe(
      'exit-0 · 退出码 0 · 42ms',
    )
    expect(
      describeOutcome({
        kind: 'run',
        event: 'turn/end',
        command: 'node x',
        outcome: 'exit-nonzero',
        exitCode: 3,
        error: 'boom\n  second line',
      }),
    ).toBe('exit-nonzero · 退出码 3 · boom second line')
    // A runaway stderr tail is truncated, not dumped.
    const long = describeOutcome({
      kind: 'run',
      event: 'turn/end',
      command: 'node x',
      outcome: 'exit-nonzero',
      error: 'x'.repeat(500),
    })
    expect(long.length).toBeLessThanOrEqual('exit-nonzero · '.length + 201)
    expect(long.endsWith('…')).toBe(true)
  })
})

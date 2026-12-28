import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  apply,
  countRunningSubagents,
  DSH_HOOKS_GUIDANCE,
  DSH_HOOKS_GUIDANCE_EN,
  DSH_HOOKS_GUIDANCE_TEXTS,
  inspectSubagentTree,
  resolveGuidance,
} from '../src/index.js'

// Mock spawn so dispatched hooks never launch real shells in tests.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
import { spawn } from 'node:child_process'

/** Minimal cordis Context fake: get/on/effect only, services injected. */
function fakeCtx(services: Record<string, unknown> = {}) {
  const listeners = new Map<string, Array<(a?: unknown, b?: unknown) => void>>()
  const effectLabels: string[] = []
  const ctx = {
    get: (name: string) => services[name],
    on: (name: string, cb: (a?: unknown, b?: unknown) => void) => {
      const list = listeners.get(name) ?? []
      list.push(cb)
      listeners.set(name, list)
    },
    effect: (fn: () => unknown, label?: string) => {
      effectLabels.push(label ?? '')
      fn()
      return () => {}
    },
    logger: undefined,
  }
  return { ctx: ctx as unknown as Context, listeners, effectLabels }
}

/** EventEmitter-like fake child with registered listener storage. */
function fakeChild() {
  const listeners: Record<string, Array<(v?: unknown) => void>> = {}
  const child = {
    pid: 12345,
    stdin: {
      on: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    },
    stdout: {
      on: vi.fn((event: string, cb: (v?: unknown) => void) => {
        ;(listeners[event] ??= []).push(cb)
      }),
    },
    stderr: {
      on: vi.fn((event: string, cb: (v?: unknown) => void) => {
        ;(listeners[event] ??= []).push(cb)
      }),
    },
    unref: vi.fn(),
    kill: vi.fn(),
    on: vi.fn((event: string, cb: (v?: unknown) => void) => {
      ;(listeners[event] ??= []).push(cb)
      return child
    }),
    emit(event: string, value?: unknown) {
      for (const cb of listeners[event] ?? []) cb(value)
    },
  }
  return child
}
let fakeChildRef: ReturnType<typeof fakeChild>

const spawnMock = vi.mocked(spawn)

afterEach(() => {
  vi.clearAllMocks()
})

describe('apply soft-dependency wiring', () => {
  it('works without webServer or systemPrompt (CLI/headless)', () => {
    const { ctx, listeners, effectLabels } = fakeCtx()
    expect(() => apply(ctx, { hooks: [] })).not.toThrow()
    expect(listeners.has('session/event')).toBe(true)
    expect(effectLabels).toEqual([''])
  })

  it('registers /dsh-hooks routes when webServer exists', () => {
    const registered: string[] = []
    const webServer = {
      register: (spec: { kind: string; path: string }) => {
        registered.push(`${spec.kind}:${spec.path}`)
        return () => {}
      },
    }
    const { ctx, effectLabels } = fakeCtx({ webServer })
    apply(ctx, { hooks: [] })
    expect(registered).toEqual(['prefix:/dsh-hooks'])
    expect(effectLabels).toContain('dsh-hooks: /dsh-hooks routes')
  })

  it('installs the agent guidance section when systemPrompt exists', () => {
    const sections: { name: string; order?: number; text: string }[] = []
    const systemPrompt = {
      section: (spec: { name: string; order?: number; text: string }) => {
        sections.push(spec)
        return () => {}
      },
    }
    const { ctx, effectLabels } = fakeCtx({ systemPrompt })
    apply(ctx, { hooks: [] })
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ name: 'plugin:dsh-hooks', order: 200, text: DSH_HOOKS_GUIDANCE })
    expect(effectLabels).toContain('dsh-hooks: prompt section')
  })

  it('installs built-in English, localized, or custom guidance per config', () => {
    const sections: Array<{ name: string; order?: number; text: string }> = []
    const systemPrompt = {
      section: (spec: { name: string; order?: number; text: string }) => {
        sections.push(spec)
        return () => {}
      },
    }
    const { ctx } = fakeCtx({ systemPrompt })

    apply(ctx, { hooks: [], guidance: 'en' })
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ name: 'plugin:dsh-hooks', order: 200, text: DSH_HOOKS_GUIDANCE_EN })
    expect(sections[0].text).not.toBe(DSH_HOOKS_GUIDANCE)
    expect(sections[0].text).toContain('dsh-hooks')

    apply(ctx, { hooks: [], guidance: 'EN' })
    expect(sections).toHaveLength(2)
    expect(sections[1].text).toBe(DSH_HOOKS_GUIDANCE_EN)

    apply(ctx, { hooks: [], guidance: '  Use dsh-hooks only when asked.  ' })
    expect(sections).toHaveLength(3)
    expect(sections[2].text).toBe('  Use dsh-hooks only when asked.  ')
  })

  it('does not register the guidance section when disabled or blank', () => {
    for (const guidance of [false, '', '   '] as const) {
      const sections: Array<{ name: string; text: string }> = []
      const systemPrompt = {
        section: (spec: { name: string; text: string }) => {
          sections.push(spec)
          return () => {}
        },
      }
      const { ctx, effectLabels } = fakeCtx({ systemPrompt })
      apply(ctx, { hooks: [], guidance })
      expect(sections).toEqual([])
      expect(effectLabels).not.toContain('dsh-hooks: prompt section')
    }
  })

  it('skips both extras when neither service exists', () => {
    const { ctx, effectLabels } = fakeCtx()
    apply(ctx, { hooks: [] })
    expect(effectLabels.filter((l) => l.includes('routes') || l.includes('prompt'))).toEqual([])
  })
})

describe('resolveGuidance', () => {
  it('keeps the built-in Chinese text as the default and for true/zh', () => {
    expect(resolveGuidance(undefined)).toBe(DSH_HOOKS_GUIDANCE)
    expect(resolveGuidance(true)).toBe(DSH_HOOKS_GUIDANCE)
    expect(resolveGuidance('zh')).toBe(DSH_HOOKS_GUIDANCE_TEXTS.zh)
    expect(resolveGuidance(' zh ')).toBe(DSH_HOOKS_GUIDANCE)
  })

  it('selects the built-in English text for en (case-insensitive)', () => {
    expect(resolveGuidance('en')).toBe(DSH_HOOKS_GUIDANCE_EN)
    expect(resolveGuidance(' EN ')).toBe(DSH_HOOKS_GUIDANCE_EN)
    expect(DSH_HOOKS_GUIDANCE_TEXTS.en).toBe(DSH_HOOKS_GUIDANCE_EN)
    expect(DSH_HOOKS_GUIDANCE_EN).not.toBe(DSH_HOOKS_GUIDANCE)
  })

  it('disables the section for false or blank strings', () => {
    expect(resolveGuidance(false)).toBeUndefined()
    expect(resolveGuidance('')).toBeUndefined()
    expect(resolveGuidance('   ')).toBeUndefined()
  })

  it('returns any other non-empty string verbatim as custom guidance', () => {
    expect(resolveGuidance('Custom guidance.')).toBe('Custom guidance.')
    expect(resolveGuidance('  keep surrounding spaces  ')).toBe('  keep surrounding spaces  ')
  })
})

describe('countRunningSubagents', () => {
  // The fallback scan reads the durable header link (`session.header.parentSession`)
  // because dsh 0.2.1-rc.3 removed AgentRegistry.isOwnedBy().
  const mk = (id: string, status = 'idle', parentSession?: string) => ({
    id,
    status,
    ...(parentSession === undefined ? {} : { session: { header: { parentSession } } }),
  })
  const parent = mk('session-main')
  const runningChild = mk('sub-1', 'running', 'session-main')
  const idleChild = mk('sub-2')
  const runningGrandchild = mk('sub-2a', 'running', 'sub-2')
  const otherRoot = mk('session-other', 'running')

  const agents = {
    get: (id: string) =>
      ({ 'session-main': parent, 'sub-1': runningChild, 'sub-2': idleChild, 'sub-2a': runningGrandchild, 'session-other': otherRoot })[id],
    list: () => [parent, runningChild, idleChild, runningGrandchild, otherRoot],
  }
  const descendants = (rows: Array<{ id: string }>) => ({ listDescendants: async () => rows })

  it('counts running descendants from the durable session tree', async () => {
    await expect(countRunningSubagents(agents, descendants([{ id: 'sub-1' }]), 'session-main')).resolves.toBe(1)
  })

  it('does not count settled or idle children', async () => {
    await expect(countRunningSubagents(agents, descendants([{ id: 'sub-2' }]), 'session-main')).resolves.toBe(0)
  })

  it('counts running grandchildren below an idle child', async () => {
    await expect(countRunningSubagents(agents, descendants([{ id: 'sub-2' }, { id: 'sub-2a' }]), 'session-main')).resolves.toBe(1)
  })

  it('excludes other sessions entirely', async () => {
    await expect(countRunningSubagents(agents, descendants([]), 'session-other')).resolves.toBe(0)
  })

  it('returns 0 for an unknown session', async () => {
    await expect(countRunningSubagents(agents, descendants([{ id: 'sub-1' }]), 'nope')).resolves.toBe(0)
  })

  it('returns 0 when listing throws and the header scan finds no child', async () => {
    const broken = { listDescendants: async () => { throw new Error('boom') } }
    const unrelated = {
      get: (id: string) => (id === 'session-main' ? mk('session-main') : undefined),
      list: () => [mk('session-main'), mk('stranger', 'running', 'session-other')],
    }
    await expect(countRunningSubagents(unrelated, broken, 'session-main')).resolves.toBe(0)
  })

  it('finds direct children through the header scan when the subagents service is absent', async () => {
    await expect(countRunningSubagents(agents, undefined, 'session-main')).resolves.toBe(1)
  })

  it('finds direct children through the header scan when listing throws', async () => {
    const broken = { listDescendants: async () => { throw new Error('boom') } }
    await expect(countRunningSubagents(agents, broken, 'session-main')).resolves.toBe(1)
  })

  it('does not consult the registry when listing succeeds with no descendants', async () => {
    // A lying registry would claim a live child; the successful empty listing
    // must win, keeping ordinary subagent-free turns scan-free.
    let scans = 0
    const lying = {
      ...agents,
      list: () => {
        scans++
        return agents.list()
      },
    }
    await expect(countRunningSubagents(lying, descendants([]), 'session-main')).resolves.toBe(0)
    expect(scans).toBe(0)
  })
})

describe('inspectSubagentTree', () => {
  const mk = (id: string, status = 'idle', parentSession?: string) => ({
    id,
    status,
    ...(parentSession === undefined ? {} : { session: { header: { parentSession } } }),
  })
  const parent = mk('session-main')
  const runningChild = mk('sub-1', 'running', 'session-main')
  const idleChild = mk('sub-2', 'idle', 'session-main')
  const agents = {
    get: (id: string) => ({ 'session-main': parent, 'sub-1': runningChild, 'sub-2': idleChild })[id],
    list: () => [parent, runningChild, idleChild],
  }
  const descendants = (rows: Array<{ id: string; kind?: string }>) => ({ listDescendants: async () => rows })

  it('reports running and total from the durable tree', async () => {
    await expect(inspectSubagentTree(agents, descendants([{ id: 'sub-1' }, { id: 'sub-2' }]), 'session-main')).resolves.toEqual({
      running: 1,
      total: 2,
    })
  })

  it('counts idle/settled descendants in the total but not in running', async () => {
    await expect(inspectSubagentTree(agents, descendants([{ id: 'sub-2' }]), 'session-main')).resolves.toEqual({
      running: 0,
      total: 1,
    })
  })

  it('returns zero totals for an unknown session', async () => {
    await expect(inspectSubagentTree(agents, descendants([{ id: 'sub-1' }]), 'nope')).resolves.toEqual({ running: 0, total: 0 })
  })

  it('falls back to the session-header scan for both counts (direct children only)', async () => {
    await expect(inspectSubagentTree(agents, undefined, 'session-main')).resolves.toEqual({ running: 1, total: 2 })
  })

  it('keeps dsh 0.2 diagnostic rows out of the descendant total', async () => {
    const rows = [
      { id: 'sub-1', kind: 'child' },
      { id: 'sub-broken', kind: 'diagnostic' },
      { id: 'sub-2', kind: 'child' },
    ]
    await expect(inspectSubagentTree(agents, descendants(rows), 'session-main')).resolves.toEqual({
      running: 1,
      total: 2,
    })
  })
})

describe('turn/end dispatch wiring', () => {
  const sessionObj = { id: 'session-main', header: { cwd: 'C:/tmp' }, events: [] }
  const turnEndEvent = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
  const userMessageEvent = { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }
  const parent = { id: 'session-main', status: 'idle' }
  const runningChild = { id: 'sub-1', status: 'running', session: { header: { parentSession: 'session-main' } } }
  const agents = {
    get: (id: string) => (id === 'session-main' ? parent : id === 'sub-1' ? runningChild : undefined),
    list: () => [parent, runningChild],
  }
  const subagents = { listDescendants: async () => [{ id: 'sub-1' }] }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  const spawnEnv = () => {
    const [, options] = spawnMock.mock.calls[0] as [string, { env: Record<string, string | undefined> }]
    return options.env ?? {}
  }

  function wire(services: Record<string, unknown>, config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx(services)
    apply(ctx, config)
    const sessionEvent = listeners.get('session/event')
    return { emit: (event: unknown = turnEndEvent) => sessionEvent?.[0]?.(sessionObj, event) }
  }

  it('fills the running-subagent count before dispatching turn/end hooks', async () => {
    const { emit } = wire(
      { agents, subagents },
      { hooks: [{ on: 'turn/end', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    emit()
    // Deferred dispatch: nothing may run before the async count resolves.
    expect(spawnMock).not.toHaveBeenCalled()

    await flush()
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_RUNNING_SUBAGENTS).toBe('1')
  })

  it('still dispatches (count 0) when the agents service is missing', async () => {
    const { emit } = wire({}, { hooks: [{ on: 'turn/end', run: 'node -e ""' }], history: { enabled: false } })
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    emit()
    await flush()
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_RUNNING_SUBAGENTS).toBe('0')
  })

  it('falls back to the header scan (count 1) when the descendant listing throws', async () => {
    const broken = { listDescendants: async () => { throw new Error('boom') } }
    const { emit } = wire(
      { agents, subagents: broken },
      { hooks: [{ on: 'turn/end', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    emit()
    await flush()
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_RUNNING_SUBAGENTS).toBe('1')
  })

  it('dispatches non-turn/end events synchronously, without the field', async () => {
    const { emit } = wire(
      { agents, subagents },
      { hooks: [{ on: 'user/message', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    emit(userMessageEvent)
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_RUNNING_SUBAGENTS).toBeUndefined()

    await flush()
    expect(spawnMock).toHaveBeenCalledOnce()
  })
})

describe('tree/settled wiring', () => {
  const parentSession = { id: 'session-main', header: { cwd: 'C:/tmp' }, events: [] }
  const childSession = { id: 'sub-1', header: { cwd: 'C:/tmp' }, events: [] }
  const turnEndEvent = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }

  let running = true
  const agents = {
    get: (id: string) => {
      if (id === 'session-main') return { id, status: 'idle' }
      if (id === 'sub-1') return { id, status: running ? 'running' : 'idle' }
      return undefined
    },
    list: () => [],
  }
  // The durable descendant tree keeps settled children; only the live
  // registry status flips when the child's agent goes idle.
  const subagents = { listDescendants: async () => [{ id: 'sub-1' }] }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  const spawnEnv = () => {
    const [, options] = spawnMock.mock.calls[0] as [string, { env: Record<string, string | undefined> }]
    return options.env ?? {}
  }

  function wireTree(services: Record<string, unknown>, config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx(services)
    apply(ctx, config)
    return {
      sessionEvent: (session: unknown, event: unknown) => listeners.get('session/event')?.[0]?.(session, event),
      agentStatus: (payload: unknown) => listeners.get('agent/status')?.[0]?.(payload),
      agentDisposed: (payload: unknown) => listeners.get('agent/disposed')?.[0]?.(payload),
      sessionDisposed: (session: unknown) => listeners.get('session/disposed')?.[0]?.(session),
    }
  }

  beforeEach(() => {
    running = true
  })

  it('emits tree/settled on the parent once the watched tree reaches zero', async () => {
    const { sessionEvent } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent) // handoff: child still running
    await flush()
    expect(spawnMock).not.toHaveBeenCalled()

    running = false
    sessionEvent(childSession, turnEndEvent) // child settles → refresh finds zero
    await flush()

    expect(spawnMock).toHaveBeenCalledOnce()
    const env = spawnEnv()
    expect(env.DSH_HOOK_EVENT).toBe('tree/settled')
    expect(env.DSH_HOOK_SESSION_ID).toBe('session-main')
    expect(env.DSH_HOOK_TOTAL_SUBAGENTS).toBe('1')
    expect(Number(env.DSH_HOOK_TREE_DURATION_MS)).toBeGreaterThanOrEqual(0)
  })

  it('settles watched trees on agent/status transitions too', async () => {
    const { sessionEvent, agentStatus } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent)
    await flush()
    expect(spawnMock).not.toHaveBeenCalled()

    running = false
    agentStatus({ agent: { id: 'sub-1' }, status: 'idle' })
    await flush()

    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_EVENT).toBe('tree/settled')
  })

  it('settles watched trees when the child agent is disposed instead of settling', async () => {
    const { sessionEvent, agentDisposed } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent)
    await flush()
    expect(spawnMock).not.toHaveBeenCalled()

    running = false // interrupted/killed: registry entry gone, tree lists it but not running
    agentDisposed({ agent: { id: 'sub-1' } })
    await flush()

    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_EVENT).toBe('tree/settled')
  })

  it('never watches a turn that ended with no running subagents', async () => {
    running = false
    const { sessionEvent } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent)
    await flush()
    sessionEvent(childSession, turnEndEvent)
    await flush()

    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('re-arms through repeated activity and emits exactly once on settle', async () => {
    const { sessionEvent } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent)
    await flush()
    sessionEvent(childSession, turnEndEvent) // still running → re-arm
    await flush()
    sessionEvent(childSession, turnEndEvent) // still running → re-arm again
    await flush()
    expect(spawnMock).not.toHaveBeenCalled()

    running = false
    sessionEvent(childSession, turnEndEvent)
    await flush()
    await flush()

    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnEnv().DSH_HOOK_EVENT).toBe('tree/settled')
  })

  it('drops the watch when the watched session is disposed', async () => {
    const { sessionEvent, sessionDisposed } = wireTree(
      { agents, subagents },
      { hooks: [{ on: 'tree/settled', run: 'node -e ""' }], history: { enabled: false } },
    )
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)

    sessionEvent(parentSession, turnEndEvent)
    await flush()
    sessionDisposed(parentSession)
    await flush()

    running = false
    sessionEvent(childSession, turnEndEvent)
    await flush()

    expect(spawnMock).not.toHaveBeenCalled()
  })
})

describe('hook/failed alerts', () => {
  const sessionObj = { id: 'session-main', header: { cwd: 'C:/tmp' }, events: [] }
  const userMessageEvent = { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  const spawnEnv = (call: number) => {
    const [, options] = spawnMock.mock.calls[call] as [string, { env: Record<string, string | undefined> }]
    return options.env ?? {}
  }
  const failingChildren = () => {
    const children: ReturnType<typeof fakeChild>[] = []
    spawnMock.mockImplementation(() => {
      const child = fakeChild()
      children.push(child)
      return child as never
    })
    return children
  }

  function wireAlerts(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx({})
    apply(ctx, config)
    return { emit: () => listeners.get('session/event')?.[0]?.(sessionObj, userMessageEvent) }
  }

  it('emits hook/failed after 3 consecutive non-zero exits and dedups the streak', () => {
    const children = failingChildren()
    const { emit } = wireAlerts({
      hooks: [
        { on: 'user/message', run: 'node -e ""' },
        { on: 'hook/failed', run: 'node -e alert' },
      ],
      history: { enabled: false },
    })

    for (let i = 0; i < 3; i++) {
      emit()
      children[i]?.emit('close', 1)
    }
    // 3 failing runs + 1 alert emission.
    expect(spawnMock).toHaveBeenCalledTimes(4)
    const env = spawnEnv(3)
    expect(env.DSH_HOOK_EVENT).toBe('hook/failed')
    expect(env.DSH_HOOK_FAILED_HOOK).toContain('user/message')
    expect(env.DSH_HOOK_FAILURES).toBe('3')

    // Dedup: further failures keep counting but never re-emit.
    emit()
    children[3]?.emit('close', 1)
    emit()
    children[4]?.emit('close', 1)
    expect(spawnMock).toHaveBeenCalledTimes(6)
  })

  it('resets the streak on success', () => {
    const children = failingChildren()
    const { emit } = wireAlerts({
      hooks: [
        { on: 'user/message', run: 'node -e ""' },
        { on: 'hook/failed', run: 'node -e alert' },
      ],
      history: { enabled: false },
    })

    emit()
    children[0]?.emit('close', 1)
    emit()
    children[1]?.emit('close', 1)
    emit()
    children[2]?.emit('close', 0) // success → reset
    emit()
    children[3]?.emit('close', 1)
    emit()
    children[4]?.emit('close', 1)
    expect(spawnMock).toHaveBeenCalledTimes(5) // still no alert

    emit()
    children[5]?.emit('close', 1) // 3rd consecutive → alert
    expect(spawnMock).toHaveBeenCalledTimes(7)
    expect(spawnEnv(6).DSH_HOOK_EVENT).toBe('hook/failed')
  })

  it('counts spawn-failed outcomes', () => {
    spawnMock.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { emit } = wireAlerts({
        hooks: [
          { on: 'user/message', run: 'node -e ""' },
          { on: 'hook/failed', run: 'node -e alert' },
        ],
        history: { enabled: false },
      })
      emit()
      emit()
      emit()
      expect(spawnMock).toHaveBeenCalledTimes(4) // 3 failed spawns + 1 alert
      expect(spawnEnv(3).DSH_HOOK_EVENT).toBe('hook/failed')
      expect(spawnEnv(3).DSH_HOOK_FAILURES).toBe('3')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('counts notify send-failed outcomes', async () => {
    const { emit } = wireAlerts({
      hooks: [
        { on: 'user/message', notify: { channel: 'webhook' } }, // no URL → send-failed
        { on: 'hook/failed', run: 'node -e alert' },
      ],
      history: { enabled: false },
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (let i = 0; i < 3; i++) {
        emit()
        await flush()
      }
      expect(spawnMock).toHaveBeenCalledOnce() // only the alert hook spawns
      const env = spawnEnv(0)
      expect(env.DSH_HOOK_EVENT).toBe('hook/failed')
      expect(env.DSH_HOOK_FAILED_HOOK).toContain('notify:webhook')
      expect(env.DSH_HOOK_FAILURES).toBe('3')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('honors failedAlertThreshold from config', () => {
    const children = failingChildren()
    const { emit } = wireAlerts({
      hooks: [
        { on: 'user/message', run: 'node -e ""' },
        { on: 'hook/failed', run: 'node -e alert' },
      ],
      failedAlertThreshold: 2,
      history: { enabled: false },
    })
    emit()
    children[0]?.emit('close', 1)
    emit()
    children[1]?.emit('close', 1)
    expect(spawnMock).toHaveBeenCalledTimes(3)
    expect(spawnEnv(2).DSH_HOOK_FAILURES).toBe('2')
  })

  it('clamps thresholds below 1 to 1', () => {
    const children = failingChildren()
    const { emit } = wireAlerts({
      hooks: [
        { on: 'user/message', run: 'node -e ""' },
        { on: 'hook/failed', run: 'node -e alert' },
      ],
      failedAlertThreshold: 0,
      history: { enabled: false },
    })
    emit()
    children[0]?.emit('close', 1)
    expect(spawnMock).toHaveBeenCalledTimes(2) // first failure already alerts
    expect(spawnEnv(1).DSH_HOOK_FAILURES).toBe('1')
  })
})

describe('per-hook execution options (#81)', () => {
  const sessionObj = { id: 's1', header: { cwd: 'C:/tmp' }, events: [] }

  function wire(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx()
    apply(ctx, config)
    const sessionEvent = listeners.get('session/event')
    return { emit: (event: unknown) => sessionEvent?.[0]?.(sessionObj, event) }
  }

  it('silently skips hooks with enabled: false', () => {
    const { emit } = wire({
      hooks: [
        { on: 'step/end', run: 'echo DISABLED', enabled: false },
        { on: 'step/end', run: 'echo ENABLED' },
      ],
      history: { enabled: false },
    })
    emit({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('echo ENABLED')
  })

  it('debounces high-frequency triggers into one trailing execution', () => {
    vi.useFakeTimers()
    try {
      const { emit } = wire({
        hooks: [{ on: 'step/end', run: 'echo step', debounceMs: 100 }],
        history: { enabled: false },
      })
      emit({ type: 'step/end', data: { turn: 1, step: 1 } })
      emit({ type: 'step/end', data: { turn: 1, step: 2 } })
      emit({ type: 'step/end', data: { turn: 1, step: 3 } })
      expect(spawnMock).not.toHaveBeenCalled()
      vi.advanceTimersByTime(100)
      expect(spawnMock).toHaveBeenCalledTimes(1)
      const [, options] = spawnMock.mock.calls[0] as [string, { env: Record<string, string | undefined> }]
      expect(options.env?.DSH_HOOK_STEP).toBe('3') // trailing context wins
      // A new trigger after the window executes again.
      emit({ type: 'step/end', data: { turn: 1, step: 4 } })
      vi.advanceTimersByTime(100)
      expect(spawnMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('debounces per hook and session, so two sessions are not merged', () => {
    vi.useFakeTimers()
    try {
      fakeChildRef = fakeChild()
      spawnMock.mockReturnValue(fakeChildRef as never)
      const { ctx, listeners } = fakeCtx({})
      apply(ctx, { hooks: [{ on: 'step/end', run: 'echo step', debounceMs: 100 }], history: { enabled: false } })
      const sessionEvent = listeners.get('session/event')
      const other = { id: 'session-other', header: { cwd: 'C:/tmp' }, events: [] }
      sessionEvent?.[0]?.(sessionObj, { type: 'step/end', data: { turn: 1, step: 1 } })
      sessionEvent?.[0]?.(other, { type: 'step/end', data: { turn: 1, step: 1 } })
      vi.advanceTimersByTime(100)
      // One execution per session: neither trigger is swallowed by the other.
      expect(spawnMock).toHaveBeenCalledTimes(2)
      const ids = spawnMock.mock.calls.map(
        ([, options]) => (options as { env: Record<string, string> }).env.DSH_HOOK_SESSION_ID,
      )
      expect(new Set(ids)).toEqual(new Set([String(sessionObj.id), 'session-other']))
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a disposed session\'s pairing state (turn duration and tool back-fill)', () => {
    fakeChildRef = fakeChild()
    spawnMock.mockReturnValue(fakeChildRef as never)
    const { ctx, listeners } = fakeCtx({})
    apply(ctx, {
      hooks: [
        { on: 'tool/result', run: 'echo result' },
        { on: 'turn/end', run: 'echo end' },
      ],
      history: { enabled: false },
    })
    const sessionEvent = listeners.get('session/event')
    const disposed = listeners.get('session/disposed')
    const session = { id: 'session-gone', header: { cwd: 'C:/tmp' }, events: [] }

    sessionEvent?.[0]?.(session, { type: 'turn/start', data: { turn: 1 } })
    sessionEvent?.[0]?.(session, {
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' },
    })
    disposed?.[0]?.(session)

    sessionEvent?.[0]?.(session, {
      type: 'tool/result',
      data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'out' }], source: { kind: 'tool', callId: 'c1' } } },
    })
    sessionEvent?.[0]?.(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

    // Without the dispose-time cleanup these would still carry the remembered
    // tool name / start timestamp — the maps they live in never shrink.
    const envOf = (call: number) =>
      (spawnMock.mock.calls[call]?.[1] as { env?: Record<string, string | undefined> } | undefined)?.env ?? {}
    expect(envOf(0).DSH_HOOK_TOOL).toBeUndefined()
    expect(envOf(1).DSH_HOOK_DURATION_MS).toBeUndefined()
  })

  it('does not debounce when debounceMs is absent', () => {
    const { emit } = wire({
      hooks: [{ on: 'step/end', run: 'echo step' }],
      history: { enabled: false },
    })
    emit({ type: 'step/end', data: { turn: 1, step: 1 } })
    emit({ type: 'step/end', data: { turn: 1, step: 2 } })
    expect(spawnMock).toHaveBeenCalledTimes(2)
  })
})

describe('turn/start content (#83)', () => {
  const sessionObj = { id: 's1', header: { cwd: 'C:/tmp' }, events: [] }

  function wire(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx()
    apply(ctx, config)
    const sessionEvent = listeners.get('session/event')
    return { emit: (event: unknown) => sessionEvent?.[0]?.(sessionObj, event) }
  }

  const spawnEnv = (index: number) => {
    const [, options] = spawnMock.mock.calls[index] as [string, { env: Record<string, string | undefined> }]
    return options.env ?? {}
  }

  const turnStart = { type: 'turn/start', data: { turn: 1 } }
  const turnEnd = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
  const userMessage = (text: string, kind = 'user') => ({
    type: 'user/message',
    data: { content: [{ type: 'text', text }], source: { kind } },
  })

  it('defers turn/start until the initiating user message and attaches its text', () => {
    const { emit } = wire({ hooks: [{ on: 'turn/start', run: 'echo start' }], history: { enabled: false } })
    emit(turnStart)
    expect(spawnMock).not.toHaveBeenCalled()
    emit(userMessage('请修复构建'))
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnEnv(0).DSH_HOOK_CONTENT).toBe('请修复构建')
    expect(spawnEnv(0).DSH_HOOK_TURN).toBe('1')
  })

  it('dispatches turn/start without content when the turn has no direct user message', () => {
    const { emit } = wire({ hooks: [{ on: 'turn/start', run: 'echo start' }], history: { enabled: false } })
    emit(turnStart)
    emit(turnEnd)
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnEnv(0).DSH_HOOK_CONTENT).toBeUndefined()
  })

  it('does not complete the deferred turn/start with synthetic messages', () => {
    const { emit } = wire({ hooks: [{ on: 'turn/start', run: 'echo start' }], history: { enabled: false } })
    emit(turnStart)
    emit(userMessage('注入的上下文', 'agent'))
    expect(spawnMock).not.toHaveBeenCalled()
    emit(turnEnd)
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnEnv(0).DSH_HOOK_CONTENT).toBeUndefined()
  })

  it('flushes an unclaimed turn/start when the next turn begins', () => {
    const { emit } = wire({ hooks: [{ on: 'turn/start', run: 'echo start' }], history: { enabled: false } })
    emit(turnStart)
    emit({ type: 'turn/start', data: { turn: 2 } })
    expect(spawnMock).toHaveBeenCalledTimes(1) // turn 1 flushed without content
    expect(spawnEnv(0).DSH_HOOK_CONTENT).toBeUndefined()
    emit(userMessage('第二回合'))
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(spawnEnv(1).DSH_HOOK_CONTENT).toBe('第二回合')
  })

  it('keeps immediate dispatch when no turn/start hooks exist', () => {
    const { emit } = wire({ hooks: [{ on: 'user/message', run: 'echo msg' }], history: { enabled: false } })
    emit(turnStart)
    expect(spawnMock).not.toHaveBeenCalled()
    emit(userMessage('hi'))
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('echo msg')
  })

  it('caps the attached content at 2000 characters', () => {
    const { emit } = wire({ hooks: [{ on: 'turn/start', run: 'echo start' }], history: { enabled: false } })
    emit(turnStart)
    emit(userMessage('x'.repeat(3000)))
    expect(spawnEnv(0).DSH_HOOK_CONTENT).toHaveLength(2000)
  })

  it('dispatches turn/start hooks before user/message hooks of the same message', () => {
    const { emit } = wire({
      hooks: [
        { on: 'turn/start', run: 'echo start' },
        { on: 'user/message', run: 'echo msg' },
      ],
      history: { enabled: false },
    })
    emit(turnStart)
    emit(userMessage('hi'))
    expect(spawnMock.mock.calls.map(([cmd]) => cmd)).toEqual(['echo start', 'echo msg'])
  })

  it('matches turn/start hooks against the attached content', () => {
    const { emit } = wire({
      hooks: [
        { on: 'turn/start', match: { content: /修复/ }, run: 'echo hit' },
        { on: 'turn/start', match: { content: /构建/ }, run: 'echo miss' },
      ],
      history: { enabled: false },
    })
    emit(turnStart)
    emit(userMessage('请修复一下'))
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('echo hit')
  })

  it('does not defer when every turn/start hook is disabled', () => {
    const { emit } = wire({
      hooks: [{ on: 'turn/start', run: 'echo start', enabled: false }],
      history: { enabled: false },
    })
    emit(turnStart)
    emit(userMessage('hi'))
    expect(spawnMock).not.toHaveBeenCalled()
  })
})

describe('usage/daily wiring', () => {
  /** A session whose log reports `usage` for the given turn. */
  const usageSession = (id: string, turn: number, usage: Record<string, number>) => ({
    id,
    header: { cwd: 'C:/tmp' },
    events: [
      {
        type: 'assistant/message',
        seq: 1,
        time: 1,
        data: {
          turn,
          step: 1,
          message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'x' }], source: { kind: 'model' } },
          usage,
        },
      },
    ],
  })
  const turnEnd = (turn: number) => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  const message = { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }

  const spawnEnv = (call: number) => {
    const [, options] = spawnMock.mock.calls[call] as [string, { env: Record<string, string | undefined> }]
    return options.env ?? {}
  }

  function wire(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx({})
    apply(ctx, config)
    return {
      emit: (session: unknown, event: unknown) => listeners.get('session/event')?.[0]?.(session, event),
    }
  }

  // Local time, so the local-day key derivation is exercised for real.
  const sep1 = new Date(2026, 8, 1, 23, 50)
  const sep2 = new Date(2026, 8, 2, 0, 10)

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('accumulates per day and reports the finished day on the first event after midnight', () => {
    vi.setSystemTime(sep1)
    const main = usageSession('session-main', 1, { inputTokens: 100, outputTokens: 50 })
    spawnMock.mockImplementation(() => fakeChild() as never)
    const { emit } = wire({
      hooks: [{ on: 'usage/daily', run: 'node report.mjs' }],
      history: { enabled: false },
    })

    emit(main, turnEnd(1))
    expect(spawnMock).not.toHaveBeenCalled()

    vi.setSystemTime(sep2)
    emit(main, message)

    expect(spawnMock).toHaveBeenCalledTimes(1)
    const env = spawnEnv(0)
    expect(env.DSH_HOOK_EVENT).toBe('usage/daily')
    expect(env.DSH_HOOK_USAGE_DAY).toBe('2026-09-01')
    expect(env.DSH_HOOK_USAGE_TURNS).toBe('1')
    expect(env.DSH_HOOK_USAGE_SESSIONS).toBe('1')
    expect(env.DSH_HOOK_USAGE_INPUT_TOKENS).toBe('100')
    expect(env.DSH_HOOK_USAGE_OUTPUT_TOKENS).toBe('50')
  })

  it('reports once, then starts the new day with only the new day usage', () => {
    vi.setSystemTime(sep1)
    spawnMock.mockImplementation(() => fakeChild() as never)
    const main = usageSession('session-main', 1, { inputTokens: 10, outputTokens: 5 })
    const child = usageSession('session-sub', 1, { inputTokens: 7, outputTokens: 3 })
    const { emit } = wire({
      hooks: [{ on: 'usage/daily', run: 'node report.mjs' }],
      history: { enabled: false },
    })

    emit(main, turnEnd(1))
    emit(child, turnEnd(1)) // subagent turns are billed to the same account

    vi.setSystemTime(sep2)
    emit(main, message)
    expect(spawnEnv(0)).toMatchObject({
      DSH_HOOK_USAGE_TURNS: '2',
      DSH_HOOK_USAGE_SESSIONS: '2',
      DSH_HOOK_USAGE_INPUT_TOKENS: '17',
      DSH_HOOK_USAGE_OUTPUT_TOKENS: '8',
    })

    // A second event on the same new day must not re-report the old day.
    emit(main, message)
    expect(spawnMock).toHaveBeenCalledTimes(1)

    // The new day's turn is reported with the next rollover, on its own.
    emit(main, turnEnd(1))
    vi.setSystemTime(new Date(2026, 8, 3, 9, 0))
    emit(main, message)
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(spawnEnv(1)).toMatchObject({ DSH_HOOK_USAGE_DAY: '2026-09-02', DSH_HOOK_USAGE_INPUT_TOKENS: '10' })
  })

  it('never reports a day that saw no reported usage', () => {
    vi.setSystemTime(sep1)
    spawnMock.mockImplementation(() => fakeChild() as never)
    const main = usageSession('session-main', 1, { inputTokens: 10, outputTokens: 5 })
    const { emit } = wire({
      hooks: [{ on: 'usage/daily', run: 'node report.mjs' }],
      history: { enabled: false },
    })

    emit(main, message) // Sep 1: events, but no turn usage
    vi.setSystemTime(sep2)
    emit(main, message)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('does no daily bookkeeping without a usage/daily hook', () => {
    vi.setSystemTime(sep1)
    spawnMock.mockImplementation(() => fakeChild() as never)
    const main = usageSession('session-main', 1, { inputTokens: 10, outputTokens: 5 })
    const { emit } = wire({
      hooks: [{ on: 'user/message', run: 'echo msg' }],
      history: { enabled: false },
    })

    emit(main, turnEnd(1))
    vi.setSystemTime(sep2)
    emit(main, message)

    expect(spawnMock.mock.calls.map(([, options]) => (options as { env?: Record<string, string> }).env?.DSH_HOOK_EVENT)).toEqual([
      'user/message',
    ])
  })

  it('treats a disabled usage/daily hook as absent', () => {
    vi.setSystemTime(sep1)
    spawnMock.mockImplementation(() => fakeChild() as never)
    const main = usageSession('session-main', 1, { inputTokens: 10, outputTokens: 5 })
    const { emit } = wire({
      hooks: [{ on: 'usage/daily', run: 'node report.mjs', enabled: false }],
      history: { enabled: false },
    })

    emit(main, turnEnd(1))
    vi.setSystemTime(sep2)
    emit(main, message)
    expect(spawnMock).not.toHaveBeenCalled()
  })
})

describe('notify retry wiring (#95)', () => {
  const session = { id: 'session-main', header: { cwd: 'C:/tmp' }, events: [] }
  const message = { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }

  function wireNotify(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx({})
    apply(ctx, config)
    return () => listeners.get('session/event')?.[0]?.(session, message)
  }

  /** Poll until `done()` holds (notify dispatch is a floating promise chain). */
  async function waitFor(done: () => boolean, timeoutMs = 500): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (done()) return true
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return done()
  }

  it('passes the hook retries and delay to the webhook channel', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('ECONNRESET')).mockResolvedValueOnce({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const emit = wireNotify({
        hooks: [{ on: 'user/message', notify: { channel: 'webhook', url: 'https://x' }, retries: 1, retryDelayMs: 0 }],
        history: { enabled: false },
      })
      emit()
      expect(await waitFor(() => fetchMock.mock.calls.length >= 2)).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the single attempt default for hooks without retries', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('down'))
    vi.stubGlobal('fetch', fetchMock)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const emit = wireNotify({
        hooks: [{ on: 'user/message', notify: { channel: 'webhook', url: 'https://x' } }],
        history: { enabled: false },
      })
      emit()
      expect(await waitFor(() => fetchMock.mock.calls.length >= 1)).toBe(true)
      // No retry budget means no pending timer at all: this sleep is decisive.
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

describe('project-scoped hooks (#162)', () => {
  const userMessageEvent = { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }
  let tmpRoot: string

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-hooks-project-dispatch-'))
    fakeChildRef = fakeChild()
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  function writeProjectHooks(dir: string, content: string): void {
    mkdirSync(join(dir, '.dsh'), { recursive: true })
    writeFileSync(join(dir, '.dsh', 'hooks.yml'), content, 'utf8')
  }

  function wire(config: Parameters<typeof apply>[1]) {
    const { ctx, listeners } = fakeCtx({})
    apply(ctx, config)
    return {
      ctx,
      emit: (cwd: string, event: unknown = userMessageEvent) =>
        listeners.get('session/event')?.[0]?.({ id: 'session-main', header: { cwd }, events: [] }, event),
    }
  }

  it('applies a profile hook projects scope to the session cwd (plain dir covers descendants)', () => {
    spawnMock.mockReturnValue(fakeChildRef as never)
    const other = `${tmpRoot}-other`
    const { emit } = wire({
      hooks: [{ on: 'user/message', projects: [tmpRoot], run: 'node scoped-hook' }],
      history: { enabled: false },
    })

    emit(tmpRoot)
    expect(spawnMock).toHaveBeenCalledTimes(1)

    emit(other)
    expect(spawnMock).toHaveBeenCalledTimes(1)

    emit(join(tmpRoot, 'packages', 'app'))
    expect(spawnMock).toHaveBeenCalledTimes(2)
  })

  it('rejects malformed projects globs when the plugin applies', () => {
    expect(() =>
      apply(fakeCtx().ctx, {
        hooks: [{ on: 'user/message', projects: ['relative/*'], run: 'node x' }],
        history: { enabled: false },
      }),
    ).toThrow(/绝对路径/)
    expect(() =>
      apply(fakeCtx().ctx, {
        hooks: [],
        projectHooks: ['relative/*'],
        history: { enabled: false },
      }),
    ).toThrow(/绝对路径/)
  })

  it('merges trusted project hooks after profile hooks and ignores untrusted projects', () => {
    spawnMock.mockReturnValue(fakeChildRef as never)
    const trusted = join(tmpRoot, 'trusted')
    const untrusted = join(tmpRoot, 'untrusted')
    mkdirSync(trusted)
    mkdirSync(untrusted)
    writeProjectHooks(trusted, '- on: user/message\n  run: node project-hook\n')
    writeProjectHooks(untrusted, '- on: user/message\n  run: node untrusted-hook\n')
    const { emit } = wire({
      hooks: [{ on: 'user/message', run: 'node profile-hook' }],
      projectHooks: [trusted],
      history: { enabled: false },
    })

    emit(trusted)
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(String(spawnMock.mock.calls[0][0])).toContain('profile-hook')
    expect(String(spawnMock.mock.calls[1][0])).toContain('project-hook')

    emit(untrusted)
    expect(spawnMock).toHaveBeenCalledTimes(3)
    expect(String(spawnMock.mock.calls[2][0])).toContain('profile-hook')
    expect(spawnMock.mock.calls.every((call) => !String(call[0]).includes('untrusted-hook'))).toBe(true)
  })

  it('keeps profile hooks running when a trusted project file is invalid, warning once', () => {
    spawnMock.mockReturnValue(fakeChildRef as never)
    const broken = join(tmpRoot, 'broken')
    mkdirSync(broken)
    writeProjectHooks(broken, '- on: not/an/event\n  run: node bad-hook\n')
    const { ctx, emit } = wire({
      hooks: [{ on: 'user/message', run: 'node profile-hook' }],
      projectHooks: [broken],
      history: { enabled: false },
    })
    const warn = vi.fn()
    ;(ctx as unknown as { logger?: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> } }).logger = {
      warn,
      info: vi.fn(),
    }

    emit(broken)
    emit(broken)
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(spawnMock.mock.calls.every((call) => String(call[0]).includes('profile-hook'))).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('忽略无效的项目 hooks 文件')
  })
})

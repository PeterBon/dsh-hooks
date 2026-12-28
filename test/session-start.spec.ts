import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

// Mock spawn so SessionStart hooks never launch real shells in tests.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
import { spawn } from 'node:child_process'
import { apply } from '../src/index.js'

const spawnMock = vi.mocked(spawn)
const tempDirs: string[] = []

afterEach(() => {
  vi.clearAllMocks()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fakeStream() {
  const listeners: Record<string, Array<(v?: unknown) => void>> = {}
  return {
    on: vi.fn((event: string, cb: (v?: unknown) => void) => {
      ;(listeners[event] ??= []).push(cb)
    }),
    emit(event: string, value?: unknown) {
      for (const cb of listeners[event] ?? []) cb(value)
    },
  }
}

function fakeChild() {
  const listeners: Record<string, Array<(v?: unknown) => void>> = {}
  const child = {
    pid: 12345,
    stdin: Object.assign(fakeStream(), { write: vi.fn(), end: vi.fn() }),
    stdout: fakeStream(),
    stderr: fakeStream(),
    unref: vi.fn(),
    kill: vi.fn(() => true),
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

function finishChild(child: ReturnType<typeof fakeChild>, code: number | null, stdout = '', stderr = ''): void {
  if (stdout !== '') child.stdout.emit('data', Buffer.from(stdout))
  if (stderr !== '') child.stderr.emit('data', Buffer.from(stderr))
  child.emit('close', code)
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

interface Logger {
  warn: ReturnType<typeof vi.fn>
  info: ReturnType<typeof vi.fn>
}

function fakeCtx() {
  const listeners = new Map<string, Array<(a?: unknown) => unknown>>()
  const disposers: Array<() => void> = []
  const logger: Logger = { warn: vi.fn(), info: vi.fn() }
  const ctx = {
    get: () => undefined,
    on: (name: string, cb: (a?: unknown) => unknown) => {
      const list = listeners.get(name) ?? []
      list.push(cb)
      listeners.set(name, list)
    },
    effect: (fn: () => unknown) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose as () => void)
      return () => {}
    },
    logger,
  }
  const created = (payload: unknown): unknown => listeners.get('agent/created')?.[0]?.(payload)
  return { ctx: ctx as unknown as Context, created, disposers, logger }
}

function fakeAgent(overrides: {
  cwd?: string
  origin?: string
  parentSession?: string
  delegationDepth?: number
  createdAt?: number
  agentPreset?: string
  title?: string
  withInject?: boolean
} = {}) {
  const received: unknown[] = []
  let self: unknown
  const inject = overrides.withInject === false
    ? undefined
    : vi.fn(function (this: unknown, message: unknown) {
        self = this
        received.push(message)
      })
  const events = overrides.title === undefined
    ? []
    : [{ type: 'session/title', seq: 1, time: 1, data: { title: overrides.title } }]
  const agent = {
    id: 'agent-1',
    session: {
      id: 'session-1',
      header: {
        cwd: overrides.cwd ?? '/work/repo',
        origin: overrides.origin,
        parentSession: overrides.parentSession,
        delegationDepth: overrides.delegationDepth,
        createdAt: overrides.createdAt,
        agentPreset: overrides.agentPreset,
      },
      events,
    },
    inject,
  }
  return { agent, received, self: () => self, inject }
}

function spawnQueue() {
  const children: ReturnType<typeof fakeChild>[] = []
  spawnMock.mockImplementation(() => {
    const child = fakeChild()
    children.push(child)
    return child as never
  })
  return children
}

function callOptions(index: number): Record<string, unknown> {
  return spawnMock.mock.calls[index]?.[1] as Record<string, unknown>
}

function callEnv(index: number): Record<string, string> {
  return callOptions(index).env as Record<string, string>
}

describe('SessionStart inject dispatch', () => {
  it('awaits inject hooks in order, merges stdout into one frozen message, and carries context env', async () => {
    const children = spawnQueue()
    const { ctx, created, logger } = fakeCtx()
    apply(ctx, {
      hooks: [
        { on: 'SessionStart', inject: true, run: 'node first.mjs' },
        { on: 'SessionStart', inject: true, run: 'node second.mjs' },
      ],
      history: { enabled: false },
    })
    const { agent, received, self, inject } = fakeAgent({
      cwd: 'D:\\work\\proj',
      origin: 'subagent',
      parentSession: 'parent-1',
      delegationDepth: 2,
      createdAt: 777,
      agentPreset: 'research',
      title: 'Session One',
    })

    const returned = created({ agent, source: 'resume' })
    expect(returned).toBeInstanceOf(Promise)
    // Sequential: the second hook does not start until the first finishes.
    expect(children).toHaveLength(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('node first.mjs')

    const env = callEnv(0)
    expect(env.DSH_HOOK_EVENT).toBe('SessionStart')
    expect(env.DSH_HOOK_SOURCE).toBe('resume')
    expect(env.DSH_HOOK_SESSION_ID).toBe('session-1')
    expect(env.DSH_HOOK_SESSION_NAME).toBe('Session One')
    expect(env.DSH_HOOK_CWD).toBe('D:\\work\\proj')
    expect(env.DSH_HOOK_SUBAGENT).toBe('1')
    expect(env.DSH_HOOK_PARENT_SESSION_ID).toBe('parent-1')
    expect(env.DSH_HOOK_DELEGATION_DEPTH).toBe('2')
    expect(env.DSH_HOOK_SESSION_CREATED_AT).toBe('777')
    expect(env.DSH_HOOK_AGENT_PRESET).toBe('research')

    finishChild(children[0]!, 0, 'first output\n')
    await flush()
    expect(children).toHaveLength(2)
    expect(spawnMock.mock.calls[1]?.[0]).toBe('node second.mjs')
    finishChild(children[1]!, 0, '  second output  \n\n')

    await expect(returned).resolves.toBeUndefined()
    expect(inject).toHaveBeenCalledTimes(1)
    expect(self()).toBe(agent)
    expect(received).toHaveLength(1)
    const message = received[0] as {
      id: string
      role: string
      content: Array<{ type: string; text: string }>
      source: { kind: string; form: string; summary: string }
    }
    expect(message).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'text',
          text: '[dsh-hooks SessionStart hook #1]\nfirst output\n\n[dsh-hooks SessionStart hook #2]\nsecond output',
        },
      ],
      source: { kind: 'dsh-hooks', form: 'notice', summary: 'SessionStart hook output (2 hooks)' },
    })
    expect(message.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(Object.isFrozen(message)).toBe(true)
    expect(logger.info).toHaveBeenCalled()
  })

  it('keeps plain SessionStart and agent/created hooks fire-and-forget and independent', () => {
    const children = spawnQueue()
    const { ctx, created } = fakeCtx()
    apply(ctx, {
      hooks: [
        { on: 'agent/created', run: 'node old-created.mjs' },
        { on: 'SessionStart', run: 'node plain-startup.mjs' },
      ],
      history: { enabled: false },
    })
    const { agent, inject } = fakeAgent()

    const returned = created({ agent })
    expect(returned).toBeUndefined()
    expect(children).toHaveLength(2)
    expect(callEnv(0).DSH_HOOK_EVENT).toBe('agent/created')
    expect(spawnMock.mock.calls[0]?.[0]).toBe('node old-created.mjs')
    expect(callEnv(1).DSH_HOOK_EVENT).toBe('SessionStart')
    expect(callEnv(1).DSH_HOOK_SOURCE).toBe('startup')
    expect(spawnMock.mock.calls[1]?.[0]).toBe('node plain-startup.mjs')
    expect(inject).not.toHaveBeenCalled()
  })

  it('fails open on non-zero exits and whitespace-only stdout', async () => {
    const children = spawnQueue()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { ctx, created } = fakeCtx()
      apply(ctx, {
        hooks: [
          { on: 'SessionStart', inject: true, run: 'node failing.mjs' },
          { on: 'SessionStart', inject: true, run: 'node empty.mjs' },
        ],
        history: { enabled: false },
      })
      const { agent, received, inject } = fakeAgent()

      const promise = created({ agent, source: 'startup' })
      finishChild(children[0]!, 1, 'should not be injected', 'boom')
      await flush()
      expect(children).toHaveLength(2)
      finishChild(children[1]!, 0, '   \n\t')
      await expect(promise).resolves.toBeUndefined()
      expect(inject).not.toHaveBeenCalled()
      expect(received).toEqual([])
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('skips injection without agent.inject() or when inject throws, never rejecting', async () => {
    const { ctx, created, logger } = fakeCtx()
    apply(ctx, {
      hooks: [{ on: 'SessionStart', inject: true, run: 'node ctx.mjs' }],
      history: { enabled: false },
    })

    // Host without the 0.2.2+ inject API: no hook is spawned and creation proceeds.
    const legacy = fakeAgent({ withInject: false })
    await expect(created({ agent: legacy.agent, source: 'startup' })).resolves.toBeUndefined()
    expect(spawnMock).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('agent.inject() 不可用'))

    const children = spawnQueue()
    const broken = fakeAgent()
    const failInject = vi.fn(() => {
      throw new Error('inbox closed')
    })
    ;(broken.agent as { inject: unknown }).inject = failInject
    const promise = created({ agent: broken.agent, source: 'startup' })
    finishChild(children[0]!, 0, 'some context')
    await expect(promise).resolves.toBeUndefined()
    expect(failInject).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('agent.inject() 调用失败'),
      'Error: inbox closed',
    )
  })

  it('applies match filters to SessionStart context (subagent, source)', async () => {
    const children = spawnQueue()
    const { ctx, created } = fakeCtx()
    apply(ctx, {
      hooks: [
        { on: 'SessionStart', match: { subagent: /^false$/ }, inject: true, run: 'node main-only.mjs' },
        { on: 'SessionStart', match: { source: /^resume$/ }, inject: true, run: 'node resume-only.mjs' },
      ],
      history: { enabled: false },
    })

    // A subagent SessionStart matches neither inject hook: no await, no spawn.
    const subagent = fakeAgent({ origin: 'subagent' })
    expect(created({ agent: subagent.agent, source: 'startup' })).toBeUndefined()
    expect(spawnMock).not.toHaveBeenCalled()

    // A fresh main session at startup matches only the subagent=false hook.
    const main = fakeAgent({ origin: 'main' })
    const startup = created({ agent: main.agent, source: 'startup' })
    expect(children).toHaveLength(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('node main-only.mjs')
    expect(callEnv(0).DSH_HOOK_SUBAGENT).toBe('0')
    finishChild(children[0]!, 0, 'main context')
    await expect(startup).resolves.toBeUndefined()
    expect((main.received[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      '[dsh-hooks SessionStart hook #1]\nmain context',
    )

    // Resuming a main session matches both hooks in declaration order.
    const resumed = fakeAgent({ origin: 'main' })
    const resume = created({ agent: resumed.agent, source: 'resume' })
    expect(children).toHaveLength(2)
    expect(spawnMock.mock.calls[1]?.[0]).toBe('node main-only.mjs')
    expect(callEnv(1).DSH_HOOK_SOURCE).toBe('resume')
    finishChild(children[1]!, 0, 'main resume')
    await flush()
    expect(children).toHaveLength(3)
    expect(spawnMock.mock.calls[2]?.[0]).toBe('node resume-only.mjs')
    finishChild(children[2]!, 0, 'resume note')
    await expect(resume).resolves.toBeUndefined()
    expect((resumed.received[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      '[dsh-hooks SessionStart hook #1]\nmain resume\n\n[dsh-hooks SessionStart hook #2]\nresume note',
    )
  })

  it('allows a trusted project file to inject, merging it after profile hooks; untrusted projects are ignored', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-hooks-session-start-'))
    tempDirs.push(tmpRoot)
    const trusted = join(tmpRoot, 'trusted')
    const untrusted = join(tmpRoot, 'untrusted')
    mkdirSync(trusted)
    mkdirSync(untrusted)
    for (const [dir, command] of [
      [trusted, 'node project-ctx.mjs'],
      [untrusted, 'node untrusted-ctx.mjs'],
    ] as const) {
      mkdirSync(join(dir, '.dsh'), { recursive: true })
      writeFileSync(join(dir, '.dsh', 'hooks.yml'), `- on: SessionStart\n  inject: true\n  run: ${command}\n`, 'utf8')
    }
    const children = spawnQueue()
    const { ctx, created } = fakeCtx()
    apply(ctx, {
      hooks: [{ on: 'SessionStart', inject: true, run: 'node profile-ctx.mjs' }],
      projectHooks: [trusted],
      history: { enabled: false },
    })

    const trustedAgent = fakeAgent({ cwd: trusted })
    const trustedRun = created({ agent: trustedAgent.agent, source: 'startup' })
    expect(children).toHaveLength(1)
    expect(spawnMock.mock.calls[0]?.[0]).toBe('node profile-ctx.mjs')
    finishChild(children[0]!, 0, 'profile output')
    await flush()
    expect(children).toHaveLength(2)
    expect(spawnMock.mock.calls[1]?.[0]).toBe('node project-ctx.mjs')
    finishChild(children[1]!, 0, 'project output')
    await expect(trustedRun).resolves.toBeUndefined()
    expect((trustedAgent.received[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      '[dsh-hooks SessionStart hook #1]\nprofile output\n\n[dsh-hooks SessionStart hook #2]\nproject output',
    )

    const untrustedAgent = fakeAgent({ cwd: untrusted })
    const untrustedRun = created({ agent: untrustedAgent.agent, source: 'startup' })
    expect(children).toHaveLength(3)
    expect(spawnMock.mock.calls[2]?.[0]).toBe('node profile-ctx.mjs')
    finishChild(children[2]!, 0, 'profile only')
    await expect(untrustedRun).resolves.toBeUndefined()
    expect((untrustedAgent.received[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      '[dsh-hooks SessionStart hook #1]\nprofile only',
    )
    expect(spawnMock.mock.calls.every((call) => !String(call[0]).includes('untrusted-ctx'))).toBe(true)
  })

  it('does not inject when the payload signal aborts before or during the hook', async () => {
    const children = spawnQueue()
    const { ctx, created } = fakeCtx()
    apply(ctx, {
      hooks: [{ on: 'SessionStart', inject: true, run: 'node slow.mjs' }],
      history: { enabled: false },
    })

    // Already aborted: no spawn and no injection.
    const preAborted = new AbortController()
    preAborted.abort()
    const preAgent = fakeAgent()
    await expect(created({ agent: preAgent.agent, source: 'startup', signal: preAborted.signal })).resolves.toBeUndefined()
    expect(spawnMock).not.toHaveBeenCalled()
    expect(preAgent.inject).not.toHaveBeenCalled()

    // Aborted mid-run: the awaited listener resolves skipped without injecting.
    const controller = new AbortController()
    const running = fakeAgent()
    const promise = created({ agent: running.agent, source: 'startup', signal: controller.signal })
    expect(children).toHaveLength(1)
    expect(callOptions(0).signal).toBeInstanceOf(AbortSignal)
    controller.abort()
    await expect(promise).resolves.toBeUndefined()
    expect(running.inject).not.toHaveBeenCalled()
    children[0]?.emit('close', null)
  })

  it('plugin teardown aborts awaited injections fail-open', async () => {
    const children = spawnQueue()
    const { ctx, created, disposers } = fakeCtx()
    apply(ctx, {
      hooks: [{ on: 'SessionStart', inject: true, run: 'node slow.mjs' }],
      history: { enabled: false },
    })
    const { agent, inject } = fakeAgent()
    const promise = created({ agent, source: 'startup' })
    expect(children).toHaveLength(1)

    for (const dispose of disposers) dispose()
    await expect(promise).resolves.toBeUndefined()
    expect(inject).not.toHaveBeenCalled()
    // Let the killed child close so its timeout timer is cleared.
    children[0]?.emit('close', null)
  })
})

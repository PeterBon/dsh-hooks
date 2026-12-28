import type { IncomingMessage, ServerResponse } from 'node:http'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHistorySink } from '../src/history.js'
import { createHookHandler, isLoopbackRequest } from '../src/server.js'
import type { HookSpec } from '../src/config.js'
import type { FeishuSetupManager } from '../src/feishu-session.js'
import { FEISHU_SETUP_BUSY } from '../src/feishu-session.js'

function fakeReq(overrides: Record<string, unknown> = {}): IncomingMessage {
  const req = {
    method: 'GET',
    url: '/dsh-hooks/status',
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    [Symbol.asyncIterator]: async function* () {},
  }
  return Object.assign(req, overrides) as unknown as IncomingMessage
}

function bodyReq(url: string, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }): IncomingMessage {
  const text = JSON.stringify(body)
  return fakeReq({
    method: 'POST',
    url,
    headers,
    [Symbol.asyncIterator]: async function* () {
      yield Buffer.from(text)
    },
  })
}

interface FakeRes {
  statusCode: number
  body: string
  writeHead: (status: number, headers?: Record<string, string | number>) => void
  end: (data?: string) => void
}

function fakeRes() {
  const res: FakeRes = {
    statusCode: 0,
    body: '',
    writeHead(status: number) {
      res.statusCode = status
    },
    end(data?: string) {
      res.body = typeof data === 'string' ? data : ''
    },
  }
  return res as unknown as ServerResponse
}

function readJson(res: ServerResponse): { statusCode: number; body: unknown } {
  const raw = res as unknown as FakeRes
  return { statusCode: raw.statusCode, body: JSON.parse(raw.body) }
}

const hooks = [
  { on: 'turn/end', when: 'completed', run: 'echo hi' },
  { on: 'tool/call', run: 'echo x' },
] as HookSpec[]

describe('isLoopbackRequest environment config', () => {
  it.each([
    [undefined, '127.0.0.1', true],
    ['', '::1', true],
    ['  ', '::ffff:127.0.0.1', true],
    ['local', '127.0.0.1', false],
    [undefined, '192.168.1.5', false],
    ['', '192.168.1.5', false],
    ['local', '192.168.1.5', false],
    ['*', '192.168.1.5', true],
    ['192.168.1.5, 10.0.0.2', '10.0.0.2', true],
    ['192.168.1.5', '::ffff:192.168.1.5', true],
    ['::ffff:192.168.1.5', '192.168.1.5', true],
    ['2001:DB8::1', '2001:db8::1', true],
    ['192.168.1.5', '192.168.1.6', false],
    ['192.168.1.5', '127.0.0.1', false],
    ['typo', '192.168.1.5', false],
    [',', undefined, false],
  ] as const)('config %s, peer %s => %s', (config, address, expected) => {
    vi.stubEnv('DSH_HOOKS_ALLOWED_IPS', config)
    try {
      const req = fakeReq({ socket: { remoteAddress: address }, headers: { 'x-forwarded-for': '127.0.0.1' } })
      expect(isLoopbackRequest(req)).toBe(expected)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('createHookHandler', () => {
  it('serves /dsh-hooks/status', async () => {
    const history = createHistorySink({ enabled: false })
    history.record({ kind: 'run', event: 'turn/end', command: 'x', outcome: 'exit-0' })
    const handler = createHookHandler({ hooks, history, version: '9.9.9' })
    const res = fakeRes()
    await handler(fakeReq(), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      value: { name: 'dsh-hooks', version: '9.9.9', hookCount: 2, historyCount: 1 },
    })
  })

  it('exposes the running profile on /dsh-hooks/status', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), profile: 'desktop' })
    const res = fakeRes()
    await handler(fakeReq(), res)
    expect(readJson(res).body).toMatchObject({ ok: true, value: { profile: 'desktop' } })
  })

  it('describes execution options and numeric match values for the panel', async () => {
    const withOptions = [
      {
        on: 'tool/result',
        match: { toolDurationMs: { gt: 10000 } },
        run: 'x',
        enabled: false,
        cwd: 'session',
        maxConcurrent: 2,
        debounceMs: 250,
      },
    ] as HookSpec[]
    const handler = createHookHandler({ hooks: withOptions, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(fakeReq(), res)
    const { body } = readJson(res)
    const value = (body as { value: { hooks: Array<Record<string, unknown>> } }).value
    expect(value.hooks[0]).toMatchObject({
      enabled: false,
      cwd: 'session',
      maxConcurrent: 2,
      debounceMs: 250,
      match: { toolDurationMs: '>10000' }, // single-op object → equivalent string syntax
    })
  })

  it('surfaces inject: true for SessionStart hooks in the panel descriptor', async () => {
    const withInject = [
      { on: 'SessionStart', run: 'node context.mjs', inject: true },
      { on: 'turn/end', run: 'echo plain' },
    ] as HookSpec[]
    const handler = createHookHandler({ hooks: withInject, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(fakeReq(), res)
    const value = (readJson(res).body as { value: { hooks: Array<Record<string, unknown>> } }).value
    expect(value.hooks[0]).toMatchObject({ on: 'SessionStart', run: 'node context.mjs', inject: true })
    expect(value.hooks[1]?.inject).toBeUndefined()
  })

  it('simulates SessionStart with source=startup and accepts a resume override', async () => {
    const sessionStart = [{ on: 'SessionStart', match: { source: /^resume$/ }, run: 'echo resume' }] as HookSpec[]
    const handler = createHookHandler({ hooks: sessionStart, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'SessionStart', fields: { source: 'resume' } }), res)
    const value = (readJson(res).body as { value: { matched: number; fields: Record<string, unknown> } }).value
    expect(value.matched).toBe(1)
    expect(value.fields).toMatchObject({ source: 'resume', subagent: false, delegationDepth: 0 })
  })

  it('serves the newest N history records', async () => {
    const history = createHistorySink({ enabled: false })
    for (let i = 0; i < 5; i++) {
      history.record({ kind: 'run', event: `event-${i}`, command: 'x', outcome: 'exit-0' })
    }
    const handler = createHookHandler({ hooks, history })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/history?n=2' }), res)
    const { body } = readJson(res)
    const value = (body as { value: { event: string }[] }).value
    expect(value.map((r) => r.event)).toEqual(['event-3', 'event-4'])
  })

  it('evaluates a simulated event on POST /dsh-hooks/test', async () => {
    const history = createHistorySink({ enabled: false })
    const handler = createHookHandler({ hooks, history })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'turn/end', reason: 'completed' }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    const value = (body as { value: { matched: number; total: number; lines: { matched: boolean }[] } }).value
    expect(value).toMatchObject({ matched: 1, total: 2 })
    expect(value.lines.map((l) => l.matched)).toEqual([true, false])
  })

  it('simulates numeric context fields on POST /dsh-hooks/test', async () => {
    const scoped = [
      { on: 'turn/end', match: { runningSubagents: { eq: 0 } }, run: 'echo idle' },
      { on: 'turn/end', match: { runningSubagents: { gt: 0 } }, run: 'echo busy' },
    ] as HookSpec[]
    const handler = createHookHandler({ hooks: scoped, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'turn/end', fields: { runningSubagents: 2 } }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    const value = (body as { value: { matched: number; fields: Record<string, number>; lines: { matched: boolean }[] } }).value
    expect(value.fields.runningSubagents).toBe(2)
    expect(value.lines.map((l) => l.matched)).toEqual([false, true])
  })

  it('evaluates hook-level projects against fields.cwd on POST /dsh-hooks/test', async () => {
    const scoped = [{ on: 'user/message', projects: ['/work/repo'], run: 'echo scoped' }] as HookSpec[]
    const handler = createHookHandler({ hooks: scoped, history: createHistorySink({ enabled: false }) })
    const inside = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'user/message', fields: { cwd: '/work/repo/src' } }), inside)
    const insideBody = readJson(inside)
    expect(insideBody.statusCode).toBe(200)
    expect((insideBody.body as { value: { matched: number } }).value.matched).toBe(1)

    const outside = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'user/message', fields: { cwd: '/work/other' } }), outside)
    const outsideBody = readJson(outside)
    expect(outsideBody.statusCode).toBe(200)
    expect((outsideBody.body as { value: { matched: number } }).value.matched).toBe(0)
  })

  it('simulates documented optional context fields on POST /dsh-hooks/test', async () => {
    const scoped = [
      { on: 'session/created', match: { subagent: /^false$/, delegationDepth: /^0$/ }, run: 'echo root' },
      {
        on: 'user/message',
        match: { subagent: /^true$/, parentSessionId: /^parent-1$/, agentPreset: /^custom$/, source: /^agent$/ },
        run: 'echo child',
      },
    ] as HookSpec[]
    const handler = createHookHandler({ hooks: scoped, history: createHistorySink({ enabled: false }) })

    // No overrides: a session-backed mock carries the same lineage defaults as
    // a real top-level session, so documented filters are reachable.
    const rootRes = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'session/created' }), rootRes)
    const root = readJson(rootRes)
    expect(root.statusCode).toBe(200)
    const rootValue = (root.body as {
      value: { matched: number; fields: Record<string, unknown>; lines: { matched: boolean }[] }
    }).value
    expect(rootValue.fields.subagent).toBe(false)
    expect(rootValue.fields.delegationDepth).toBe(0)
    expect(typeof rootValue.fields.sessionCreatedAt).toBe('number')
    expect(rootValue.lines.map((l) => l.matched)).toEqual([true, false])

    // Explicit overrides simulate a subagent child with its lineage metadata.
    const childRes = fakeRes()
    await handler(
      bodyReq('/dsh-hooks/test', {
        event: 'user/message',
        fields: {
          subagent: true,
          parentSessionId: 'parent-1',
          agentPreset: 'custom',
          source: 'agent',
          delegationDepth: 1,
        },
      }),
      childRes,
    )
    const child = readJson(childRes)
    expect(child.statusCode).toBe(200)
    const childValue = (child.body as {
      value: { matched: number; fields: Record<string, unknown>; lines: { matched: boolean }[] }
    }).value
    expect(childValue.fields).toMatchObject({
      subagent: true,
      parentSessionId: 'parent-1',
      agentPreset: 'custom',
      source: 'agent',
      delegationDepth: 1,
    })
    expect(childValue.lines.map((l) => l.matched)).toEqual([false, true])
  })

  it('rejects fields that cannot be simulated', async () => {
    const handler = createHookHandler({ hooks: [], history: createHistorySink({ enabled: false }) })
    for (const fields of [
      { nope: 1 },
      { runningSubagents: 'zero' },
      { subagent: 'yes' },
      { parentSessionId: 123 },
      [1, 2],
    ]) {
      const res = fakeRes()
      await handler(bodyReq('/dsh-hooks/test', { event: 'turn/end', fields }), res)
      const { statusCode, body } = readJson(res)
      expect(statusCode).toBe(400)
      expect(JSON.stringify(body)).toContain('bad-request')
    }
  })

  it('rejects non-loopback clients', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(fakeReq({ socket: { remoteAddress: '192.168.1.5' } }), res)
    expect(readJson(res).statusCode).toBe(403)
  })

  it('requires application/json on POSTs', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'turn/end' }, { 'content-type': 'text/plain' }), res)
    expect(readJson(res).statusCode).toBe(415)
  })

  it('matches the media type exactly and still allows parameters', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    // A prefix test used to let `application/jsonp` through the CSRF guard.
    const prefixed = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { event: 'turn/end' }, { 'content-type': 'application/jsonp' }), prefixed)
    expect(readJson(prefixed).statusCode).toBe(415)

    const withParams = fakeRes()
    await handler(
      bodyReq('/dsh-hooks/test', { event: 'turn/end' }, { 'content-type': 'application/json; charset=utf-8' }),
      withParams,
    )
    expect(readJson(withParams).statusCode).toBe(200)
  })

  it('rejects malformed test bodies', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/test', { reason: 'completed' }), res)
    expect(readJson(res).statusCode).toBe(400)
  })

  it('404s unknown routes', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/nope' }), res)
    expect(readJson(res).statusCode).toBe(404)
  })
})

describe('Feishu routes', () => {
  let tmp: string
  let configPath: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dsh-hooks-server-'))
    configPath = join(tmp, 'feishu-config.json')
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  function fakeManager(overrides: Partial<FeishuSetupManager> = {}): FeishuSetupManager {
    return {
      start: vi.fn(async () => ({ status: 'pending', startedAt: 1 })),
      status: vi.fn(() => null),
      cancel: vi.fn(() => false),
      dispose: vi.fn(() => {}),
      ...overrides,
    } as unknown as FeishuSetupManager
  }

  it('summarizes the Feishu connection (masked) on /feishu/status', async () => {
    writeFileSync(
      configPath,
      JSON.stringify({
        app_id: 'cli_a1b2c3d4e5f6g7h8',
        app_secret: 'super-secret',
        target_type: 'open_id',
        target_id: 'ou_x1y2z3w4v5u6t7s8',
      }),
      'utf8',
    )
    const manager = fakeManager({ status: () => ({ status: 'succeeded', startedAt: 1, appId: 'cli_a1b2c3d4e5f6g7h8' }) })
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/feishu/status' }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      value: {
        configured: true,
        appId: 'cli_a1b2…g7h8',
        targetKind: 'open_id',
        target: 'ou_x1y2z…t7s8',
        setup: { status: 'succeeded', appId: 'cli_a1b2c3d4e5f6g7h8' },
      },
    })
    // The secret must never leave the server.
    expect(JSON.stringify(body)).not.toContain('super-secret')
  })

  it('reports not configured when no credential file exists', async () => {
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/feishu/status' }), res)
    expect(readJson(res).body).toMatchObject({
      ok: true,
      value: { configured: false, appId: null, targetKind: null, target: null, setup: null, resultMaxChars: 300 },
    })
  })

  it('exposes the stored truncation length on /feishu/status', async () => {
    writeFileSync(
      configPath,
      JSON.stringify({ app_id: 'cli_x', app_secret: 's', target_type: 'open_id', target_id: 'ou_x', result_max_chars: 500 }),
      'utf8',
    )
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager: fakeManager(), configPath } })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/feishu/status' }), res)
    expect(readJson(res).body).toMatchObject({ ok: true, value: { configured: true, resultMaxChars: 500 } })
  })

  it('passes the truncation length to the scan session', async () => {
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    await handler(bodyReq('/dsh-hooks/feishu/setup', { profile: 'web', resultMaxChars: 800 }), fakeRes())
    expect(manager.start).toHaveBeenCalledWith('web', { resultMaxChars: 800 })
  })

  it('updates the truncation length on POST /feishu/config', async () => {
    writeFileSync(
      configPath,
      JSON.stringify({ app_id: 'cli_x', app_secret: 's', target_type: 'open_id', target_id: 'ou_x', result_max_chars: 300 }),
      'utf8',
    )
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager: fakeManager(), configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/config', { resultMaxChars: 1200 }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({ ok: true, value: { resultMaxChars: 1200 } })
    const saved = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(saved).toMatchObject({ app_id: 'cli_x', result_max_chars: 1200 })
  })

  it('rejects invalid truncation updates', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager: fakeManager(), configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/config', { resultMaxChars: 'wide' }), res)
    expect(readJson(res).statusCode).toBe(400)
    const res2 = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/config', { resultMaxChars: 10 }), res2)
    const { statusCode, body } = readJson(res2)
    expect(statusCode).toBe(400)
    expect(body).toMatchObject({ ok: false, error: { code: 'bad-request' } })
  })

  it('starts a scan session on POST /feishu/setup (default profile web)', async () => {
    const manager = fakeManager({
      start: vi.fn(async () => ({ status: 'pending', startedAt: 5, qrUrl: 'https://x', expiresAtMs: 5000 })),
    })
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/setup', {}), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({ ok: true, value: { setup: { status: 'pending', qrUrl: 'https://x' } } })
    expect(manager.start).toHaveBeenCalledWith('web')
  })

  it('passes the requested profile through', async () => {
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    await handler(bodyReq('/dsh-hooks/feishu/setup', { profile: 'work' }), fakeRes())
    expect(manager.start).toHaveBeenCalledWith('work')
  })

  it('conflicts with 409 while a scan session is pending', async () => {
    const manager = fakeManager({
      start: vi.fn(async () => {
        throw new Error(FEISHU_SETUP_BUSY)
      }),
    })
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/setup', { profile: 'web' }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(409)
    expect(body).toMatchObject({ ok: false, error: { code: 'pending' } })
  })

  it('cancels a pending scan session', async () => {
    const manager = fakeManager({ cancel: () => true })
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/cancel', {}), res)
    expect(readJson(res).body).toMatchObject({ ok: true, value: { cancelled: true } })
  })

  it('sends a test card on POST /feishu/test', async () => {
    const runTest = vi.fn(async () => '✅ 测试卡片已发送')
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath, runTest } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/test', {}), res)
    expect(readJson(res).body).toMatchObject({ ok: true, value: { message: '✅ 测试卡片已发送' } })
  })

  it('surfaces test-card failures', async () => {
    const runTest = vi.fn(async () => {
      throw new Error('配置文件不完整')
    })
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath, runTest } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/test', {}), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(500)
    expect(body).toMatchObject({ ok: false, error: { code: 'send-failed', message: '配置文件不完整' } })
  })

  it('sends a Feishu channel test through the configured credential file', async () => {
    writeFileSync(
      configPath,
      JSON.stringify({ app_id: 'cli_a1b2', app_secret: 's', target_type: 'open_id', target_id: 'ou_x' }),
      'utf8',
    )
    const fetchMock = vi.fn(async (input: string | URL) => {
      const href = String(input)
      const payload = href.includes('tenant_access_token')
        ? { code: 0, tenant_access_token: 't-1', expire: 7200 }
        : { code: 0, data: { message_id: 'om_1' } }
      return { ok: true, status: 200, json: async () => payload } as Response
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const history = createHistorySink({ enabled: false })
      const handler = createHookHandler({ hooks, history, feishu: { manager: fakeManager(), configPath } })
      const res = fakeRes()
      await handler(bodyReq('/dsh-hooks/notify/test', { channel: 'feishu' }), res)
      const { statusCode, body } = readJson(res)
      expect(statusCode).toBe(200)
      expect(body).toMatchObject({
        ok: true,
        value: { message: expect.any(String), preview: expect.stringContaining('测试通知') },
      })
      expect(history.recent()).toMatchObject([{ kind: 'notify', command: 'notify:feishu', outcome: 'sent' }])
      const urls = fetchMock.mock.calls.map(([url]) => String(url))
      expect(urls.some((url) => url.includes('tenant_access_token'))).toBe(true)
      expect(urls.some((url) => url.includes('im/v1/messages'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a missing Feishu credential as send-failed, not bad-request', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager: fakeManager(), configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/notify/test', { channel: 'feishu' }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(500)
    expect(body).toMatchObject({ ok: false, error: { code: 'send-failed' } })
  })

  it('requires application/json on feishu POSTs', async () => {
    const manager = fakeManager()
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), feishu: { manager, configPath } })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/setup', {}, { 'content-type': 'text/plain' }), res)
    expect(readJson(res).statusCode).toBe(415)
    expect(manager.start).not.toHaveBeenCalled()
  })

  it('does not expose feishu routes without the feishu deps', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/feishu/status' }), res)
    expect(readJson(res).statusCode).toBe(404)
  })

  it('disconnects Feishu and removes the notify hooks', async () => {
    writeFileSync(configPath, JSON.stringify({ app_id: 'cli_x', app_secret: 's', target_id: 'ou_x' }), 'utf8')
    const patchFile = join(tmp, 'web.yml')
    writeFileSync(
      patchFile,
      [
        '- id: dsh-hooks',
        '  config:',
        '    hooks:',
        "      - { on: turn/end, when: completed, run: node C:/x/notify-feishu.mjs }",
        "      - { on: tool/call, run: echo keep }",
      ].join('\n'),
      'utf8',
    )
    const handler = createHookHandler({
      hooks,
      history: createHistorySink({ enabled: false }),
      feishu: { manager: fakeManager(), configPath },
      resolvePatchFile: () => patchFile,
    })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/disconnect', { profile: 'web', removeHooks: true }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({ ok: true, value: { disconnected: true, existed: true, removedHooks: true } })
    expect(existsSync(configPath)).toBe(false)
    const saved = readFileSync(patchFile, 'utf8')
    expect(saved).not.toContain('notify-feishu.mjs')
    expect(saved).toContain('echo keep')
  })
})

describe('hook list, notify tests, and the hooks editor routes', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dsh-hooks-server-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('exposes the hook list and runner stats on /status', async () => {
    const history = createHistorySink({ enabled: false })
    history.record({ kind: 'run', event: 'turn/end', command: 'x', outcome: 'exit-nonzero', exitCode: 1 })
    const handler = createHookHandler({
      hooks,
      history,
      version: '9.9.9',
      profile: 'desktop',
      listProfiles: (running) => [running, 'web'],
      runner: { stats: () => ({ inFlight: 2, pendingRetries: 1 }) },
    })
    const res = fakeRes()
    await handler(fakeReq(), res)
    const { body } = readJson(res)
    const value = (body as { value: Record<string, unknown> }).value
    expect(value.hookCount).toBe(2)
    expect(value.profile).toBe('desktop')
    expect(value.profiles).toEqual(['desktop', 'web'])
    expect((value.hooks as { on: string }[]).map((hook) => hook.on)).toEqual(['turn/end', 'tool/call'])
    expect(value.stats).toEqual({ inFlight: 2, pendingRetries: 1, recentFailures: 1 })
  })

  it('sends a webhook channel test and reports the preview', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true } as Response))
    try {
      const history = createHistorySink({ enabled: false })
      const handler = createHookHandler({ hooks, history })
      const res = fakeRes()
      await handler(bodyReq('/dsh-hooks/notify/test', { channel: 'webhook', url: 'https://x.test/hook' }), res)
      const { statusCode, body } = readJson(res)
      expect(statusCode).toBe(200)
      expect(body).toMatchObject({
        ok: true,
        value: { message: expect.any(String), preview: expect.stringContaining('测试通知') },
      })
      expect(history.recent()).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports channel test failures (no webhook URL)', async () => {
    const history = createHistorySink({ enabled: false })
    const handler = createHookHandler({ hooks, history })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/notify/test', { channel: 'webhook' }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(500)
    expect(body).toMatchObject({ ok: false, error: { code: 'send-failed' } })
  })

  it('rejects unknown notify channels', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/notify/test', { channel: 'email' }), res)
    expect(readJson(res).statusCode).toBe(400)
  })

  it('saves the hook list into the resolved patch file (with a backup)', async () => {
    const patchFile = join(tmp, 'web.yml')
    const handler = createHookHandler({
      hooks,
      history: createHistorySink({ enabled: false }),
      resolvePatchFile: () => patchFile,
    })
    const res = fakeRes()
    await handler(
      bodyReq('/dsh-hooks/hooks/save', {
        profile: 'web',
        hooks: [
          { on: 'turn/end', when: 'completed', run: 'node x.mjs' },
          { on: 'tool/call', match: { tool: '^(rm|git)' }, notify: { channel: 'desktop' } },
        ],
      }),
      res,
    )
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({ ok: true, value: { hookCount: 2 } })
    const saved = readFileSync(patchFile, 'utf8')
    expect(saved).toContain('node x.mjs')
    expect(saved).toContain('channel: desktop')
    const { readdirSync } = require('node:fs') as typeof import('node:fs')
    expect(readdirSync(tmp).some((name) => name.includes('.bak-'))).toBe(true)
  })

  it('rejects invalid hook lists on save', async () => {
    const patchFile = join(tmp, 'web.yml')
    const handler = createHookHandler({
      hooks,
      history: createHistorySink({ enabled: false }),
      resolvePatchFile: () => patchFile,
    })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/hooks/save', { profile: 'web', hooks: [{ on: 'nope', run: 'x' }] }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(400)
    expect(body).toMatchObject({ ok: false, error: { code: 'save-failed' } })
    expect(existsSync(patchFile)).toBe(false)
  })

  it('requires application/json on editor and notify POSTs', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/hooks/save', {}, { 'content-type': 'text/plain' }), res)
    expect(readJson(res).statusCode).toBe(415)
    const res2 = fakeRes()
    await handler(bodyReq('/dsh-hooks/notify/test', {}, { 'content-type': 'text/plain' }), res2)
    expect(readJson(res2).statusCode).toBe(415)
  })
})

describe('history disk sync on routes', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dsh-hooks-server-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  const diskLine = (event: string, ts: number) =>
    JSON.stringify({ kind: 'run', event, command: 'x', sessionId: 's', outcome: 'exit-0', ts }) + '\n'

  it('counts disk-seeded records in /dsh-hooks/status', async () => {
    const file = join(tmp, 'history.jsonl')
    writeFileSync(file, diskLine('turn/end', 1) + diskLine('turn/end', 2), 'utf8')
    const history = createHistorySink({ path: file })
    const handler = createHookHandler({ hooks, history })
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/status' }), res)
    expect(readJson(res).body).toMatchObject({ ok: true, value: { historyCount: 2 } })
  })

  it('serves records appended to disk by another process', async () => {
    const file = join(tmp, 'history.jsonl')
    writeFileSync(file, diskLine('turn/end', 1), 'utf8')
    const history = createHistorySink({ path: file })
    const handler = createHookHandler({ hooks, history })
    // Another process appends after the sink was created.
    appendFileSync(file, diskLine('tool/call', 2), 'utf8')
    const res = fakeRes()
    await handler(fakeReq({ url: '/dsh-hooks/history?n=10' }), res)
    const { body } = readJson(res)
    const value = (body as { value: { event: string }[] }).value
    expect(value.map((r) => r.event)).toEqual(['turn/end', 'tool/call'])
  })
})

describe('profile containment on the write routes', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dsh-hooks-profile-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  function fakeFeishuManager(): FeishuSetupManager {
    return {
      start: vi.fn(async () => ({ status: 'pending', startedAt: 1 })),
      status: vi.fn(() => null),
      cancel: vi.fn(() => false),
      dispose: vi.fn(() => {}),
    } as unknown as FeishuSetupManager
  }

  it('rejects a traversal profile on /hooks/save without resolving any path', async () => {
    const resolvePatchFile = vi.fn(() => join(tmp, 'never.yml'))
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), resolvePatchFile })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/hooks/save', { profile: '../../evil', hooks }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(400)
    expect(body).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(resolvePatchFile).not.toHaveBeenCalled()
    expect(existsSync(join(tmp, 'never.yml'))).toBe(false)
  })

  it('rejects an absolute-path profile on /hooks/save', async () => {
    const resolvePatchFile = vi.fn(() => join(tmp, 'never.yml'))
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }), resolvePatchFile })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/hooks/save', { profile: 'C:\\Windows\\Temp\\pwn', hooks }), res)
    expect(readJson(res).statusCode).toBe(400)
    expect(resolvePatchFile).not.toHaveBeenCalled()
  })

  it('still saves an ordinary profile name', async () => {
    const targets: string[] = []
    const handler = createHookHandler({
      hooks,
      history: createHistorySink({ enabled: false }),
      resolvePatchFile: (profile: string) => {
        targets.push(profile)
        return join(tmp, `${profile}.yml`)
      },
    })
    const res = fakeRes()
    await handler(bodyReq('/dsh-hooks/hooks/save', { profile: 'work', hooks }), res)
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(200)
    expect(body).toMatchObject({ ok: true, value: { profile: 'work', hookCount: hooks.length } })
    expect(targets).toEqual(['work'])
    expect(existsSync(join(tmp, 'work.yml'))).toBe(true)
  })

  it('rejects traversal profiles on the Feishu routes', async () => {
    const manager = fakeFeishuManager()
    const resolvePatchFile = vi.fn(() => join(tmp, 'never.yml'))
    const handler = createHookHandler({
      hooks,
      history: createHistorySink({ enabled: false }),
      feishu: { manager, configPath: join(tmp, 'feishu-config.json') },
      resolvePatchFile,
    })

    const setupRes = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/setup', { profile: '../..' }), setupRes)
    expect(readJson(setupRes).statusCode).toBe(400)
    expect(manager.start).not.toHaveBeenCalled()

    const disconnectRes = fakeRes()
    await handler(bodyReq('/dsh-hooks/feishu/disconnect', { profile: '..\\..\\web', removeHooks: true }), disconnectRes)
    expect(readJson(disconnectRes).statusCode).toBe(400)
    expect(resolvePatchFile).not.toHaveBeenCalled()
  })
})

describe('Host/Origin fence (DNS rebinding)', () => {
  const history = createHistorySink({ enabled: false })

  async function withAllowedHosts(value: string | undefined, body: () => Promise<void>): Promise<void> {
    const previous = process.env.DSH_HOOKS_ALLOWED_HOSTS
    if (value === undefined) delete process.env.DSH_HOOKS_ALLOWED_HOSTS
    else process.env.DSH_HOOKS_ALLOWED_HOSTS = value
    try {
      await body()
    } finally {
      if (previous === undefined) delete process.env.DSH_HOOKS_ALLOWED_HOSTS
      else process.env.DSH_HOOKS_ALLOWED_HOSTS = previous
    }
  }

  async function status(headers: Record<string, string>): Promise<{ statusCode: number; body: unknown }> {
    const handler = createHookHandler({ hooks, history })
    const res = fakeRes()
    await handler(fakeReq({ headers }), res)
    return readJson(res)
  }

  it('rejects a rebound hostname', async () => {
    await withAllowedHosts(undefined, async () => {
      const { statusCode, body } = await status({ host: 'evil.example' })
      expect(statusCode).toBe(403)
      expect(body).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    })
  })

  it('accepts every loopback host form a browser may use', async () => {
    await withAllowedHosts(undefined, async () => {
      for (const host of ['127.0.0.1:3080', 'localhost:3080', '[::1]:3080', '127.0.0.1']) {
        expect((await status({ host })).statusCode, host).toBe(200)
      }
    })
  })

  it('accepts an explicitly allowed tunnel hostname', async () => {
    await withAllowedHosts('dsh.peterbon.top', async () => {
      expect((await status({ host: 'dsh.peterbon.top' })).statusCode).toBe(200)
      expect((await status({ host: 'dsh.peterbon.top:443' })).statusCode).toBe(200)
      expect((await status({ host: 'other.example' })).statusCode).toBe(403)
    })
  })

  it('accepts any host when the allowlist is *', async () => {
    await withAllowedHosts('*', async () => {
      expect((await status({ host: 'evil.example' })).statusCode).toBe(200)
    })
  })

  it('rejects a cross-origin Origin even when Host is loopback', async () => {
    await withAllowedHosts(undefined, async () => {
      const { statusCode } = await status({ host: '127.0.0.1:3080', origin: 'http://evil.example' })
      expect(statusCode).toBe(403)
    })
  })

  it('accepts a loopback Origin and rejects a malformed one', async () => {
    await withAllowedHosts(undefined, async () => {
      expect((await status({ host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' })).statusCode).toBe(200)
      expect((await status({ host: '127.0.0.1:3080', origin: 'not a url' })).statusCode).toBe(403)
    })
  })

  it('allows an absent Host for non-browser callers on this machine', async () => {
    await withAllowedHosts(undefined, async () => {
      expect((await status({})).statusCode).toBe(200)
    })
  })
})

describe('request body cap', () => {
  it('answers 413 rather than "malformed JSON" for an oversized body', async () => {
    const handler = createHookHandler({ hooks, history: createHistorySink({ enabled: false }) })
    const res = fakeRes()
    // One chunk past the 1 MiB cap: the old code returned "malformed JSON body"
    // (400), which described the wrong problem.
    await handler(
      bodyReq('/dsh-hooks/hooks/save', { profile: 'web', hooks: [], pad: 'x'.repeat((1 << 20) + 16) }),
      res,
    )
    const { statusCode, body } = readJson(res)
    expect(statusCode).toBe(413)
    expect(body).toMatchObject({ ok: false, error: { code: 'payload-too-large' } })
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { HookSpec } from '../src/config.js'
import {
  agentCreatedContext,
  agentErrorContext,
  agentStatusContext,
  approvalContext,
  cachedSessionTitle,
  classifySessionEvent,
  clearSessionTracking,
  errorText,
  hookFailedContext,
  hookMatches,
  matchFilters,
  sessionStartContext,
  sessionCreatedContext,
  sessionDisposedContext,
  sessionTitle,
  statusText,
  treeSettledContext,
  turnContent,
  turnEndContext,
  turnStartContext,
  turnUsage,
  usageDailyContext,
} from '../src/events.js'

// Minimal structural fakes for the session/event shapes this module consumes.
function sessionEvent(type: string, data: unknown) {
  return { type, seq: 1, time: Date.now(), data } as never
}

function fakeSession(id = 'session-1', events: unknown[] = []) {
  return { id, header: { cwd: 'D:\\work\\demo' }, events } as never
}

function textBlock(text: string) {
  return { type: 'text', text }
}

function userMessage(seq: number, text: string, kind = 'user') {
  return {
    type: 'user/message',
    seq,
    time: 1,
    data: { id: `u${seq}`, role: 'user', content: [textBlock(text)], source: { kind } },
  } as never
}

function titleEvent(seq: number, title: string) {
  return {
    type: 'session/title',
    seq,
    time: 1,
    data: { title, messageSeqs: [], source: { kind: 'fallback' } },
  } as never
}

function assistantMessage(seq: number, turn: number, text: string) {
  return {
    type: 'assistant/message',
    seq,
    time: 1,
    data: {
      turn,
      step: 1,
      message: {
        id: `a${seq}`,
        role: 'assistant',
        content: [textBlock(text)],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
      },
    },
  } as never
}

describe('hookMatches', () => {
  const spec: HookSpec = { on: 'turn/end', when: 'completed', run: 'x' }

  it('matches the declared event', () => {
    expect(hookMatches(spec, 'turn/end', 'completed')).toBe(true)
  })

  it('rejects a different event', () => {
    expect(hookMatches(spec, 'turn/start')).toBe(false)
  })

  it('rejects a non-matching reason kind', () => {
    expect(hookMatches(spec, 'turn/end', 'error')).toBe(false)
  })

  it('runs unconditionally when no when filter', () => {
    const unconditional: HookSpec = { on: 'approval/asked', run: 'x' }
    expect(hookMatches(unconditional, 'approval/asked')).toBe(true)
  })

  it('ignores when filters on non-turn events', () => {
    const filtered: HookSpec = { on: 'agent/error', when: 'completed', run: 'x' }
    expect(hookMatches(filtered, 'agent/error')).toBe(true)
  })
})

describe('sessionTitle', () => {
  it('prefers the latest session/title event', () => {
    const session = fakeSession('s1', [titleEvent(1, '第一条标题'), titleEvent(5, '最新标题')])
    expect(sessionTitle(session)).toBe('最新标题')
  })

  it('falls back to the first direct human prompt', () => {
    const session = fakeSession('s1', [userMessage(1, '帮我写一个脚本'), userMessage(2, '再补充一点')])
    expect(sessionTitle(session)).toBe('帮我写一个脚本')
  })

  it('skips injected plugin context and non-text messages', () => {
    const session = fakeSession('s1', [
      userMessage(1, '系统注入的说明', 'plugin'),
      userMessage(2, '真实的人类提问'),
    ])
    expect(sessionTitle(session)).toBe('真实的人类提问')
  })

  it('collapses whitespace and control characters to one line', () => {
    const session = fakeSession('s1', [userMessage(1, '第一行\n\u001B[31m带颜色\u001B[0m   第二行')])
    expect(sessionTitle(session)).toBe('第一行 带颜色 第二行')
  })

  it('returns undefined when the log offers nothing', () => {
    expect(sessionTitle(fakeSession())).toBeUndefined()
    expect(sessionTitle(fakeSession('s1', [assistantMessage(1, 1, '只有回复')]))).toBeUndefined()
  })
})

describe('turnContent', () => {
  it('returns the final assistant text of the requested turn', () => {
    const session = fakeSession('s1', [
      assistantMessage(1, 1, '第一步'),
      assistantMessage(2, 1, '第二步'),
      assistantMessage(3, 2, '另一回合'),
    ])
    expect(turnContent(session, 1)).toBe('第二步')
  })

  it('joins multiple text blocks and ignores non-text blocks', () => {
    const message = {
      type: 'assistant/message',
      seq: 1,
      time: 1,
      data: {
        turn: 4,
        step: 1,
        message: {
          id: 'a1',
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '思考过程' },
            { type: 'text', text: '第一段' },
            { type: 'text', text: '第二段' },
          ],
          source: { kind: 'model', provider: 'p', model: 'm' },
        },
      },
    } as never
    expect(turnContent(fakeSession('s1', [message]), 4)).toBe('第一段\n\n第二段')
  })

  it('returns undefined when the turn has no assistant text', () => {
    expect(turnContent(fakeSession('s1', [assistantMessage(1, 2, '其他回合')]), 1)).toBeUndefined()
    expect(turnContent(fakeSession(), 1)).toBeUndefined()
  })
})

describe('turnEndContext enrichment', () => {
  it('carries session name and turn content for completed turns', () => {
    const session = fakeSession('s2', [userMessage(1, '修复这个 bug'), assistantMessage(2, 1, '已修复，提交见 #9')])
    const ctx = turnEndContext(session, 1, 'completed')
    expect(ctx.sessionName).toBe('修复这个 bug')
    expect(ctx.content).toBe('已修复，提交见 #9')
    expect(ctx.reason).toBe('completed')
    expect(ctx.error).toBeUndefined()
  })

  it('extracts the LlmFailure message for error turns', () => {
    const ctx = turnEndContext(fakeSession('s2'), 2, {
      kind: 'error',
      error: { message: 'upstream timeout', code: 'TIMEOUT', status: 504 },
    })
    expect(ctx.reason).toBe('error')
    expect(ctx.error).toBe('upstream timeout')
  })

  it('keeps working with a plain reason-kind string', () => {
    const ctx = turnEndContext(fakeSession('s2'), 2, 'aborted')
    expect(ctx).toMatchObject({ event: 'turn/end', reason: 'aborted', turn: 2 })
  })

  it('always carries runningSubagents on turn/end (default 0 until index fills it)', () => {
    const ctx = turnEndContext(fakeSession('s2'), 1, 'completed')
    expect(ctx.runningSubagents).toBe(0)
  })

  it('classifySessionEvent forwards the full reason to turnEndContext', () => {
    const session = fakeSession('s2')
    classifySessionEvent(session, sessionEvent('turn/start', { turn: 1 }))
    const ctx = classifySessionEvent(
      session,
      sessionEvent('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'bad request', code: 'BAD' } } }),
    )
    expect(ctx?.reason).toBe('error')
    expect(ctx?.error).toBe('bad request')
  })
})

describe('classifySessionEvent', () => {
  it('maps turn/start and remembers duration start', () => {
    const session = fakeSession()
    const ctx = classifySessionEvent(session, sessionEvent('turn/start', { turn: 3 }))
    expect(ctx?.event).toBe('turn/start')
    expect(ctx?.turn).toBe(3)
  })

  it('maps turn/end with reason and duration', () => {
    const session = fakeSession()
    classifySessionEvent(session, sessionEvent('turn/start', { turn: 3 }))
    const ctx = classifySessionEvent(session, sessionEvent('turn/end', { turn: 3, reason: { kind: 'completed' } }))
    expect(ctx?.event).toBe('turn/end')
    expect(ctx?.reason).toBe('completed')
    expect(ctx?.durationMs).toBeTypeOf('number')
    expect(ctx?.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('maps approval/asked payload', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('approval/asked', { id: 'a1', toolName: 'pwsh', callId: 'c1', reason: 'unsafe' }),
    )
    expect(ctx).toMatchObject({
      event: 'approval/asked',
      sessionId: 's1',
      approvalId: 'a1',
      tool: 'pwsh',
      callId: 'c1',
    })
  })

  it('returns undefined for unrelated events', () => {
    expect(classifySessionEvent(fakeSession(), sessionEvent('todo/write', { todos: [] }))).toBeUndefined()
  })
})

describe('session lineage metadata', () => {
  function lineageSession() {
    return {
      id: 'sub-1',
      header: {
        cwd: 'D:\\work\\demo',
        createdAt: 1750000000000,
        parentSession: 'parent-9',
        origin: 'subagent',
        delegationDepth: 1,
        agentPreset: 'liangshen',
      },
      events: [],
    } as never
  }

  it('carries lineage and metadata from the session header', () => {
    const ctx = classifySessionEvent(lineageSession(), sessionEvent('turn/start', { turn: 1 }))
    expect(ctx).toMatchObject({
      event: 'turn/start',
      parentSessionId: 'parent-9',
      subagent: true,
      delegationDepth: 1,
      sessionCreatedAt: 1750000000000,
      agentPreset: 'liangshen',
    })
  })

  it('defaults top-level sessions to subagent=false and depth 0', () => {
    const ctx = classifySessionEvent(fakeSession('top'), sessionEvent('turn/start', { turn: 1 }))
    expect(ctx).toMatchObject({ subagent: false, delegationDepth: 0 })
    expect(ctx?.parentSessionId).toBeUndefined()
    expect(ctx?.agentPreset).toBeUndefined()
  })

  it('sessionCreatedContext carries the same lineage metadata', () => {
    const ctx = sessionCreatedContext(lineageSession())
    expect(ctx).toMatchObject({
      event: 'session/created',
      parentSessionId: 'parent-9',
      subagent: true,
      delegationDepth: 1,
      sessionCreatedAt: 1750000000000,
    })
  })
})

describe('approval/decided pairing', () => {
  it('pairs decided with the remembered asked tool and call id', () => {
    const session = fakeSession('s4')
    classifySessionEvent(session, sessionEvent('approval/asked', { id: 'a1', toolName: 'pwsh', callId: 'c1' }))
    const ctx = classifySessionEvent(session, sessionEvent('approval/decided', { id: 'a1', outcome: 'allowed' }))
    expect(ctx).toMatchObject({
      event: 'approval/decided',
      sessionId: 's4',
      approvalId: 'a1',
      approvalOutcome: 'allowed',
      tool: 'pwsh',
      callId: 'c1',
    })
  })

  it('carries only id and outcome when no ask was remembered', () => {
    const ctx = classifySessionEvent(fakeSession('s4'), sessionEvent('approval/decided', { id: 'a2', outcome: 'denied' }))
    expect(ctx).toMatchObject({ event: 'approval/decided', approvalId: 'a2', approvalOutcome: 'denied' })
    expect(ctx?.tool).toBeUndefined()
    expect(ctx?.callId).toBeUndefined()
  })

  it('consumes the remembered ask so a duplicate decided does not re-pair', () => {
    const session = fakeSession('s4')
    classifySessionEvent(session, sessionEvent('approval/asked', { id: 'a1', toolName: 'pwsh', callId: 'c1' }))
    classifySessionEvent(session, sessionEvent('approval/decided', { id: 'a1', outcome: 'allowed' }))
    const again = classifySessionEvent(session, sessionEvent('approval/decided', { id: 'a1', outcome: 'allowed' }))
    expect(again?.tool).toBeUndefined()
    expect(again?.callId).toBeUndefined()
  })
})

describe('treeSettledContext', () => {
  it('builds the synthetic tree/settled context', () => {
    const ctx = treeSettledContext(fakeSession('s9'), 3, 4200)
    expect(ctx).toMatchObject({
      event: 'tree/settled',
      sessionId: 's9',
      reason: 'settled',
      totalSubagents: 3,
      treeDurationMs: 4200,
    })
  })

  it('carries the lineage metadata like other session contexts', () => {
    const ctx = treeSettledContext(fakeSession('s9'), 0, 0)
    expect(ctx).toMatchObject({ subagent: false, delegationDepth: 0 })
  })
})

describe('hookFailedContext', () => {
  it('builds the synthetic hook/failed context from the origin event', () => {
    const origin = { event: 'turn/end', sessionId: 's7', sessionName: '构建脚本', cwd: 'D:\\work', timestamp: 'T' }
    const ctx = hookFailedContext(origin, 'turn/end: node notify.mjs', 3)
    expect(ctx).toMatchObject({
      event: 'hook/failed',
      sessionId: 's7',
      sessionName: '构建脚本',
      cwd: 'D:\\work',
      hookFailedHook: 'turn/end: node notify.mjs',
      hookFailures: 3,
    })
    expect(ctx.timestamp).toBeTypeOf('string')
  })
})

describe('agent lifecycle contexts', () => {
  it('agentCreatedContext carries the session id', () => {
    const ctx = agentCreatedContext({ id: 'sess-9' })
    expect(ctx).toMatchObject({ event: 'agent/created', sessionId: 'sess-9' })
  })

  it('agentErrorContext renders error text', () => {
    const ctx = agentErrorContext({ id: 's1' }, 2, new Error('boom'))
    expect(ctx).toMatchObject({ event: 'agent/error', sessionId: 's1', turn: 2, error: 'boom' })
  })

  it('agentStatusContext renders status kind', () => {
    expect(agentStatusContext({ id: 's1' }, { kind: 'idle' }).status).toBe('idle')
    expect(agentStatusContext({ id: 's1' }, 'running').status).toBe('running')
  })

  it('carries the live session cwd for project-scoped hooks when available', () => {
    const agent = { id: 's1', session: { header: { cwd: '/work/repo' } } }
    expect(agentCreatedContext(agent).cwd).toBe('/work/repo')
    expect(agentErrorContext(agent, 1, new Error('boom')).cwd).toBe('/work/repo')
    expect(agentStatusContext(agent, 'running').cwd).toBe('/work/repo')
    expect(agentStatusContext({ id: 's2' }, 'running').cwd).toBeUndefined()
  })

  it('sessionStartContext passes the host source through and defaults to startup', () => {
    const agent = { id: 'agent-1', session: { id: 'session-1', header: { cwd: '/work/repo' } } }
    expect(sessionStartContext(agent, 'resume')).toMatchObject({
      event: 'SessionStart',
      sessionId: 'session-1',
      cwd: '/work/repo',
      source: 'resume',
    })
    for (const source of [undefined, null, '', 42]) {
      expect(sessionStartContext(agent, source).source).toBe('startup')
    }
    expect(sessionStartContext(agent, 'compact').source).toBe('compact')
  })

  it('sessionStartContext falls back to the agent id and omits lineage without a header', () => {
    const ctx = sessionStartContext({ id: 'agent-only' }, 'resume')
    expect(ctx).toMatchObject({ event: 'SessionStart', sessionId: 'agent-only', source: 'resume' })
    expect(ctx.cwd).toBeUndefined()
    expect(ctx.sessionName).toBeUndefined()
    expect(ctx.subagent).toBeUndefined()
    expect(ctx.parentSessionId).toBeUndefined()
    expect(ctx.delegationDepth).toBeUndefined()
    expect(ctx.sessionCreatedAt).toBeUndefined()
    expect(ctx.agentPreset).toBeUndefined()
  })

  it('sessionStartContext carries title and session header lineage', () => {
    const agent = {
      id: 'agent-child',
      session: {
        id: 'session-child',
        header: {
          cwd: '/work/child',
          parentSession: 'parent-1',
          origin: 'subagent',
          delegationDepth: 2,
          createdAt: 123456,
          agentPreset: 'research',
        },
        events: [titleEvent(1, 'Child session')],
      },
    }
    expect(sessionStartContext(agent, 'startup')).toMatchObject({
      event: 'SessionStart',
      sessionId: 'session-child',
      sessionName: 'Child session',
      cwd: '/work/child',
      source: 'startup',
      subagent: true,
      parentSessionId: 'parent-1',
      delegationDepth: 2,
      sessionCreatedAt: 123456,
      agentPreset: 'research',
    })
    const main = sessionStartContext(
      { id: 'a', session: { id: 's', header: { cwd: '/w', origin: 'main' } } },
      'startup',
    )
    expect(main.subagent).toBe(false)
    expect(main.parentSessionId).toBeUndefined()
  })
})

describe('text helpers', () => {
  it('errorText handles Error, string, and objects', () => {
    expect(errorText(new Error('x'))).toBe('x')
    expect(errorText('plain')).toBe('plain')
    expect(errorText({ code: 5 })).toBe('{"code":5}')
  })

  it('statusText handles string and kind-carrying objects', () => {
    expect(statusText('idle')).toBe('idle')
    expect(statusText({ kind: 'running' })).toBe('running')
    expect(statusText(42)).toBe('42')
  })
})

describe('context builders', () => {
  it('turnEndContext computes duration from remembered start', () => {
    const session = fakeSession('s2')
    classifySessionEvent(session, sessionEvent('turn/start', { turn: 1 }))
    const ctx = turnEndContext(session, 1, 'error')
    expect(ctx.durationMs).toBeTypeOf('number')
    expect(ctx.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('approvalContext is idempotent', () => {
    const ctx = approvalContext(fakeSession('s3'), { id: 'q1', toolName: 'ssh_exec' })
    expect(ctx).toMatchObject({ event: 'approval/asked', tool: 'ssh_exec' })
  })

  it('usageDailyContext carries the day aggregate on the origin session', () => {
    const origin = { event: 'turn/end', sessionId: 's1', sessionName: '日报', cwd: 'D:/work', timestamp: 'T' }
    const ctx = usageDailyContext(origin, {
      day: '2026-09-01',
      inputTokens: 130,
      outputTokens: 70,
      cacheReadTokens: 500,
      turns: 4,
      sessions: 2,
    })
    expect(ctx).toMatchObject({
      event: 'usage/daily',
      sessionId: 's1',
      sessionName: '日报',
      cwd: 'D:/work',
      usageDay: '2026-09-01',
      usageTurns: 4,
      usageSessions: 2,
      usageInputTokens: 130,
      usageOutputTokens: 70,
      usageCacheReadTokens: 500,
    })
    // Unreported optional fields stay absent instead of becoming undefined keys.
    expect('usageCacheWriteTokens' in ctx).toBe(false)
    expect('usageReasoningTokens' in ctx).toBe(false)
  })
})

describe('turnUsage aggregation', () => {
  it('sums input/output across steps and skips other turns', () => {
    const withUsage = (seq: number, turn: number, usage: unknown) => ({
      type: 'assistant/message',
      seq,
      time: 1,
      data: {
        turn,
        step: seq,
        message: { id: `a${seq}`, role: 'assistant', content: [textBlock('x')], source: { kind: 'model' } },
        usage,
      },
    }) as never
    const session = fakeSession('s1', [
      withUsage(1, 1, { inputTokens: 100, outputTokens: 50 }),
      withUsage(2, 1, { inputTokens: 30, outputTokens: 20, cacheReadTokens: 500, reasoningTokens: 7 }),
      withUsage(3, 2, { inputTokens: 999, outputTokens: 999 }),
    ])
    expect(turnUsage(session, 1)).toEqual({
      inputTokens: 130,
      outputTokens: 70,
      cacheReadTokens: 500,
      reasoningTokens: 7,
    })
  })

  it('returns undefined when no step reported usage', () => {
    expect(turnUsage(fakeSession('s1', [assistantMessage(1, 1, '无统计')]), 1)).toBeUndefined()
    expect(turnUsage(fakeSession('s1'), 1)).toBeUndefined()
  })
})

describe('new firehose events', () => {
  it('classifies step/end', () => {
    const ctx = classifySessionEvent(fakeSession('s1'), sessionEvent('step/end', { turn: 2, step: 5 }))
    expect(ctx).toMatchObject({ event: 'step/end', sessionId: 's1', turn: 2, step: 5 })
  })

  it('classifies tool/call with name and raw arguments', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/call', { turn: 2, step: 1, callId: 'call-9', name: 'pwsh', arguments: '{"command":"rm -rf /"}' }),
    )
    expect(ctx).toMatchObject({
      event: 'tool/call',
      sessionId: 's1',
      turn: 2,
      step: 1,
      tool: 'pwsh',
      callId: 'call-9',
      toolArgs: '{"command":"rm -rf /"}',
    })
  })

  it('classifies tool/result and resolves the tool name from the matching call', () => {
    const session = fakeSession('s1')
    classifySessionEvent(
      session,
      sessionEvent('tool/call', { turn: 2, step: 1, callId: 'call-9', name: 'read', arguments: '{}' }),
    )
    const ctx = classifySessionEvent(
      session,
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-9',
        message: { id: 'm1', role: 'user', content: [{ type: 'tool-result', toolCallId: 'call-9', content: [textBlock('文件内容')] }], source: { kind: 'tool', callId: 'call-9' } },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', tool: 'read', callId: 'call-9', content: '文件内容', toolError: undefined })
    // Paired tool/call → wall-clock duration reported.
    expect(ctx?.toolDurationMs).toBeTypeOf('number')
    expect(ctx?.toolDurationMs).toBeGreaterThanOrEqual(0)
  })

  it('classifies the dsh 0.2 tool/result shape (message-level id, direct blocks)', () => {
    const session = fakeSession('s1')
    classifySessionEvent(
      session,
      sessionEvent('tool/call', { turn: 2, step: 1, callId: 'call-11', name: 'read', arguments: '{}' }),
    )
    const ctx = classifySessionEvent(
      session,
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        // 0.2 dropped the `tool-result` wrapper block: the output blocks sit
        // directly on the message and the call id is message-level.
        message: { id: 'm3', role: 'tool', toolCallId: 'call-11', content: [textBlock('0.2 输出')], source: { kind: 'tool', callId: 'call-11' } },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', tool: 'read', callId: 'call-11', content: '0.2 输出' })
  })

  it('resolves the call id from the message when the source carries none', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        message: { id: 'm4', role: 'tool', toolCallId: 'call-12', content: [textBlock('仅 message 级 id')], source: { kind: 'tool' } },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', callId: 'call-12', content: '仅 message 级 id' })
  })

  it('leaves toolDurationMs undefined when the pairing call was never seen', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-10',
        message: { id: 'm2', role: 'user', content: [{ type: 'tool-result', toolCallId: 'call-10', content: [] }], source: { kind: 'tool', callId: 'call-10' } },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', tool: undefined, toolDurationMs: undefined })
  })

  it('classifies tool/result with a failure identity', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-10',
        message: { id: 'm2', role: 'user', content: [{ type: 'tool-result', toolCallId: 'call-10', content: [] }], source: { kind: 'tool', callId: 'call-10' } },
        error: { name: 'EACCES', code: 'permission-denied' },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', tool: undefined, toolError: 'EACCES: permission-denied' })
  })

  it('surfaces the failure reason the host reports beside the error identity', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-11',
        message: { content: [], source: { kind: 'tool', callId: 'call-11' } },
        error: { name: 'EACCES', code: 'permission-denied', reason: 'C:\\secret 不可读' },
      }),
    )
    expect(ctx).toMatchObject({
      toolError: 'EACCES: permission-denied',
      toolErrorReason: 'C:\\secret 不可读',
    })
  })

  it('leaves the failure reason absent when the host reports none', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-12',
        message: { content: [], source: { kind: 'tool', callId: 'call-12' } },
        error: { name: 'ENOENT', code: 'not-found', reason: '   ' },
      }),
    )
    expect(ctx?.toolError).toBe('ENOENT: not-found')
    expect(ctx?.toolErrorReason).toBeUndefined()
  })

  it('classifies user/message with source and content', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('user/message', { id: 'u1', role: 'user', content: [textBlock('新的需求')], source: { kind: 'user' } }),
    )
    expect(ctx).toMatchObject({ event: 'user/message', source: 'user', content: '新的需求' })
  })

  it('classifies session/title with the new name and source kind', () => {
    const ctx = classifySessionEvent(
      fakeSession('s1'),
      sessionEvent('session/title', { title: '新的会话名', messageSeqs: [1], source: { kind: 'provider', provider: 'x' } }),
    )
    expect(ctx).toMatchObject({ event: 'session/title', sessionName: '新的会话名', source: 'provider' })
  })

  it('session lifecycle contexts carry id, name, and cwd', () => {
    const session = fakeSession('s9', [userMessage(1, '开局第一问')])
    expect(sessionCreatedContext(session)).toMatchObject({
      event: 'session/created',
      sessionId: 's9',
      sessionName: '开局第一问',
      cwd: 'D:\\work\\demo',
    })
    expect(sessionDisposedContext(session)).toMatchObject({ event: 'session/disposed', sessionId: 's9' })
  })
})

describe('turnEndContext usage enrichment', () => {
  it('attaches aggregated usage to turn/end contexts', () => {
    const withUsage = (seq: number, usage: unknown) => ({
      type: 'assistant/message',
      seq,
      time: 1,
      data: {
        turn: 1,
        step: seq,
        message: { id: `a${seq}`, role: 'assistant', content: [textBlock('x')], source: { kind: 'model' } },
        usage,
      },
    }) as never
    const session = fakeSession('s1', [withUsage(1, { inputTokens: 10, outputTokens: 5 })])
    const ctx = turnEndContext(session, 1, 'completed')
    expect(ctx.usageInputTokens).toBe(10)
    expect(ctx.usageOutputTokens).toBe(5)
    expect(ctx.usageCacheReadTokens).toBeUndefined()
  })

  it('leaves usage fields undefined when the turn has none', () => {
    const ctx = turnEndContext(fakeSession('s1'), 1, 'completed')
    expect(ctx.usageInputTokens).toBeUndefined()
    expect(ctx.usageOutputTokens).toBeUndefined()
  })
})

describe('matchFilters', () => {
  const ctx = {
    event: 'tool/call',
    sessionId: 'sess-1',
    sessionName: '修复构建',
    tool: 'pwsh',
    error: 'upstream timeout',
    timestamp: 'T',
  }

  it('passes when match is absent or empty', () => {
    expect(matchFilters(undefined, ctx)).toBe(true)
    expect(matchFilters({}, ctx)).toBe(true)
  })

  it('requires every declared regex to match its field', () => {
    expect(matchFilters({ tool: /^pw/ }, ctx)).toBe(true)
    expect(matchFilters({ tool: /^pw/, sessionName: /构建/ }, ctx)).toBe(true)
    expect(matchFilters({ tool: /^pw/, sessionName: /不存在的名字/ }, ctx)).toBe(false)
  })

  it('rejects when a field is absent from the context', () => {
    expect(matchFilters({ reason: /completed/ }, ctx)).toBe(false)
  })

  it('coerces non-string fields to string for the test', () => {
    const numbered = { event: 'turn/end', turn: 7, timestamp: 'T' }
    expect(matchFilters({ turn: /^7$/ }, numbered)).toBe(true)
  })

  it('rejects non-RegExp patterns defensively', () => {
    expect(matchFilters({ tool: '^pw' as unknown as RegExp }, ctx)).toBe(false)
  })

  it('supports numeric comparison objects on numeric fields', () => {
    const numbered = { event: 'turn/end', turn: 7, durationMs: 15000, timestamp: 'T' }
    expect(matchFilters({ durationMs: { gt: 10000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { gte: 15000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { lt: 20000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { lte: 15000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { eq: 15000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { gt: 20000 } }, numbered)).toBe(false)
    expect(matchFilters({ durationMs: { gt: 10000, lt: 20000 } }, numbered)).toBe(true)
    expect(matchFilters({ durationMs: { gt: 10000, lt: 12000 } }, numbered)).toBe(false)
  })

  it('supports comparison string syntax on numeric fields', () => {
    const numbered = { event: 'tool/result', toolDurationMs: 3500, timestamp: 'T' }
    expect(matchFilters({ toolDurationMs: />3000/ }, numbered)).toBe(true)
    expect(matchFilters({ toolDurationMs: /<=3500/ }, numbered)).toBe(true)
    expect(matchFilters({ toolDurationMs: /=3500/ }, numbered)).toBe(true)
    expect(matchFilters({ toolDurationMs: />4000/ }, numbered)).toBe(false)
    expect(matchFilters({ toolDurationMs: /<1000/ }, numbered)).toBe(false)
  })

  it('never matches comparisons against non-numeric fields', () => {
    const str = { event: 'tool/call', tool: 'pwsh', timestamp: 'T' }
    expect(matchFilters({ tool: />5/ }, str)).toBe(false)
    expect(matchFilters({ tool: { gt: 1 } }, str)).toBe(false)
  })

  it('keeps plain regex semantics for sources without a full comparison shape', () => {
    const str = { event: 'tool/call', tool: 'a>psb', timestamp: 'T' }
    expect(matchFilters({ tool: />ps/ }, str)).toBe(true)
  })

  it('treats an empty comparison object as never matching', () => {
    const numbered = { event: 'turn/end', turn: 7, timestamp: 'T' }
    // Fail closed: `{ turn: {} }` declares no condition at all, so it must not
    // match every event — a typo'd filter silently matching everything is the
    // more dangerous default.
    expect(matchFilters({ turn: {} }, numbered)).toBe(false)
    expect(matchFilters({ turn: {} }, { event: 'turn/end', timestamp: 'T' })).toBe(false)
    // A real operand still matches as before.
    expect(matchFilters({ turn: { gt: 5 } }, numbered)).toBe(true)
    expect(matchFilters({ turn: { gt: 9 } }, numbered)).toBe(false)
  })
})

describe('session event-log compatibility (#101)', () => {
  const titleEvent = (title: string) =>
    ({ type: 'session/title', seq: 1, time: 1, data: { title, messageSeqs: [], source: { kind: 'user' } } }) as never
  const assistantMessage = (seq: number, turn: number, text: string) =>
    ({
      type: 'assistant/message',
      seq,
      time: 1,
      data: {
        turn,
        step: seq,
        message: { id: `a${seq}`, role: 'assistant', content: [textBlock(text)], source: { kind: 'model' } },
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    }) as never

  it('reads the 0.1.5-rc.1 snapshotEvents() API (no legacy events array)', () => {
    const events = [titleEvent('新 API 标题'), assistantMessage(2, 1, 'snapshot 正文')]
    const session = { id: 's1', header: { cwd: 'D:/x' }, snapshotEvents: () => events } as never
    expect(sessionTitle(session)).toBe('新 API 标题')
    expect(turnContent(session, 1)).toBe('snapshot 正文')
    expect(turnUsage(session, 1)).toEqual({ inputTokens: 10, outputTokens: 5 })
  })

  it('prefers ownEvents() for a forked session with an inherited prefix', () => {
    const inherited = [titleEvent('父会话标题'), assistantMessage(1, 1, '父会话正文')]
    const own = [assistantMessage(2, 1, '子会话正文')]
    let snapshotCalls = 0
    let ownCalls = 0
    const session = {
      id: 'sub',
      header: {},
      inheritedEventCount: 2,
      snapshotEvents: () => {
        snapshotCalls += 1
        return [...inherited, ...own]
      },
      ownEvents: () => {
        ownCalls += 1
        return own
      },
    } as never
    expect(turnContent(session, 1)).toBe('子会话正文')
    expect(ownCalls).toBeGreaterThan(0)
    expect(snapshotCalls).toBe(0)
  })

  it('falls back to the legacy events array, then to no log at all', () => {
    expect(sessionTitle(fakeSession('s1', [titleEvent('旧 API 标题')]))).toBe('旧 API 标题')
    const bare = { id: 's2', header: {} } as never
    expect(sessionTitle(bare)).toBeUndefined()
    expect(turnContent(bare, 1)).toBeUndefined()
    expect(turnUsage(bare, 1)).toBeUndefined()
  })

  it('survives a throwing accessor', () => {
    const hostile = {
      id: 's3',
      header: {},
      snapshotEvents: () => {
        throw new Error('boom')
      },
    } as never
    expect(sessionTitle(hostile)).toBeUndefined()
    expect(turnContent(hostile, 1)).toBeUndefined()
    expect(turnUsage(hostile, 1)).toBeUndefined()
  })
})

describe('clearSessionTracking', () => {
  it('drops one session\'s turn, tool and approval pairings, leaving other sessions alone', () => {
    const gone = fakeSession('s-gone')
    const kept = fakeSession('s-kept')

    classifySessionEvent(gone, sessionEvent('turn/start', { turn: 1 }))
    classifySessionEvent(
      gone,
      sessionEvent('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' }),
    )
    classifySessionEvent(gone, sessionEvent('approval/asked', { id: 'a1', toolName: 'pwsh' }))
    classifySessionEvent(kept, sessionEvent('turn/start', { turn: 1 }))

    clearSessionTracking(gone)

    // The disposed session's pairings are gone: no tool name back-fill, no
    // turn duration, no approval tool identity.
    const result = classifySessionEvent(
      gone,
      sessionEvent('tool/result', {
        turn: 1,
        step: 1,
        message: { content: [textBlock('out')], source: { kind: 'tool', callId: 'c1' } },
      }),
    )
    expect(result?.tool).toBeUndefined()
    expect(classifySessionEvent(gone, sessionEvent('turn/end', { turn: 1, reason: { kind: 'completed' } }))?.durationMs)
      .toBeUndefined()
    expect(classifySessionEvent(gone, sessionEvent('approval/decided', { id: 'a1', outcome: 'allowed-once' }))?.tool)
      .toBeUndefined()

    // Another session's pairing state is untouched.
    const keptEnd = classifySessionEvent(kept, sessionEvent('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(keptEnd?.durationMs).toBeTypeOf('number')
  })
})

describe('session log accessor cost', () => {
  /** A session exposing the 0.2 accessor, so log walks can be counted. */
  function spiedSession(id: string, events: unknown[]) {
    const snapshotEvents = vi.fn(() => events)
    return { session: { id, header: { cwd: 'C:/tmp' }, snapshotEvents } as never, snapshotEvents }
  }

  it('resolves the session title once per session', () => {
    const { session, snapshotEvents } = spiedSession('cache-title-1', [userMessage(1, '第一个提示')])
    expect(cachedSessionTitle(session)).toBe('第一个提示')
    expect(snapshotEvents).toHaveBeenCalledTimes(1)
    // Later events reuse the cached name instead of re-walking the log.
    expect(cachedSessionTitle(session)).toBe('第一个提示')
    expect(snapshotEvents).toHaveBeenCalledTimes(1)
  })

  it('caches a missing title too, instead of re-walking every event', () => {
    const { session, snapshotEvents } = spiedSession('cache-title-2', [])
    expect(cachedSessionTitle(session)).toBeUndefined()
    expect(cachedSessionTitle(session)).toBeUndefined()
    expect(snapshotEvents).toHaveBeenCalledTimes(1)
  })

  it('refreshes the cached title from a session/title event and drops it on dispose', () => {
    const events: unknown[] = [userMessage(1, '旧标题')]
    const { session } = spiedSession('cache-title-3', events)
    expect(cachedSessionTitle(session)).toBe('旧标题')

    const renamed = sessionEvent('session/title', { title: '新标题', messageSeqs: [1], source: { kind: 'user' } })
    events.push(renamed)
    classifySessionEvent(session, renamed as never)
    expect(cachedSessionTitle(session)).toBe('新标题')

    // A disposed session's cache is dropped: the next lookup re-reads the log.
    clearSessionTracking(session)
    events.push(sessionEvent('session/title', { title: '最新', messageSeqs: [1], source: { kind: 'user' } }))
    expect(cachedSessionTitle(session)).toBe('最新')
  })

  it('walks the log once per turn for content and usage together', () => {    const events = [
      {
        type: 'assistant/message',
        seq: 2,
        time: 1,
        data: {
          turn: 3,
          message: { role: 'assistant', content: [textBlock('完成')] },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      },
    ]
    const { session, snapshotEvents } = spiedSession('digest-1', events)
    cachedSessionTitle(session) // warm the name cache: one walk
    expect(snapshotEvents).toHaveBeenCalledTimes(1)

    const ctx = turnEndContext(session, 3, { kind: 'completed' } as never)
    expect(ctx.content).toBe('完成')
    expect(ctx.usageInputTokens).toBe(10)
    expect(ctx.usageOutputTokens).toBe(5)
    // Exactly one more walk (the digest), not one per derived fact.
    expect(snapshotEvents).toHaveBeenCalledTimes(2)
  })
})

describe('unpaired tool/result', () => {
  it('recovers the tool name from the session log', () => {
    // The call is in the log but was never classified (plugin applied
    // mid-session / restart between call and result), so the pairing map is
    // empty and only the log can answer.
    const session = fakeSession('unpaired-1', [
      sessionEvent('tool/call', { turn: 2, step: 1, callId: 'call-77', name: 'pwsh', arguments: '{}' }),
    ])
    const ctx = classifySessionEvent(
      session,
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-77',
        message: { content: [textBlock('out')], source: { kind: 'tool', callId: 'call-77' } },
      }),
    )
    expect(ctx).toMatchObject({ event: 'tool/result', tool: 'pwsh', callId: 'call-77' })
    expect(ctx?.toolDurationMs).toBeUndefined()
  })

  it('leaves the name unknown when no call matches', () => {
    const session = fakeSession('unpaired-2', [
      sessionEvent('tool/call', { turn: 2, step: 1, callId: 'other', name: 'pwsh', arguments: '{}' }),
    ])
    const ctx = classifySessionEvent(
      session,
      sessionEvent('tool/result', {
        turn: 2,
        step: 1,
        callId: 'call-78',
        message: { content: [], source: { kind: 'tool', callId: 'call-78' } },
      }),
    )
    expect(ctx?.tool).toBeUndefined()
  })
})

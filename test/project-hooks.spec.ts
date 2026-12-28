import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProjectHooksLoader, parseProjectHooks, PROJECT_HOOKS_RELATIVE_PATH } from '../src/project-hooks.js'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-hooks-project-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeHooksFile(dir: string, content: string): string {
  const file = join(dir, ...PROJECT_HOOKS_RELATIVE_PATH.split('/'))
  mkdirSync(join(dir, '.dsh'), { recursive: true })
  writeFileSync(file, content, 'utf8')
  return file
}

function bumpMtime(file: string, seconds = 5): void {
  const future = new Date(Date.now() + seconds * 1000)
  utimesSync(file, future, future)
}

describe('parseProjectHooks', () => {
  it('accepts a top-level hook array and an object with a hooks array', () => {
    const arrayYaml = '- on: turn/end\n  when: completed\n  run: echo one\n'
    const objectYaml = 'hooks:\n  - on: user/message\n    notify:\n      channel: desktop\n'
    const fromArray = parseProjectHooks(arrayYaml)
    expect(fromArray.hooks).toHaveLength(1)
    expect(fromArray.hooks[0]).toMatchObject({ on: 'turn/end', when: 'completed', run: 'echo one' })
    const fromObject = parseProjectHooks(objectYaml)
    expect(fromObject.hooks[0]).toMatchObject({ on: 'user/message', notify: { channel: 'desktop' } })
    expect(fromObject.matchers[0]('/anywhere')).toBe(true)
  })

  it('treats an empty file as an empty scope', () => {
    expect(parseProjectHooks('').hooks).toEqual([])
    expect(parseProjectHooks('hooks: []\n').hooks).toEqual([])
  })

  it('reuses profile config validation (events, regexes) and enforces run/notify exclusivity', () => {
    expect(() => parseProjectHooks('- on: not/an/event\n  run: x\n')).toThrow()
    expect(() => parseProjectHooks('- on: turn/end\n  match:\n    cwd: "["\n  run: x\n')).toThrow()
    expect(() => parseProjectHooks('- on: turn/end\n  run: x\n  notify:\n    channel: desktop\n')).toThrow(/只能声明 run 或 notify/)
    expect(() => parseProjectHooks('- on: turn/end\n')).toThrow(/只能声明 run 或 notify/)
    expect(() => parseProjectHooks('some: scalar\n')).toThrow(/顶层必须是/)
    expect(() => parseProjectHooks('hooks: [\n')).toThrow(/YAML 解析失败/)
  })

  it('validates hook-level projects globs in project files too', () => {
    expect(() => parseProjectHooks('- on: turn/end\n  run: x\n  projects:\n    - relative/path\n')).toThrow(/绝对路径/)
  })

  it('allows SessionStart inject: true in project files and rejects invalid inject declarations', () => {
    const parsed = parseProjectHooks('- on: SessionStart\n  inject: true\n  run: echo context\n')
    expect(parsed.hooks).toHaveLength(1)
    expect(parsed.hooks[0]).toMatchObject({ on: 'SessionStart', inject: true, run: 'echo context' })
    expect(parseProjectHooks('- on: SessionStart\n  run: echo plain\n').hooks[0]?.inject).toBe(false)

    expect(() => parseProjectHooks('- on: turn/end\n  inject: true\n  run: x\n')).toThrow(/SessionStart/)
    expect(() =>
      parseProjectHooks('- on: SessionStart\n  inject: true\n  notify:\n    channel: desktop\n'),
    ).toThrow(/notify/)
    expect(() =>
      parseProjectHooks('- on: SessionStart\n  inject: true\n  run: x\n  debounceMs: 100\n'),
    ).toThrow(/debounceMs/)
    expect(() => parseProjectHooks('- on: SessionStart\n  inject: yes\n  run: x\n')).toThrow()
  })
})

describe('createProjectHooksLoader', () => {
  it('does nothing when the trust list is empty (default security posture)', () => {
    writeHooksFile(root, '- on: user/message\n  run: echo project\n')
    const loader = createProjectHooksLoader({ trustedRoots: [] })
    expect(loader.load(root).hooks).toEqual([])
    expect(loader.load(root).source).toBeUndefined()
  })

  it('does not load a project file outside the trust list', () => {
    writeHooksFile(root, '- on: user/message\n  run: echo project\n')
    const other = join(root, 'other')
    mkdirSync(other)
    const loader = createProjectHooksLoader({ trustedRoots: [other] })
    const loaded = loader.load(root)
    expect(loaded.hooks).toEqual([])
    expect(loaded.source).toBeUndefined()
  })

  it('loads a trusted project file in document order, with source and matchers', () => {
    const file = writeHooksFile(
      root,
      'hooks:\n  - on: user/message\n    run: echo first\n  - on: turn/end\n    run: echo second\n',
    )
    const loader = createProjectHooksLoader({ trustedRoots: [root] })
    const loaded = loader.load(root)
    expect(loaded.error).toBeUndefined()
    expect(loaded.source).toBe(file)
    expect(loaded.hooks.map((hook) => hook.run)).toEqual(['echo first', 'echo second'])
    expect(loaded.matchers).toHaveLength(2)
    expect(loaded.matchers[0](root)).toBe(true)
  })

  it('returns an empty scope for a missing file and never creates .dsh', () => {
    const loader = createProjectHooksLoader({ trustedRoots: [root] })
    const loaded = loader.load(root)
    expect(loaded.hooks).toEqual([])
    expect(loaded.source).toBeUndefined()
    expect(existsSync(join(root, '.dsh'))).toBe(false)
  })

  it('isolates an invalid project file, warns once per revision, and recovers after a fix', () => {
    const file = writeHooksFile(root, '- on: not/an/event\n  run: echo broken\n')
    const warn = vi.fn()
    const loader = createProjectHooksLoader({ trustedRoots: [root], warn })

    const first = loader.load(root)
    expect(first.hooks).toEqual([])
    expect(first.error).toMatch(/校验失败|事件/)
    expect(warn).toHaveBeenCalledTimes(1)
    // Same revision: cached, no re-parse and no repeated warning.
    expect(loader.load(root).hooks).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(file.endsWith(join('.dsh', 'hooks.yml'))).toBe(true)

    // Editing the file makes the next load pick up the fixed hooks.
    const fixed = '- on: user/message\n  run: echo fixed\n'
    writeFileSync(file, fixed, 'utf8')
    bumpMtime(file)
    const recovered = loader.load(root)
    expect(recovered.error).toBeUndefined()
    expect(recovered.hooks.map((hook) => hook.run)).toEqual(['echo fixed'])

    // Breaking it again at a new revision warns once for that revision.
    writeFileSync(file, '- on: turn/end\n  run: x\n  notify:\n    channel: desktop\n', 'utf8')
    bumpMtime(file, 10)
    expect(loader.load(root).hooks).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('rejects a malformed trust list at construction', () => {
    expect(() => createProjectHooksLoader({ trustedRoots: ['relative/*'] })).toThrow(/绝对路径/)
  })
})

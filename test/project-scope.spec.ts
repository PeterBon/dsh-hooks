import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { compileHookProjectMatchers, compileProjectMatcher, normalizeProjectPath } from '../src/project-scope.js'
import type { HookSpec } from '../src/config.js'

describe('normalizeProjectPath', () => {
  it('normalizes separators and trailing slashes', () => {
    expect(normalizeProjectPath('/tmp/foo/')).toBe('/tmp/foo')
    expect(normalizeProjectPath('\\tmp\\foo\\')).toBe(normalizeProjectPath('/tmp/foo'))
  })

  it('expands the home shorthand', () => {
    expect(normalizeProjectPath('~/work/repo')).toBe(normalizeProjectPath(join(homedir(), 'work', 'repo')))
    expect(normalizeProjectPath('~')).toBe(normalizeProjectPath(homedir()))
  })
})

describe('compileProjectMatcher', () => {
  it('matches a plain directory and its descendants, but not sibling prefixes', () => {
    const matches = compileProjectMatcher(['/home/me/repo'])
    expect(matches('/home/me/repo')).toBe(true)
    expect(matches('/home/me/repo/src/deep')).toBe(true)
    expect(matches('/home/me/repo-other')).toBe(false)
    expect(matches(undefined)).toBe(false)
    expect(matches('')).toBe(false)
  })

  it('matches glob patterns against the full cwd', () => {
    const single = compileProjectMatcher(['/home/me/repos/*'])
    expect(single('/home/me/repos/alpha')).toBe(true)
    expect(single('/home/me/repos/alpha/sub')).toBe(false)
    expect(single('/home/me/repos')).toBe(false)

    const deep = compileProjectMatcher(['/home/me/repos/**'])
    expect(deep('/home/me/repos/alpha')).toBe(true)
    expect(deep('/home/me/repos/alpha/sub')).toBe(true)

    const braced = compileProjectMatcher(['/home/me/{a,b}/**'])
    expect(braced('/home/me/a')).toBe(true)
    expect(braced('/home/me/b/x')).toBe(true)
    expect(braced('/home/me/c')).toBe(false)
  })

  it('supports tilde patterns and an empty pattern list matches nothing', () => {
    const home = compileProjectMatcher(['~/projects'])
    expect(home(join(homedir(), 'projects', 'repo'))).toBe(true)
    expect(home('/elsewhere')).toBe(false)
    expect(compileProjectMatcher([])('/anywhere')).toBe(false)
  })

  it('accepts Windows-style separators and drive paths', () => {
    const matches = compileProjectMatcher(['C:\\Work\\Repo\\'])
    const cwd = process.platform === 'win32' ? 'c:/work/repo/sub' : 'C:/Work/Repo/sub'
    expect(matches(cwd)).toBe(true)
    expect(matches('D:/Work/Repo')).toBe(false)
  })

  it('fails loudly on malformed or relative patterns', () => {
    for (const bad of ['', '   ', 'relative/repo', '*.repo', '/tmp/[abc', '/tmp/{a,b', '/tmp/a]', '/tmp/a}', '/tmp/bad\u0000path']) {
      expect(() => compileProjectMatcher([bad]), JSON.stringify(bad)).toThrow()
    }
  })
})

describe('compileHookProjectMatchers', () => {
  const hook = (projects?: string[]): HookSpec => ({ on: 'turn/end', run: 'x', ...(projects === undefined ? {} : { projects }) })

  it('treats an absent projects field as matching every project', () => {
    const [match] = compileHookProjectMatchers([hook()])
    expect(match('/anywhere')).toBe(true)
    expect(match(undefined)).toBe(true)
  })

  it('compiles per-hook projects globs', () => {
    const [match] = compileHookProjectMatchers([hook(['/work/a', '/work/b/**'])])
    expect(match('/work/a')).toBe(true)
    expect(match('/work/a/sub')).toBe(true)
    expect(match('/work/b')).toBe(true)
    expect(match('/work/c')).toBe(false)
  })

  it('rejects an explicit empty array and names the offending hook', () => {
    expect(() => compileHookProjectMatchers([hook(), hook([])])).toThrow(/hook #2.*projects/)
    expect(() => compileHookProjectMatchers([hook(), hook(['relative'])])).toThrow(/hook #2.*绝对路径/)
  })
})

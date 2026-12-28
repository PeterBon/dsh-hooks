/**
 * Trusted project-scoped hook config loader.
 *
 * A project may ship `<workspace>/.dsh/hooks.yml` (top-level hook array, or
 * `{ hooks: [...] }`). Because a project file can execute commands, it is only
 * read when the session cwd matches the profile's explicit `projectHooks`
 * trust list. The file is never created by the plugin; a missing file is an
 * empty scope, and a broken file disables only that project's hooks — profile
 * hooks keep running.
 */
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import YAML from 'yaml'
import { Config, type HookSpec, validateHookInject } from './config.js'
import { compileHookProjectMatchers, compileProjectMatcher } from './project-scope.js'

export const PROJECT_HOOKS_RELATIVE_PATH = '.dsh/hooks.yml'

export interface LoadedProjectHooks {
  hooks: readonly HookSpec[]
  /** Per-hook matcher for the hook's own optional `projects` field. */
  matchers: ReadonlyArray<(cwd: string | undefined) => boolean>
  /** Absolute path of the project file, when one was found. */
  source?: string
  /** Validation/read error for an unusable file; `hooks` is empty in that case. */
  error?: string
}

export interface ProjectHooksLoaderOptions {
  trustedRoots: readonly string[]
  warn?: (message: string) => void
}

export interface ProjectHooksLoader {
  load(cwd: string | undefined): LoadedProjectHooks
}

const EMPTY_MATCHERS: ReadonlyArray<(cwd: string | undefined) => boolean> = []
const EMPTY: LoadedProjectHooks = { hooks: [], matchers: EMPTY_MATCHERS }

interface CacheEntry extends LoadedProjectHooks {
  stamp: string
}

/** Parse and validate one project hooks file (exported for tests). */
export function parseProjectHooks(text: string): {
  hooks: HookSpec[]
  matchers: Array<(cwd: string | undefined) => boolean>
} {
  let raw: unknown
  try {
    raw = YAML.parse(text)
  } catch (error) {
    throw new Error(`YAML 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  let rawHooks: unknown
  if (raw === null || raw === undefined) {
    rawHooks = []
  } else if (Array.isArray(raw)) {
    rawHooks = raw
  } else if (typeof raw === 'object' && Array.isArray((raw as { hooks?: unknown }).hooks)) {
    rawHooks = (raw as { hooks: unknown[] }).hooks
  } else {
    throw new Error('顶层必须是 hook 数组，或含 hooks 数组的对象')
  }
  let hooks: HookSpec[]
  try {
    hooks = Config({ hooks: rawHooks as HookSpec[] }).hooks ?? []
  } catch (error) {
    throw new Error(`hook 配置校验失败：${error instanceof Error ? error.message : String(error)}`)
  }
  hooks.forEach((hook, index) => {
    const hasRun = hook.run !== undefined && hook.run !== ''
    const hasNotify = hook.notify !== undefined && hook.notify !== null
    if (hasRun === hasNotify) {
      throw new Error(`hook #${index + 1} 必须且只能声明 run 或 notify 之一`)
    }
    const injectError = validateHookInject(hook, `hook #${index + 1}`)
    if (injectError !== null) throw new Error(injectError)
  })
  return { hooks, matchers: compileHookProjectMatchers(hooks, 'project hooks') }
}

/**
 * Create a cached loader bound to one profile's trust list. Constructing it
 * validates the trust patterns (bad patterns throw at plugin apply).
 */
export function createProjectHooksLoader(options: ProjectHooksLoaderOptions): ProjectHooksLoader {
  const trustedRoots = options.trustedRoots ?? []
  if (trustedRoots.length === 0) return { load: () => EMPTY }
  const trusted = compileProjectMatcher(trustedRoots, 'projectHooks')
  const warn = options.warn ?? (() => {})
  const cache = new Map<string, CacheEntry>()
  const warned = new Map<string, string>()

  const report = (file: string, stamp: string, entry: CacheEntry): CacheEntry => {
    cache.set(file, entry)
    if (warned.get(file) !== stamp) {
      warned.set(file, stamp)
      warn(`[dsh-hooks] 忽略无效的项目 hooks 文件 ${file}：${entry.error ?? '未知错误'}`)
    }
    return entry
  }

  return {
    load(rawCwd) {
      if (rawCwd === undefined || rawCwd.trim() === '') return EMPTY
      if (!trusted(rawCwd)) return EMPTY
      const root = resolve(rawCwd)
      const file = join(root, ...PROJECT_HOOKS_RELATIVE_PATH.split('/'))
      let stat: ReturnType<typeof statSync>
      try {
        stat = statSync(file)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          cache.delete(file)
          return EMPTY
        }
        const stamp = `stat-error:${code ?? 'unknown'}`
        const cached = cache.get(file)
        if (cached !== undefined && cached.stamp === stamp) return cached
        return report(file, stamp, {
          hooks: [],
          matchers: EMPTY_MATCHERS,
          source: file,
          error: `无法读取项目 hooks 文件（${code ?? 'unknown'}）`,
          stamp,
        })
      }
      if (!stat.isFile()) return EMPTY
      const stamp = `${stat.mtimeMs}:${stat.size}`
      const cached = cache.get(file)
      if (cached !== undefined && cached.stamp === stamp) return cached
      try {
        const parsed = parseProjectHooks(readFileSync(file, 'utf8'))
        const entry: CacheEntry = { ...parsed, source: file, stamp }
        cache.set(file, entry)
        warned.delete(file)
        return entry
      } catch (error) {
        return report(file, stamp, {
          hooks: [],
          matchers: EMPTY_MATCHERS,
          source: file,
          error: error instanceof Error ? error.message : String(error),
          stamp,
        })
      }
    },
  }
}

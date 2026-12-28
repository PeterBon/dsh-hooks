/**
 * Patch-file plumbing for the settings-panel hook editor and the Feishu
 * disconnect flow: read a profile's cordis.patch.yml, replace the dsh-hooks
 * block's hooks while keeping every other entry (and other dsh-hooks
 * config, e.g. `history`) untouched, and write back with a timestamped
 * backup. The profile layer is hot-reloaded by the harness's patch watcher,
 * so a save applies without a restart.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import YAML from 'yaml'
import { HOOK_EVENTS, TURN_END_REASONS, validateHookInject } from './config.js'
import { compileProjectMatcher } from './project-scope.js'

/** Wire shape for one hook as the settings panel sends it (string regexes). */
export interface HookWireSpec {
  on: string
  when?: string
  match?: Record<string, string>
  projects?: string[]
  run?: string
  inject?: boolean
  notify?: { channel: 'webhook' | 'desktop' | 'feishu'; url?: string; slack?: boolean } | null
  input?: 'env' | 'stdin'
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  enabled?: boolean
  cwd?: 'session' | string
  maxConcurrent?: number
  debounceMs?: number
}

/** Parse a patch list; throws a user-facing error on malformed YAML. */
export function parsePatchText(text: string): unknown[] {
  let entries: unknown
  try {
    entries = YAML.parse(text || '[]\n')
  } catch {
    throw new Error('cordis.patch.yml 解析失败，请先修复该文件')
  }
  if (!Array.isArray(entries)) throw new Error('cordis.patch.yml 顶层必须是 YAML 数组')
  return entries
}

/**
 * Validate the wire hooks before they ever touch a file. Returns a
 * user-facing error message, or null when every hook is valid.
 */
export function validateHookWire(hooks: HookWireSpec[]): string | null {
  for (const [i, hook] of hooks.entries()) {
    const label = `hook #${i + 1}`
    if (!HOOK_EVENTS.includes(hook.on as (typeof HOOK_EVENTS)[number])) {
      return `${label}：无效事件 ${hook.on}`
    }
    if (hook.when !== undefined && !TURN_END_REASONS.includes(hook.when as (typeof TURN_END_REASONS)[number])) {
      return `${label}：无效 when 原因 ${hook.when}`
    }
    if (hook.match !== undefined) {
      for (const [field, pattern] of Object.entries(hook.match)) {
        if (field === '') return `${label}：match 字段名不能为空`
        try {
          new RegExp(pattern)
        } catch (error) {
          return `${label}：match.${field} 正则无效（${error instanceof Error ? error.message : String(error)}）`
        }
      }
    }
    const hasRun = typeof hook.run === 'string' && hook.run.trim() !== ''
    const hasNotify = hook.notify !== undefined && hook.notify !== null
    if (hasRun === hasNotify) {
      return `${label}：run 与 notify 必须且只能声明一个`
    }
    const injectError = validateHookInject(hook, label)
    if (injectError !== null) return injectError
    if (hasNotify && !['webhook', 'desktop', 'feishu'].includes(hook.notify!.channel)) {
      return `${label}：无效通知渠道 ${hook.notify!.channel}`
    }
    for (const key of ['timeoutMs', 'retries', 'retryDelayMs', 'maxConcurrent', 'debounceMs'] as const) {
      const value = hook[key]
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
        return `${label}：${key} 必须是非负数字`
      }
    }
    if (hook.cwd !== undefined && hook.cwd !== '' && hook.cwd !== 'session' && !isAbsolute(hook.cwd)) {
      return `${label}：cwd 必须是 session 或绝对路径（收到 ${hook.cwd}）`
    }
    if (hook.projects !== undefined) {
      if (!Array.isArray(hook.projects) || hook.projects.length === 0) {
        return `${label}：projects 必须是非空路径数组（不写 = 适用于所有项目）`
      }
      try {
        compileProjectMatcher(hook.projects, `${label} projects`)
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
  }
  return null
}

/**
 * Replace the dsh-hooks block's hooks in a patch list. Other entries and
 * other config of the dsh-hooks entry (e.g. `history`) stay untouched; a
 * missing dsh-hooks entry is appended.
 */
export function patchTextWithHooks(existingText: string, hooks: HookWireSpec[]): string {
  const entries = parsePatchText(existingText)
  let found = false
  for (const entry of entries) {
    if (entry !== null && typeof entry === 'object' && (entry as { id?: unknown }).id === 'dsh-hooks') {
      const target = entry as { name?: unknown; config?: Record<string, unknown> }
      target.name = 'dsh-hooks'
      target.config = { ...(target.config ?? {}), hooks }
      found = true
      break
    }
  }
  if (!found) entries.push({ id: 'dsh-hooks', name: 'dsh-hooks', config: { hooks } })
  return YAML.stringify(entries)
}

/** Timestamped backup path for a patch file. */
export function backupPathFor(patchFile: string, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${patchFile}.bak-${stamp}`
}

export interface WriteHooksResult {
  patchFile: string
  backupPath: string
  hookCount: number
}

/**
 * Validate and persist the hook list into a profile's cordis.patch.yml.
 * The previous content is backed up beside the file first.
 */
export function writeHooksConfig(patchFile: string, hooks: HookWireSpec[]): WriteHooksResult {
  const invalid = validateHookWire(hooks)
  if (invalid !== null) throw new Error(invalid)
  const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : '[]\n'
  const backupPath = backupPathFor(patchFile)
  writeFileSync(backupPath, existing, 'utf8')
  writeFileSync(patchFile, patchTextWithHooks(existing, hooks), 'utf8')
  return { patchFile, backupPath, hookCount: hooks.length }
}

/**
 * Drop every hook whose `run` references the given script (the legacy
 * notify-feishu.mjs copy). Other entries and config stay untouched.
 */
export function removeScriptHooks(patchFile: string, scriptMarker: string): void {
  filterDshHooks(patchFile, (hook) => !(typeof hook.run === 'string' && hook.run.includes(scriptMarker)))
}

/**
 * Drop every Feishu notification hook, in both shapes it has ever been written:
 * the legacy `run: node …/notify-feishu.mjs` form and the built-in
 * `notify: { channel: 'feishu' }` form the setup writes today. Used by the
 * disconnect flow, which must not leave a hook behind that keeps posting to a
 * deleted app.
 */
export function removeFeishuHooks(patchFile: string): void {
  filterDshHooks(
    patchFile,
    (hook) => !(typeof hook.run === 'string' && hook.run.includes('notify-feishu.mjs')) && hook.notify?.channel !== 'feishu',
  )
}

/**
 * Rewrite the dsh-hooks entry's hook list with only the hooks `keep` accepts;
 * writes a backup first and leaves everything else in the file untouched.
 */
function filterDshHooks(patchFile: string, keep: (hook: HookWireSpec) => boolean): void {
  if (!existsSync(patchFile)) return
  const existing = readFileSync(patchFile, 'utf8')
  const entries = parsePatchText(existing)
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object' || (entry as { id?: unknown }).id !== 'dsh-hooks') continue
    const config = (entry as { config?: { hooks?: HookWireSpec[] } }).config
    const hooks = Array.isArray(config?.hooks) ? config.hooks : []
    const kept = hooks.filter(keep)
    if (kept.length !== hooks.length) {
      config!.hooks = kept
      const backupPath = backupPathFor(patchFile)
      writeFileSync(backupPath, existing, 'utf8')
      writeFileSync(patchFile, YAML.stringify(entries), 'utf8')
    }
    break
  }
}

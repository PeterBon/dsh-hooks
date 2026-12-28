import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const binPath = fileURLToPath(new URL('../bin/dsh-hooks.mjs', import.meta.url))

function runHelp(entry: string) {
  return spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8' })
}

describe('bin/dsh-hooks.mjs direct-run detection', () => {
  it('prints usage when invoked directly', () => {
    const result = runHelp(binPath)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('用法:')
  })

  // POSIX npm installs expose the CLI through a `.bin/dsh-hooks` symlink;
  // argv[1] is then the link while import.meta.url is the real module path.
  it.skipIf(process.platform === 'win32')('runs when invoked through a symlink (npm .bin)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-hooks-bin-'))
    try {
      const link = join(dir, 'dsh-hooks')
      symlinkSync(binPath, link)
      const result = runHelp(link)
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('用法:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DSH_HOOKS_LOCALE_NS, dshHooksEn, dshHooksZh, type DshHooksTranslate } from '../src/client/i18n.ts'
import { HooksSettingsCard } from '../src/client/settings-card.tsx'

// Vitest transforms the TSX card with the classic JSX runtime in this repo's
// test config; expose React for that helper so SSR rendering can run.
;(globalThis as typeof globalThis & { React?: typeof React }).React = React

// Han characters plus CJK/full-width punctuation.
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

function readClientSource(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/client/${name}`, import.meta.url)), 'utf8')
}

/** Minimal stand-in for the DSH locale runtime's `t(key, params)` interpolation. */
function translator(dict: Record<string, string>): DshHooksTranslate {
  return ((key: string, params?: Record<string, unknown>) => {
    const template = dict[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match))
  }) as DshHooksTranslate
}

describe('dsh-hooks settings locales', () => {
  it('registers under the dshHooks namespace', () => {
    expect(DSH_HOOKS_LOCALE_NS).toBe('dshHooks')
  })

  it('ships complete zh/en dictionaries with identical keys and non-empty copy', () => {
    const zhKeys = Object.keys(dshHooksZh).sort()
    const enKeys = Object.keys(dshHooksEn).sort()
    expect(enKeys).toEqual(zhKeys)
    expect(zhKeys.length).toBeGreaterThan(150)
    for (const key of zhKeys) {
      expect((dshHooksZh as Record<string, string>)[key].trim(), key).not.toBe('')
      expect((dshHooksEn as Record<string, string>)[key].trim(), key).not.toBe('')
    }
  })

  it('keeps English copy free of Chinese characters', () => {
    for (const [key, value] of Object.entries(dshHooksEn)) {
      expect(value, key).not.toMatch(CJK)
    }
  })

  it('preserves named placeholders between zh and en', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const key of Object.keys(dshHooksZh) as Array<keyof typeof dshHooksZh>) {
      expect(placeholders(dshHooksEn[key]), key).toEqual(placeholders(dshHooksZh[key]))
    }
  })

  it('leaves no hardcoded Chinese in the client component/api/registration sources', () => {
    for (const file of ['settings-card.tsx', 'api.ts', 'index.ts']) {
      expect(readClientSource(file), file).not.toMatch(CJK)
    }
  })

  it('only references dictionary keys from t() calls in the settings card', () => {
    const source = readClientSource('settings-card.tsx')
    const keys = new Set<string>(Object.keys(dshHooksZh))
    const calls = [...source.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1])
    expect(calls.length).toBeGreaterThan(50)
    for (const key of calls) expect(keys.has(key), key).toBe(true)
  })

  it('renders the settings card entirely in English with the English locale', () => {
    const html = renderToStaticMarkup(createElement(HooksSettingsCard, { t: translator(dshHooksEn as Record<string, string>) }))
    for (const text of [
      'Current hooks',
      'Feishu notifications',
      'Manual test',
      'Notification channel test',
      'Execution history',
      'Loading…',
      'Profile (write target)',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).not.toMatch(CJK)
  })

  it('renders the settings card in Chinese with the Chinese locale', () => {
    const html = renderToStaticMarkup(createElement(HooksSettingsCard, { t: translator(dshHooksZh as Record<string, string>) }))
    for (const text of ['当前 hooks', '飞书通知', '手动测试', '通知渠道测试', '执行历史', '正在读取飞书连接状态…']) {
      expect(html).toContain(text)
    }
  })
})

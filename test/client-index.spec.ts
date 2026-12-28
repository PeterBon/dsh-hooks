import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context as ClientContext } from '@deepseek-ai/cordis'

const styleNodes: Array<{ id: string; textContent: string }> = []

function stubDocument() {
  vi.stubGlobal('document', {
    getElementById: (id: string) => styleNodes.find((node) => node.id === id) ?? null,
    createElement: () => {
      const node = { id: '', textContent: '', remove: () => {} }
      styleNodes.push(node)
      return node
    },
    head: { appendChild: () => {} },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  styleNodes.length = 0
})

describe('client entry locale wiring', () => {
  it('injects locale, registers zh/en dictionaries, and registers the slot with a localized label', async () => {
    stubDocument()
    vi.resetModules()
    const { apply, inject } = await import('../src/client/index.ts')
    const { HooksSettingsCard } = await import('../src/client/settings-card.tsx')
    const { DSH_HOOKS_LOCALE_NS, dshHooksEn, dshHooksZh } = await import('../src/client/i18n.ts')

    expect(inject).toEqual(['slots', 'locale'])

    const registeredDicts: Array<{ ns: string; locale: string; dict: Record<string, string> }> = []
    const registeredSlots: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const cleanups: Array<() => void> = []
    const ctx = {
      locale: {
        register: (ns: string, locale: string, dict: Record<string, string>) => {
          registeredDicts.push({ ns, locale, dict })
          return () => {}
        },
        bind: (ns: string) => (key: string) => `${ns}:${key}`,
      },
      slots: {
        inject: (_name: string, callback: () => () => void) => {
          callback()
          return () => {}
        },
        register: (options: Record<string, unknown>, component: unknown) => {
          registeredSlots.push({ options, component })
          return () => {}
        },
      },
      effect: (fn: () => unknown) => {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
      },
    }

    apply(ctx as unknown as ClientContext)

    expect(registeredDicts.map(({ ns, locale }) => `${ns}:${locale}`)).toEqual([
      `${DSH_HOOKS_LOCALE_NS}:zh`,
      `${DSH_HOOKS_LOCALE_NS}:en`,
    ])
    expect(registeredDicts[0].dict).toBe(dshHooksZh)
    expect(registeredDicts[1].dict).toBe(dshHooksEn)

    expect(registeredSlots).toHaveLength(1)
    expect(registeredSlots[0].component).toBe(HooksSettingsCard)
    expect(registeredSlots[0].options).toMatchObject({
      name: 'settings.section',
      id: 'dsh-hooks',
      order: 100,
      locale: DSH_HOOKS_LOCALE_NS,
    })
    const label = registeredSlots[0].options.label as () => string
    expect(label()).toBe(`${DSH_HOOKS_LOCALE_NS}:nav.label`)

    for (const cleanup of cleanups) cleanup()
  })
})

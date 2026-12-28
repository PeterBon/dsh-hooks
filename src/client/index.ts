/**
 * dsh-hooks — browser half: a top-level settings section named
 * "Hooks" (`settings.section` slot, declared by the settings domain) — sits
 * beside General / Plugins in the settings navigation. The section shows the
 * plugin's status, the execution-history timeline, and a manual event
 * tester, all served by the host half's /dsh-hooks/* routes.
 *
 * Failure policy matches the task-board precedent: registration problems are
 * logged, never thrown — a plugin apply that throws fails the whole web
 * shell boot.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: the renderer owns the browser-side slot registry and declares
// `ctx.slots` on the cordis Context (dsh 0.2 removed the dsh-client-runtime
// package that used to carry that declaration).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls `ctx.locale` into this program (DSH client locale runtime).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { HooksSettingsCard } from './settings-card.tsx'
import { DSH_HOOKS_LOCALE_NS, dshHooksEn, dshHooksZh } from './i18n.ts'
import cardCss from './settings-card.module.css?inline'

export const name = 'dsh-hooks'

/** Required services: the slot registry must be up before this plugin applies. */
export const inject = ['slots', 'locale'] as const

const STYLE_ID = 'dsh-hooks-ui-style'

/** Single-application guard: first apply wins; later calls become no-ops. */
let applied = false

export function apply(ctx: ClientContext): void {
  if (typeof document === 'undefined') return
  if (applied) return
  applied = true

  injectCardStyle()

  // Register the card's dictionaries before the slot renders so `t` resolves
  // from the first frame; switching language later re-renders via the seat.
  try {
    ctx.effect(() => {
      const disposeZh = ctx.locale.register(DSH_HOOKS_LOCALE_NS, 'zh', dshHooksZh)
      const disposeEn = ctx.locale.register(DSH_HOOKS_LOCALE_NS, 'en', dshHooksEn)
      return () => {
        disposeZh()
        disposeEn()
      }
    }, 'dsh-hooks-ui: dictionaries')
  } catch (error) {
    console.error('[dsh-hooks-ui] locale registration failed:', error)
  }

  try {
    const t = ctx.locale.bind(DSH_HOOKS_LOCALE_NS)
    ctx.slots.inject('settings.section', () => {
      const unregister = ctx.slots.register(
        {
          name: 'settings.section',
          id: 'dsh-hooks',
          order: 100,
          // Re-read on every projection so the navigation label follows the
          // active locale without re-registration.
          label: () => t('nav.label'),
          locale: DSH_HOOKS_LOCALE_NS,
        },
        HooksSettingsCard,
      )
      return () => {
        unregister()
      }
    })
  } catch (error) {
    console.error('[dsh-hooks-ui] slot registration failed:', error)
  }

  ctx.effect(() => () => {
    applied = false
    document.getElementById(STYLE_ID)?.remove()
  }, 'dsh-hooks-ui: card')
}

/** Inject the card stylesheet once (bundled as a string via .css?inline). */
function injectCardStyle(): void {
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = cardCss
  document.head.appendChild(style)
}

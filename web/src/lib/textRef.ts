import type { TFunction } from 'i18next'

/**
 * A translation key and its parameters. The Overview models return these
 * instead of translated strings, so they hold no UI copy and stay testable
 * without i18n. A parameter may itself be a TextRef (a range name inside a
 * delta sentence, an outcome word inside the live idle line); resolveText
 * translates those first.
 *
 * Plural keys get the raw number as `count` and the formatted figure as
 * `value` (design brief R-ENC-1, R-COPY-2), so "1 requests" cannot recur.
 */
export interface TextRef {
  key: string
  params?: Record<string, string | number | TextRef>
}

/** A literal, locale-neutral string (a formatted number) or a key to translate. */
export type Text = string | TextRef

export function isTextRef(text: Text | null | undefined): text is TextRef {
  return typeof text === 'object' && text !== null
}

/** Translates a Text, resolving nested TextRef parameters first. */
export function resolveText(text: Text, t: TFunction): string {
  if (typeof text === 'string') return text
  const params: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(text.params ?? {})) {
    params[name] = typeof value === 'object' ? resolveText(value, t) : value
  }
  return t(text.key, params)
}

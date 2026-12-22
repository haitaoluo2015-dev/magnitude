import { useSyncExternalStore } from "react"
import { getResolvedLanguage, subscribeLanguage } from "./language-store"
import { zhCN } from "./zh-CN"

export { getResolvedLanguage, initializeLanguage, resolveLanguage, setLanguagePreference, useLanguagePreference, useResolvedLanguage } from "./language-store"
export type { LanguagePreference, ResolvedLanguage } from "./language-store"

export type TranslationParams = Record<string, string | number>

const interpolate = (template: string, params: TranslationParams | undefined): string =>
  params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)

const currentMessage = (message: string): string =>
  getResolvedLanguage() === "zh-CN" ? zhCN[message] ?? message : message

/** Translate an English source message; callers that need live updates use `useT` in their component. */
export const translate = (message: string, params?: TranslationParams): string =>
  interpolate(currentMessage(message), params)

/** Alias for use outside React, or inside components that already subscribe with `useT`. */
export const t = translate

/** Subscribes the component to language changes and returns the translator. */
export const useT = (): typeof translate => {
  useSyncExternalStore(subscribeLanguage, getResolvedLanguage, () => "en")
  return translate
}

/** BCP 47 locale for Intl formatting, following the interface language rather than the OS. */
export const intlLocale = (): string => getResolvedLanguage() === "zh-CN" ? "zh-CN" : "en-US"

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
export const formatDateTime = (value: Date | number, options?: Intl.DateTimeFormatOptions): string => {
  const locale = intlLocale()
  const key = `${locale}|${JSON.stringify(options ?? {})}`
  let formatter = dateTimeFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateTimeFormatters.set(key, formatter)
  }
  return formatter.format(value)
}

const numberFormatters = new Map<string, Intl.NumberFormat>()
export const formatNumber = (value: number, options?: Intl.NumberFormatOptions): string => {
  const locale = intlLocale()
  const key = `${locale}|${JSON.stringify(options ?? {})}`
  let formatter = numberFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormatters.set(key, formatter)
  }
  return formatter.format(value)
}

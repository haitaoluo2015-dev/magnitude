import { LanguagePreference as LanguagePreferenceSchema } from "@magnitudedev/sdk/desktop-host"
export { LanguagePreferenceSchema }
import { useSyncExternalStore } from "react"

export type LanguagePreference = typeof LanguagePreferenceSchema.Type
export type ResolvedLanguage = Exclude<LanguagePreference, "system">

const listeners = new Set<() => void>()
let preference: LanguagePreference = "system"
let resolved: ResolvedLanguage = "en"

const detectSystemLanguage = (): ResolvedLanguage => {
  if (typeof navigator === "undefined") return "en"
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language]
  return languages.some(tag => /^zh\b/i.test(tag)) ? "zh-CN" : "en"
}

export const resolveLanguage = (value: LanguagePreference): ResolvedLanguage =>
  value === "system" ? detectSystemLanguage() : value

const applyLanguage = (): void => {
  resolved = resolveLanguage(preference)
  if (typeof document !== "undefined") document.documentElement.lang = resolved
}

export const initializeLanguage = (initial: LanguagePreference = "system"): void => {
  preference = initial
  applyLanguage()
}

export const setLanguagePreference = (next: LanguagePreference): void => {
  if (preference === next) return
  preference = next
  applyLanguage()
  listeners.forEach(listener => listener())
}

export const getLanguagePreference = (): LanguagePreference => preference

export const getResolvedLanguage = (): ResolvedLanguage => resolved

export const subscribeLanguage = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useLanguagePreference = (): LanguagePreference =>
  useSyncExternalStore(subscribeLanguage, getLanguagePreference, () => "system")

export const useResolvedLanguage = (): ResolvedLanguage =>
  useSyncExternalStore(subscribeLanguage, getResolvedLanguage, () => "en")

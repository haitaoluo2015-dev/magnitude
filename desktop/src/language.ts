import type { LanguagePreference } from "@magnitudedev/sdk/desktop-host"

export type DesktopLanguage = "en" | "zh-CN"

export const resolveDesktopLanguage = (preference: LanguagePreference, systemLocale: string): DesktopLanguage =>
  preference === "system" ? (systemLocale.toLowerCase().startsWith("zh") ? "zh-CN" : "en") : preference

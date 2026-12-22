import type { MenuItemConstructorOptions } from "electron"
import type { Page } from "./desktop-rpc"
import type { DesktopLanguage } from "./language"
import { desktopMessages } from "./messages"

export const buildApplicationMenu = (platform: NodeJS.Platform, actions: {
  readonly open: (page: Page) => void
  readonly quit: () => void
  readonly commandLine?: { readonly install: () => void; readonly remove: () => void }
}, language: DesktopLanguage = "en"): MenuItemConstructorOptions[] => {
  const text = desktopMessages[language]
  const quit = { label: text.quit, accelerator: "CmdOrCtrl+Q", click: actions.quit }
  return [
    platform === "darwin"
      ? { label: "Magnitude", submenu: [
        { label: text.about, role: "about" }, { type: "separator" },
        { label: text.settingsEllipsis, accelerator: "CmdOrCtrl+,", click: () => actions.open("settings") },
        ...(actions.commandLine ? [{ label: text.commandLineTool, submenu: [
          { label: text.installCommand, click: actions.commandLine.install },
          { label: text.removeCommand, click: actions.commandLine.remove },
        ] }] : []),
        { type: "separator" }, quit,
      ] }
      : { label: text.file, submenu: [quit] },
    { label: text.edit, submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: text.view, submenu: [
      { label: text.models, click: () => actions.open("models") },
      { label: text.chat, click: () => actions.open("chat") },
      { label: text.connections, click: () => actions.open("connections") },
      { label: text.usage, click: () => actions.open("usage") },
      { label: text.settings, click: () => actions.open("settings") },
    ] },
    { label: text.window, submenu: [{ role: "minimize" }, { role: "close" }] },
  ]
}

export interface ContextMenuInput {
  readonly isEditable: boolean
  readonly selectionText: string
  readonly linkURL: string
  readonly misspelledWord: string
  readonly dictionarySuggestions: ReadonlyArray<string>
  readonly editFlags: {
    readonly canUndo: boolean
    readonly canRedo: boolean
    readonly canCut: boolean
    readonly canCopy: boolean
    readonly canPaste: boolean
    readonly canSelectAll: boolean
  }
  readonly hasClipboardImage?: boolean
}

export const buildContextMenu = (params: ContextMenuInput, actions: {
  readonly replaceMisspelling: (word: string) => void
  readonly addToDictionary: (word: string) => void
  readonly copyText: (text: string) => void
}, language: DesktopLanguage = "en"): MenuItemConstructorOptions[] => {
  const text = desktopMessages[language]
  const items: MenuItemConstructorOptions[] = []
  if (params.isEditable) {
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions) {
        items.push({ label: suggestion, click: () => actions.replaceMisspelling(suggestion) })
      }
      if (params.dictionarySuggestions.length > 0) items.push({ type: "separator" })
      items.push({ label: text.addToDictionary, click: () => actions.addToDictionary(params.misspelledWord) })
      items.push({ type: "separator" })
    }
    items.push(
      { role: "undo", enabled: params.editFlags.canUndo },
      { role: "redo", enabled: params.editFlags.canRedo },
      { type: "separator" },
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste || Boolean(params.hasClipboardImage) },
      { type: "separator" },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    )
    return items
  }
  if (params.selectionText.length > 0 && params.editFlags.canCopy) {
    items.push({ role: "copy" })
  }
  if (/^(https?:\/\/|mailto:)/i.test(params.linkURL)) {
    items.push({ label: text.copyLink, click: () => actions.copyText(params.linkURL) })
  }
  return items
}

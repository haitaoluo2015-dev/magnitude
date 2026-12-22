import type { OwnedServiceState } from "@magnitudedev/sdk/desktop-host"
import type { ApplicationPage, ModelTrayPresentation } from "@magnitudedev/client-common"
import type { DesktopLanguage } from "./language"
import { desktopMessages } from "./messages"

/** The id of the model line when it shows an active model: the item a native row replaces. */
export const MODEL_STATUS_ITEM = "model-status"

interface TrayActions {
  readonly open: (page?: ApplicationPage) => void
  readonly stopModel: () => void
  readonly quit: () => void
  readonly restartUpdate: () => void
}
export const buildTrayMenu = (state: {
  readonly service: OwnedServiceState["_tag"] | "Unknown"
  readonly model: typeof ModelTrayPresentation.Type
  readonly updateReady: boolean
}, actions: TrayActions, language: DesktopLanguage = "en") => {
  const text = desktopMessages[language]
  return [
    { label: state.service === "Ready" ? text.serviceRunning : state.service === "Failed" || state.service === "CleanupFailed" ? text.serviceNeedsAttention : (state.service === "Stopping" || state.service === "Stopped") ? text.stoppingMagnitude : text.serviceStarting, enabled: false },
    state.service === "Ready"
      ? { ...(state.model.status._tag === "Some" ? { id: MODEL_STATUS_ITEM } : {}), label: state.model.label, enabled: false }
      : { label: text.modelStatusUnavailable, enabled: false },
    { type: "separator" as const },
    { label: text.openMagnitude, click: () => actions.open() },
    { label: text.models, click: () => actions.open("models") },
    { label: text.settings, click: () => actions.open("settings") },
    ...(state.service === "Ready" && state.model.canStop ? [{ label: text.stopModel, click: actions.stopModel }] : []),
    { type: "separator" as const },
    ...(state.updateReady ? [{ label: text.restartToUpdate, click: actions.restartUpdate }] : []),
    { label: text.quit, click: actions.quit },
  ]
}

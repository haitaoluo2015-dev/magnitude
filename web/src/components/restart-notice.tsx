import type { ReactNode } from "react"
import { Array, Option } from "effect"
import type { NetworkAccessSettings } from "@magnitudedev/sdk"
import { ErrorNotice, NoticeAction } from "./error-notice"
import { translate, useT } from "../i18n"

type NetworkReach = Pick<NetworkAccessSettings, "enabled" | "bind" | "reachableAddresses">

/** The address to give other devices: one the running service listens on, never one only saved for the next start. */
export const reachableAt = (settings: NetworkReach): Option.Option<string> => !settings.enabled ? Option.none()
  : Option.orElse(Option.filter(settings.bind, bind => settings.reachableAddresses.includes(bind)), () => Array.head(settings.reachableAddresses))

/** Why a restart is needed, from what the service serves now against what is saved. */
export const restartReason = (pending: { readonly storage: boolean; readonly network: Option.Option<NetworkReach>; readonly downloadSource?: boolean }): string => {
  const downloadSource = pending.downloadSource === true
  if (pending.storage) {
    if (downloadSource) return Option.isSome(pending.network)
      ? translate("Magnitude is still using the previous model folder, download source and network settings.")
      : translate("Magnitude is still using the previous model folder and download source.")
    return Option.isSome(pending.network) ? translate("Magnitude is still using the previous model folder and network settings.") : translate("Magnitude is still using the previous model folder.")
  }
  if (downloadSource) {
    return Option.isSome(pending.network)
      ? translate("Magnitude is still using the previous download source and network settings.")
      : translate("Magnitude is still using the previous download source.")
  }
  const network = Option.getOrUndefined(pending.network)
  if (network?.enabled && network.reachableAddresses.length === 0) return translate("Network access starts when Magnitude restarts. Until then, only this computer can connect.")
  if (network && !network.enabled && network.reachableAddresses.length > 0) return translate("Other devices can still connect until Magnitude restarts.")
  return translate("Magnitude is still using the previous network settings.")
}

/** Presentation only, and placed in the flow of whatever shows it, so it never covers other content. */
export function RestartNotice({ reason, canRestart, failed, restarting, onRestart, children }: {
  readonly reason: string
  readonly canRestart: boolean
  readonly failed: boolean
  readonly restarting: boolean
  readonly onRestart: () => void
  readonly children?: ReactNode
}) {
  const t = useT()
  return <ErrorNotice severity={failed ? "error" : "info"}
    title={failed ? t("Magnitude couldn’t restart") : t("Restart to apply your changes")}
    description={canRestart ? reason : t("{reason} Restart the Magnitude server to apply them.", { reason })}
    actions={canRestart ? <NoticeAction disabled={restarting} onClick={onRestart}>{t("Restart Magnitude")}</NoticeAction> : undefined}>
    {children}
  </ErrorNotice>
}

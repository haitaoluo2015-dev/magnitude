import { Deferred, Effect, Exit, Option, Schema, Stream } from "effect"
import { LoginStartupFailed, type OwnedServiceState } from "@magnitudedev/sdk/desktop-host"
import type { OwnerCapability } from "@magnitudedev/acn-protocol"
import { WindowsPipeName, nativeWindowsPrivatePipesLayer } from "@magnitudedev/utils/windows-native"
import { NativeHost } from "./index"
import { acquireApplicationOwner } from "./application-owner"
import { serveApplicationControl, type ApplicationControlOptions } from "./application-control"
import { serveWindowsApplicationControl } from "./windows-control"
import { applicationNativeHostPath, makeApplicationService, type ApplicationRuntime, type ApplicationProfile } from "./application-bootstrap"
import type { OwnerAgent } from "./owned-service"
import { ownerDone, ownerUnsupported } from "./owner-agent"
import { acquireLinuxInstallationLease } from "./linux-installation-lease"
import { ProcessGroupController } from "@magnitudedev/utils/process-groups"
import { ProcessGroupControllerLive } from "@magnitudedev/utils/process-groups/native"

export class HeadlessApplicationFailed extends Schema.TaggedError<HeadlessApplicationFailed>()("HeadlessApplicationFailed", { message: Schema.String }) {}

const windowsUncontainedServe = "On Windows, start `magnitude serve` with the Magnitude command, "
  + "%LOCALAPPDATA%\\Programs\\Magnitude CLI\\magnitude.exe, which contains the server's processes, "
  + "not a magnitude.exe inside the app's resources or a CLI-only version folder. Scheduled tasks and service wrappers such as NSSM must start that command too."

/**
 * In a Docker installation the image is the installation and the container's lifecycle is the
 * application's, so the owner offers no quitting, only restarting the service.
 */
export const headlessCapabilities = (container: boolean): ReadonlyArray<OwnerCapability> =>
  container ? ["RestartService"] : ["RestartService", "Quit"]

/**
 * Why a Headless owner ended. `Restart` asks the caller to admit a new owner with the same invocation.
 */
export type HeadlessStop = "DesktopTakeover" | "Requested" | "Restart"

/**
 * Caller owns terminal/signal presentation; this scope owns admission, control and the exact service tree.
 * It returns why it stopped once the service tree, control endpoint, leases and ownership are released.
 */
export const runHeadlessApplication = (options: {
  readonly runtime: ApplicationRuntime; readonly profile: ApplicationProfile
  readonly stateDirectory: string; readonly home: string; readonly environment: Readonly<Record<string, string | undefined>>
  readonly stop: Effect.Effect<void>
  readonly stopping?: (reason: HeadlessStop) => Effect.Effect<void>
  readonly observe: (state: OwnedServiceState) => Effect.Effect<void>
  readonly container?: { readonly image: string }
}) => Effect.scoped(Effect.gen(function* () {
  const stop = yield* Deferred.make<HeadlessStop>()
  yield* options.stop.pipe(Effect.zipRight(Deferred.succeed(stop, "Requested")), Effect.forkScoped)
  const native = yield* NativeHost
  const addon = applicationNativeHostPath(options.runtime, process.platform, process.arch)
  // Only the Magnitude command launcher contains a Windows server's process tree.
  if (process.platform === "win32") yield* native.guardParent(0).pipe(Effect.mapError(() => new HeadlessApplicationFailed({ message: windowsUncontainedServe })))
  const serviceStarted = yield* native.isServiceSession.pipe(Effect.mapError(error => new HeadlessApplicationFailed({ message: error.message })))
  const owner = yield* acquireApplicationOwner(options.stateDirectory, { _tag: "Headless" })
  if (owner._tag !== "Owner") return yield* new HeadlessApplicationFailed({ message: "Magnitude is already running." })
  if (yield* Deferred.isDone(stop)) return yield* Deferred.await(stop)
  // The package's launcher admits the app while no package change is running; the server retains that admission.
  if (options.runtime._tag === "Installed" && options.runtime.layout === "Desktop" && process.platform === "linux") {
    yield* acquireLinuxInstallationLease(addon)
    if (yield* Deferred.isDone(stop)) return yield* Deferred.await(stop)
  }
  const ownerAgent: OwnerAgent = {
    state: Stream.succeed({ owner: "Headless" as const, capabilities: headlessCapabilities(options.container !== undefined), loginStartup: Option.none() }),
    handle: request => {
      switch (request._tag) {
        // The desktop in another account sends Quit to take the port (`takeOverServicePort`). The server waits as it does
        // for a Yield, instead of exiting into a service manager's restart that would take the port back before the desktop binds it.
        case "Quit": return options.container ? ownerUnsupported : Effect.succeed(ownerDone(Deferred.succeed(stop, "DesktopTakeover").pipe(Effect.asVoid)))
        // Restarting re-admits the owner, so settings that apply at service start take effect.
        case "RestartService": return Effect.succeed(ownerDone(Deferred.succeed(stop, "Restart").pipe(Effect.asVoid)))
        case "SetLoginStartup": return ownerUnsupported
      }
    },
  }
  const service = yield* makeApplicationService({ ...options, output: "Foreground", admission: "Immediate", owner: ownerAgent })
  const control: ApplicationControlOptions = {
    snapshot: service.state.pipe(Effect.map(state => ({ version: 1 as const, pid: process.pid, endpoint: options.profile.endpoint, owner: { _tag: "Headless" as const, service: serviceStarted }, service: state }))),
    dispatch: intent => intent === "Yield" || intent === "Quit" ? Deferred.succeed(stop, intent === "Yield" ? "DesktopTakeover" : "Requested").pipe(Effect.asVoid) : Effect.void,
    login: () => new LoginStartupFailed({ message: "Login startup belongs to the desktop app. Open Magnitude to change it." }),
  }
  if (process.platform === "win32") {
    const name = yield* Schema.decodeUnknown(WindowsPipeName)(owner.socketPath)
    yield* serveWindowsApplicationControl(name, control).pipe(Effect.provide(nativeWindowsPrivatePipesLayer(addon)))
  } else yield* serveApplicationControl(owner.socketPath, control)
  yield* service.changes.pipe(Stream.runForEach(options.observe), Effect.forkScoped)
  const failure = service.changes.pipe(Stream.filter(state => state._tag === "Failed" || state._tag === "CleanupFailed"), Stream.take(1), Stream.runHead,
    Effect.flatMap(state => Option.isSome(state) ? Effect.fail(new HeadlessApplicationFailed({ message: state.value.message })) : Effect.never))
  const result = yield* Effect.raceFirst(Deferred.await(stop), failure).pipe(Effect.exit)
  if (Exit.isSuccess(result) && options.stopping) yield* options.stopping(result.value)
  yield* service.shutdown
  if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause)
  return result.value
})).pipe(Effect.provideService(ProcessGroupController, ProcessGroupControllerLive))

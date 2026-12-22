import { windowChrome, windowControlColors } from "./window-chrome"
import { raiseWindow } from "./window-raise"
import { absorbStandaloneInstallation, makeMacCliRegistration } from "@magnitudedev/daemon-management/desktop-native"
import { makeRendererRecovery } from "./renderer-recovery"
import { makeHostActions } from "./host-actions"
import { RunningFromDiskImage, runsFromDiskImage, startupFailureDetail } from "./startup-failure"
import { nativeQuitFailureDecision, resolveQuitFailure } from "./quit-failure"
import { buildApplicationMenu, buildContextMenu } from "./application-menu"
import { buildTrayMenu, MODEL_STATUS_ITEM } from "./tray-menu"
import { loadTrayStatusRow } from "./tray-status"
import { initializeLoginStartup, makeLoginStartup, WINDOWS_APPLICATION_ID } from "./login-startup"
import { LINUX_DESKTOP_EXECUTABLE_PATH } from "@magnitudedev/release/executables"
import { makeAppearancePreferences, makeLanguagePreferences } from "@magnitudedev/daemon-management/desktop-native"
import { resolveDesktopLanguage } from "./language"
import { desktopMessages } from "./messages"
import { NativeTrayFactory, NativeTrayFailed, TrayOwner, TrayOwnerLive, type TrayMenu } from "./tray-owner"
import { NodeContext } from "@effect/platform-node"
import { NodeSqliteDriverLayer } from "@magnitudedev/storage/sqlite/node"
import { slate } from "@magnitudedev/client-common"
import { DESKTOP_APP_ORIGIN, handleAppProtocol, resolveRendererDir } from "./app-protocol"
import { developmentRelaunchExitCode, rendererServedByDevServer } from "./development-relaunch"
import { relaunchLinuxPackage } from "./linux-relaunch"
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, session, shell, Tray } from "electron"
import { join, resolve, dirname } from "node:path"
import { homedir, tmpdir } from "node:os"
import { isPathInsideDirectory } from "@magnitudedev/storage"
import { fileURLToPath } from "node:url"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Option, Queue, Ref, Runtime, Schema, Schedule, Stream } from "effect"
import { RpcServer } from "@effect/rpc"
import {
  acquireApplicationOwner, applicationStateDirectory, firstNonEmptyCaseInsensitive, NativeHost, nativeHostLayer,
  redactProxyUrl, resolveApplicationProfile, applicationNativeHostPath, makeApplicationService, resolveServiceProxyEnvironment, type ApplicationRuntime, type OwnerAgent, ownerDone, ownerResult,
  serveApplicationControl, serveWindowsApplicationControl, type ApplicationControlOptions,
  LinuxTrayHost, linuxTrayHostLayer,
  adoptLinuxInstallationLease,
  recordResidentModelsBestEffort, resumeResidentModels,
} from "@magnitudedev/daemon-management/desktop-native"
import { ProcessGroupController } from "@magnitudedev/utils/process-groups"
import { ProcessGroupControllerLive } from "@magnitudedev/utils/process-groups/native"
import { nativeWindowsPrivatePipesLayer, WindowsPipeName } from "@magnitudedev/utils/windows-native"
import { type ApplicationSnapshot, type OwnedServiceState } from "@magnitudedev/sdk/desktop-host"
import { HostError, InferenceHostRpcs, ModelTrayPresentation, type HostNotice, type Page } from "./desktop-rpc"
import type { QuitFailureDecision } from "@magnitudedev/client-common/application/contracts"
import { makeElectronRpcServerLayer } from "./electron-rpc"
import { chooseOpenPath } from "./open-dialog"
import { resolveHarnessEnvironment } from "@magnitudedev/harness-connections"
import { guardedCommandLayer } from "@magnitudedev/utils/guarded-command"
import { desktopLogLayer } from "./desktop-log"
import { configureElectronProxy } from "./proxy"

app.setName("Magnitude")
if (process.platform === "win32") app.setAppUserModelId(WINDOWS_APPLICATION_ID)
// Never keep a working-directory handle inside the Windows installation tree: Start Menu
// shortcuts and Explorer launches set cwd=$INSTDIR, which any detached child (browser,
// editor, crashpad) would inherit without FILE_SHARE_DELETE and block upgrades/uninstall.
if (process.platform === "win32" && app.isPackaged) {
  try {
    if (isPathInsideDirectory(process.cwd(), dirname(process.execPath), "win32")) {
      process.chdir(tmpdir())
    }
  } catch { /* best-effort */ }
}
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../../..")
const background = process.argv.includes("--background") || (process.platform === "darwin" && app.isPackaged && app.getLoginItemSettings({ type: "mainAppService" }).wasOpenedAtLogin)
const applicationRuntime: ApplicationRuntime = app.isPackaged
  ? { _tag: "Installed", resourcesDirectory: process.resourcesPath, layout: "Desktop" }
  : { _tag: "Development", repository: root }
const profile = resolveApplicationProfile({ runtime: applicationRuntime, home: homedir(), platform: process.platform, environment: process.env })
const { isolated: isolatedProfile, dataDirectory: dataDir, port, endpoint } = profile
const stateOverride = process.env.MAGNITUDE_DESKTOP_STATE_DIR
// Chromium can create its profile before native ownership is acquired. Keep it outside the
// protected Windows ownership leaf, which only native acquisition may create.
app.setPath("userData", join(dataDir, "electron"))
app.setPath("sessionData", join(dataDir, "electron"))
const addonPath = applicationNativeHostPath(applicationRuntime, process.platform, process.arch)
let exiting = false
let canPresentErrors = process.platform !== "win32"
let systemShutdownRequested = false
let earlyQuitRequested = false
let showWindowAfterRelaunch = false
// Quit before the main runtime starts.
let requestQuit: () => void = () => { earlyQuitRequested = true }
app.on("before-quit", event => { if (!exiting) { event.preventDefault(); requestQuit() } })
// OS-requested termination must retire the owned service before Electron exits.
if (process.platform !== "win32") process.on("SIGTERM", () => requestQuit())
app.on("window-all-closed", () => {})
const program = Effect.scoped(Effect.gen(function* () {
  const native = yield* NativeHost
  if (process.platform === "linux" && app.isPackaged) yield* adoptLinuxInstallationLease(addonPath)
  if (process.platform === "win32") {
    yield* native.requireInteractiveDesktop
    canPresentErrors = true
  }
  const stateDir = yield* applicationStateDirectory({ platform: process.platform, dataDirectory: dataDir, override: Option.fromNullable(stateOverride) })
  yield* Effect.promise(() => app.whenReady())
  yield* Effect.sync(() => handleAppProtocol(resolveRendererDir(here)))
  const owner = yield* acquireApplicationOwner(stateDir, { _tag: "Desktop", intent: background ? "EnsureRunning" : "ShowWindow" })
  if (owner._tag === "Forwarded") { exiting = true; app.quit(); return }
  const harnessEnvironment = yield* resolveHarnessEnvironment().pipe(Effect.provide(guardedCommandLayer(join(dirname(addonPath), "magnitude-command"))), Effect.forkScoped)
  if (app.isPackaged && !isolatedProfile) yield* absorbStandaloneInstallation({ home: homedir(), platform: process.platform }).pipe(Effect.provide(NodeContext.layer))
  if (process.platform === "darwin" && app.isPackaged && runsFromDiskImage(app.getPath("exe"))) return yield* new RunningFromDiskImage()
  const preferenceWrites = yield* Effect.makeSemaphore(1)
  const appearance = yield* makeAppearancePreferences(dataDir).pipe(Effect.provide(NodeContext.layer))
  const initialAppearance = yield* appearance.read.pipe(Effect.catchAll(error =>
    Effect.logWarning(error.message).pipe(Effect.as("system" as const))))
  nativeTheme.themeSource = initialAppearance
  const language = yield* makeLanguagePreferences(dataDir).pipe(Effect.provide(NodeContext.layer))
  const initialLanguage = yield* language.read.pipe(Effect.catchAll(error =>
    Effect.logWarning(error.message).pipe(Effect.as("system" as const))))
  let menuLanguage = resolveDesktopLanguage(initialLanguage, app.getLocale())
  // A system shutdown can end our process before asynchronous cleanup finishes.
  // Never veto it; native lifetime containment remains the hard fallback.
  if (process.platform !== "win32") {
    const shutdown = () => { systemShutdownRequested = true; requestQuit() }
    powerMonitor.on("shutdown", shutdown)
    yield* Effect.addFinalizer(() => Effect.sync(() => powerMonitor.removeListener("shutdown", shutdown)))
  }
  const loginStartup = yield* makeLoginStartup(isolatedProfile)
  yield* initializeLoginStartup(loginStartup, stateDir, isolatedProfile).pipe(Effect.provide(NodeContext.layer), Effect.catchAll(error => Effect.logWarning(error.message)))
  const rendererRecovery = yield* makeRendererRecovery
  const hostActions = yield* makeHostActions
  const quit = yield* Queue.sliding<"Quit" | "Relaunch">(1)
  const state = yield* Ref.make<OwnedServiceState | null>(null)
  const unavailableModel = (label: string): typeof ModelTrayPresentation.Type => ({ label, status: Option.none(), canStop: false })
  const model = yield* Ref.make(unavailableModel(desktopMessages[menuLanguage].modelStatusUnavailable))
  const runtime = yield* Effect.runtime<never>()
  const run = (effect: Effect.Effect<unknown>) => { Runtime.runFork(runtime)(effect) }
  let applyApplicationMenu: () => void = () => {}
  requestQuit = () => run(Queue.offer(quit, "Quit"))
  if (earlyQuitRequested) yield* Queue.offer(quit, "Quit")
  // Resolve login-shell and OS/Keychain/WinHTTP proxy settings in the background so tray, control socket,
  // and window initialization never stall behind a slow shell rc file or WPAD lookup.
  const windowsProxyResolver = process.platform === "win32" && native.resolveWindowsSystemProxy
    ? (probeHttpUrl: string, probeHttpsUrl: string) => native.resolveWindowsSystemProxy!(probeHttpUrl, probeHttpsUrl).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      )
    : undefined
  const resolveDesktopProxy = Effect.gen(function* () {
    const resolvedShellEnvironment = yield* Fiber.join(harnessEnvironment)
    const proxyResolution = yield* resolveServiceProxyEnvironment({
      environment: process.env,
      fallbackEnvironment: resolvedShellEnvironment,
      platform: process.platform,
      allowKeychain: true,
      ...(windowsProxyResolver ? { resolveWindowsSystemProxy: windowsProxyResolver } : {}),
    })
    const httpProxy = firstNonEmptyCaseInsensitive(proxyResolution.environment, "HTTP_PROXY")
    const httpsProxy = firstNonEmptyCaseInsensitive(proxyResolution.environment, "HTTPS_PROXY")
    const allProxy = firstNonEmptyCaseInsensitive(proxyResolution.environment, "ALL_PROXY")
    const noProxy = firstNonEmptyCaseInsensitive(proxyResolution.environment, "NO_PROXY")
    yield* Effect.logInfo("Resolved outbound proxy environment").pipe(Effect.annotateLogs({
      source: proxyResolution.source,
      ...(httpProxy ? { httpProxy: redactProxyUrl(httpProxy) } : {}),
      ...(httpsProxy ? { httpsProxy: redactProxyUrl(httpsProxy) } : {}),
      ...(allProxy ? { allProxy: redactProxyUrl(allProxy) } : {}),
      ...(noProxy ? { noProxy } : {}),
    }))
    return proxyResolution
  })
  const proxyReady = yield* resolveDesktopProxy.pipe(
    Effect.tap(proxyResolution => configureElectronProxy({ session: session.defaultSession, app, resolution: proxyResolution })),
    Effect.forkScoped,
  )
  const statusRow = yield* loadTrayStatusRow(app.isPackaged
    ? join(process.resourcesPath, "tray-status.node")
    : join(root, `desktop/dist/native/${process.platform}-${process.arch}/tray-status.node`))
  const nativeTray = Layer.succeed(NativeTrayFactory, { create: Effect.acquireRelease(Effect.try({ try: () => {
    // A monochrome template works in either macOS menu-bar appearance.
    const iconDirectory = app.isPackaged ? process.resourcesPath : join(root, "assets/brand")
    const icon = nativeImage.createFromPath(join(iconDirectory, process.platform === "win32" ? "tray-white.ico" : "trayTemplate@2x.png"))
    if (process.platform === "darwin") icon.setTemplateImage(true)
    const result = new Tray(icon)
    result.setToolTip("Magnitude")
    let syncTheme = () => {}
    if (process.platform === "win32") {
      const blackIcon = nativeImage.createFromPath(join(iconDirectory, "tray-black.ico"))
      syncTheme = () => result.setImage(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? icon : blackIcon)
      syncTheme()
      nativeTheme.on("updated", syncTheme)
      result.on("click", () => run(show()))
      result.on("double-click", () => run(show()))
    }
    // With the live model row the tray pops its menu up itself: Electron keeps running
    // JavaScript during a menu it pops up, so the row updates while the menu is open.
    let shown: { readonly template: TrayMenu, readonly menu: Menu } | undefined
    if (Option.isSome(statusRow)) {
      const popUp = () => {
        if (!shown) return
        const index = shown.template.findIndex(item => item.id === MODEL_STATUS_ITEM)
        if (index >= 0) statusRow.value.expect(index)
        result.popUpContextMenu(shown.menu)
      }
      result.on("click", popUp)
      result.on("right-click", popUp)
    }
    const setMenu = (template: TrayMenu) => {
      const menu = Menu.buildFromTemplate([...template])
      if (Option.isSome(statusRow)) shown = { template, menu }
      else result.setContextMenu(menu)
    }
    return { tray: result, syncTheme, setMenu }
  }, catch: () => new NativeTrayFailed({ message: "Magnitude could not register its tray icon." }) }), value => Effect.sync(() => {
    nativeTheme.removeListener("updated", value.syncTheme)
    value.tray.destroy()
  })).pipe(
    Effect.map(({ setMenu }) => ({ setMenu: (menu: TrayMenu) => Effect.try({
      try: () => setMenu(menu),
      catch: () => new NativeTrayFailed({ message: "Magnitude could not update its tray menu." }),
    }) })),
  ) })
  let window: BrowserWindow | undefined
  const windowShown = () => window !== undefined && !window.isDestroyed() && window.isVisible()
  /** Errors raised while the window is shown appear in the app; native dialogs only when there is no window. */
  const showNotice = (notice: HostNotice) => windowShown()
    ? hostActions.publish({ _tag: "ShowNotice", notice })
    : Effect.sync(() => dialog.showErrorBox(notice.title, notice.description))
  const pendingQuitDecision = yield* Ref.make(Option.none<Deferred.Deferred<QuitFailureDecision>>())
  const decideQuitFailure: Effect.Effect<QuitFailureDecision, unknown> = Effect.suspend(() => windowShown()
    ? Effect.gen(function* () {
      const decision = yield* Deferred.make<QuitFailureDecision>()
      yield* Ref.set(pendingQuitDecision, Option.some(decision))
      yield* hostActions.publish({ _tag: "QuitFailed" })
      return yield* Deferred.await(decision)
    })
    : nativeQuitFailureDecision(options => dialog.showMessageBox(options)))
  let wantsWindow = !background
  let createWindow!: () => BrowserWindow
  const loadRenderer = (target: BrowserWindow | undefined = window) => {
    if (!target || target.isDestroyed()) return Effect.void
    return Effect.tryPromise(() => process.env.ELECTRON_RENDERER_URL
      ? target.loadURL(process.env.ELECTRON_RENDERER_URL)
      : target.loadURL(`${DESKTOP_APP_ORIGIN}/index.html`)).pipe(
        Effect.catchAll(error => rendererRecovery.loadFailed.pipe(Effect.zipRight(Effect.logError("Renderer load failed", error)))),
      )
  }
  const recreateWindow = () => Effect.sync(() => {
    const previous = window
    window = undefined
    if (previous && !previous.isDestroyed()) previous.destroy()
    window = createWindow()
    return window
  })
  const show = (page?: Page) => Ref.get(state).pipe(Effect.flatMap(current => current?._tag === "Stopping" || current?._tag === "Stopped" ? Effect.void : Effect.gen(function* () {
    if (page !== undefined) yield* hostActions.request(page)
    wantsWindow = true
    const target = window
    if (!target) return
    const action = yield* rendererRecovery.open
    if (action === "RecreateWindow" || target.isDestroyed()) {
      yield* Effect.logWarning("Recreating desktop window for recovery").pipe(Effect.annotateLogs({ action }))
      const fresh = yield* recreateWindow()
      yield* Effect.sync(() => raiseWindow(fresh, app, process.platform))
      yield* loadRenderer(fresh)
    } else {
      yield* Effect.sync(() => raiseWindow(target, app, process.platform))
      if (action === "Reload") {
        yield* Effect.logWarning("Reloading desktop renderer for recovery")
        yield* loadRenderer(target)
      }
    }
    // Raising the retained window must preserve the renderer's current page.
    if (page !== undefined) yield* hostActions.navigate(page)
  })))
  const tray = Context.get(yield* Layer.build(TrayOwnerLive.pipe(Layer.provide(nativeTray))), TrayOwner)
  const refreshTray = Effect.gen(function* () {
    const current = yield* Ref.get(state)
    const presentation = yield* Ref.get(model)
    yield* tray.setMenu(buildTrayMenu({ service: current?._tag ?? "Unknown", model: presentation }, {
      open: page => run(show(page)),
      stopModel: () => run(hostActions.publish({ _tag: "StopModel" })),
      quit: requestQuit,
    }, menuLanguage))
    if (Option.isSome(statusRow) && Option.isSome(presentation.status)) statusRow.value.present(presentation.status.value)
  })
  yield* refreshTray
  if (process.platform === "linux") {
    const trayHost = Context.get(yield* Layer.build(linuxTrayHostLayer()), LinuxTrayHost)
    yield* trayHost.changes.pipe(Stream.runForEach(tray.observeHost), Effect.forkScoped)
  }
  const loginStartupObservation = Stream.repeatEffectWithSchedule(loginStartup.read.pipe(
    Effect.map(state => state._tag === "Unavailable" ? { ...state, message: isolatedProfile || !app.isPackaged ? "Launch at login isn’t available in this development or test build. Install Magnitude to enable it." : "Launch at login needs attention. Check Magnitude in your system startup settings." } : state),
    Effect.tapError(Effect.logError),
    Effect.catchAll(() => Effect.succeed({ _tag: "Unavailable" as const, message: "Couldn’t check launch at login. Check Magnitude in your system startup settings." }))), Schedule.spaced("2 seconds"))
  /** Requests from any client, relayed by ACN; replies precede restarts and quits. */
  const ownerAgent: OwnerAgent = {
    state: loginStartupObservation.pipe(Stream.changesWith((a, b) => a._tag === b._tag), Stream.map(login => ({
      owner: "Desktop" as const,
      capabilities: ["LaunchAtLogin" as const, "RestartService" as const, "Quit" as const],
      loginStartup: Option.some(login),
    }))),
    handle: request => {
      switch (request._tag) {
        case "SetLoginStartup": return ownerResult(loginStartup.set(request.enabled))
        case "RestartService": return Effect.succeed(ownerDone(Queue.offer(quit, "Relaunch").pipe(Effect.asVoid)))
        case "Quit": return Effect.succeed(ownerDone(Queue.offer(quit, "Quit").pipe(Effect.asVoid)))
      }
    },
  }
  const spawnCount = yield* Ref.make(0)
  const service = yield* makeApplicationService({ owner: ownerAgent, output: "DiagnosticTail", admission: "Supervised", runtime: applicationRuntime, profile,
    takeOverPort: !profile.isolated, environment: process.env,
    resolveEnvironment: Ref.getAndUpdate(spawnCount, n => n + 1).pipe(
      Effect.flatMap(attempt => attempt === 0
        ? Fiber.join(proxyReady).pipe(Effect.map(resolution => resolution.environment))
        : resolveDesktopProxy.pipe(Effect.map(resolution => resolution.environment))),
    ) }).pipe(Effect.provide([NodeSqliteDriverLayer, NodeContext.layer]))
  const snapshot = Effect.all({ service: service.state, tray: tray.state }).pipe(Effect.map(value => ({ version: 1 as const, pid: process.pid, endpoint, service: value.service, owner: { _tag: "Desktop" as const, tray: value.tray } })))
  const snapshots = Stream.zipLatest(service.changes, tray.changes).pipe(Stream.map(([service, tray]) => ({ version: 1 as const, pid: process.pid, endpoint, service, owner: { _tag: "Desktop" as const, tray } })))
  const lastLoggedStatus = yield* Ref.make<string>("")
  yield* service.changes.pipe(Stream.runForEach(current => Effect.gen(function* () {
    yield* Ref.set(state, current)
    yield* refreshTray
    const summary = current._tag === "Starting"
      ? Option.match(
          Option.flatMap(current.health, h => h.state._tag === "Starting" ? h.state.retry : Option.none()),
          { onNone: () => "", onSome: retry => `retrying:${retry.message}` },
        )
      : current._tag === "Failed" || current._tag === "CleanupFailed"
        ? `${current._tag}:${current.message}`
        : current._tag === "Ready"
          ? "Ready"
          : ""
    if (summary !== "" && (yield* Ref.getAndSet(lastLoggedStatus, summary)) !== summary) {
      if (summary === "Ready") yield* Effect.logInfo("Magnitude service is ready")
      else if (summary.startsWith("retrying:")) yield* Effect.logWarning(`Magnitude service startup retrying: ${summary.slice("retrying:".length)}`)
      else yield* Effect.logError(`Magnitude service entered ${summary}`)
    }
  })), Effect.forkScoped)
  const scope = yield* Effect.scope
  yield* service.changes.pipe(Stream.filter(current => current._tag === "Ready"), Stream.take(1),
    Stream.runForEach(() => resumeResidentModels(endpoint, stateDir, line => Effect.logInfo(line), {
      reasons: ["Headless", "Restart"],
    }).pipe(Effect.provide(NodeContext.layer), Effect.forkIn(scope))),
    Effect.forkScoped)
  const control: ApplicationControlOptions = { snapshot, login: action => action === "read" ? loginStartup.read : loginStartup.set(action === "enable"), dispatch: intent => intent === "Quit" ? Queue.offer(quit, "Quit").pipe(Effect.asVoid) : intent === "ShowWindow" ? show() : intent === "Retry" ? service.retry : Effect.void }
  if (process.platform === "win32") {
    const name = yield* Schema.decodeUnknown(WindowsPipeName)(owner.socketPath)
    yield* serveWindowsApplicationControl(name, control).pipe(Effect.provide(nativeWindowsPrivatePipesLayer(addonPath)))
  } else yield* serveApplicationControl(owner.socketPath, control)
  const connectionError = (error: { readonly message: string }) => new HostError({ message: error.message })
  const handlers = InferenceHostRpcs.toLayer({
    Observe: () => snapshots,
    Actions: () => hostActions.subscribe,
    PresentModel: value => Ref.set(model, value).pipe(Effect.zipRight(refreshTray), Effect.as({})),
    GetAppearance: () => appearance.read.pipe(Effect.tapError(() => Effect.sync(() => { nativeTheme.themeSource = "system" })),
      Effect.mapError(connectionError), Effect.tap(preference =>
      Effect.sync(() => { nativeTheme.themeSource = preference }))),
    SetAppearance: ({ preference }) => preferenceWrites.withPermits(1)(appearance.write(preference)).pipe(Effect.tapError(Effect.logError), Effect.mapError(connectionError),
      Effect.tap(() => Effect.sync(() => { nativeTheme.themeSource = preference })), Effect.as({})),
    GetLanguage: () => language.read.pipe(Effect.mapError(connectionError)),
    SetLanguage: ({ preference }) => preferenceWrites.withPermits(1)(language.write(preference)).pipe(Effect.tapError(Effect.logError), Effect.mapError(connectionError),
      Effect.tap(() => Effect.sync(() => {
        menuLanguage = resolveDesktopLanguage(preference, app.getLocale())
        applyApplicationMenu()
      })),
      Effect.zipRight(refreshTray), Effect.as({})),
    Retry: () => service.retry.pipe(Effect.as({})),
    ResolveQuitFailure: ({ decision }) => Ref.getAndSet(pendingQuitDecision, Option.none()).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: pending => Deferred.succeed(pending, decision) })), Effect.as({})),
    ChooseOpenPath: chooseOpenPath(options => dialog.showOpenDialog(window!, options)),
  })
  yield* RpcServer.layer(InferenceHostRpcs).pipe(Layer.provide(handlers), Layer.provide(makeElectronRpcServerLayer(ipcMain)), Layer.build)
  const childProcessGone = (_event: Electron.Event, details: Electron.Details) => {
    if (exiting) return
    run(Effect.gen(function* () {
      yield* Effect.logError("Child process gone").pipe(Effect.annotateLogs({
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode,
      }))
      if (details.type === "GPU") yield* rendererRecovery.gpuGone
    }))
  }
  app.on("child-process-gone", childProcessGone)
  yield* Effect.addFinalizer(() => Effect.sync(() => app.removeListener("child-process-gone", childProcessGone)))
  createWindow = () => {
    const value = new BrowserWindow({ ...windowChrome(process.platform, nativeTheme.shouldUseDarkColors), width: 1120, height: 800, minWidth: 800, minHeight: 600, show: false, title: "Magnitude", icon: app.isPackaged ? join(process.resourcesPath, "application-icon.png") : join(root, "assets/brand/application-icon.png"), backgroundColor: nativeTheme.shouldUseDarkColors ? slate[925] : slate[50], webPreferences: { preload: join(here, "../preload/preload.mjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } })
    const isCurrentWindow = () => window === value
    const syncWindowAppearance = () => {
      value.setBackgroundColor(nativeTheme.shouldUseDarkColors ? slate[925] : slate[50])
      if (process.platform === "win32") value.setTitleBarOverlay(windowControlColors(nativeTheme.shouldUseDarkColors))
    }
    nativeTheme.on("updated", syncWindowAppearance)
    value.once("closed", () => nativeTheme.removeListener("updated", syncWindowAppearance))
    value.on("close", event => { if (!exiting) { event.preventDefault(); value.hide() } })
    value.on("unresponsive", () => {
      if (exiting) return
      run(Effect.gen(function* () {
        yield* Effect.logWarning("Desktop window became unresponsive")
        if (!isCurrentWindow()) return
        yield* rendererRecovery.unresponsive
      }))
    })
    value.on("responsive", () => {
      if (exiting) return
      run(Effect.gen(function* () {
        yield* Effect.logWarning("Desktop window became responsive")
        if (!isCurrentWindow()) return
        yield* rendererRecovery.responsive
      }))
    })
    value.webContents.on("render-process-gone", (_event, details) => run(Effect.gen(function* () {
      yield* Effect.logError("Renderer process gone").pipe(Effect.annotateLogs({
        reason: details.reason,
        exitCode: details.exitCode,
      }))
      if (!isCurrentWindow()) return
      yield* Ref.set(model, unavailableModel(desktopMessages[menuLanguage].modelStatusUnavailable))
      const current = yield* Ref.get(state)
      if (exiting || current?._tag === "Stopping" || current?._tag === "Stopped") return
      const retry = yield* rendererRecovery.crashed
      if (!retry) yield* Ref.set(model, unavailableModel(desktopMessages[menuLanguage].windowUnavailable))
      yield* refreshTray
      if (retry) yield* loadRenderer(value)
    })))
    value.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || exiting) return
      run(Effect.gen(function* () {
        yield* Effect.logError("Renderer failed to load").pipe(Effect.annotateLogs({
          errorCode,
          errorDescription,
          validatedURL,
        }))
        if (!isCurrentWindow()) return
        yield* rendererRecovery.loadFailed
        yield* Ref.set(model, unavailableModel(desktopMessages[menuLanguage].windowUnavailable))
        yield* refreshTray
      }))
    })
    value.webContents.on("did-finish-load", () => {
      if (!isCurrentWindow() || exiting) return
      run(rendererRecovery.responsive)
    })
    value.webContents.session.webRequest.onHeadersReceived((details, callback) => callback({ responseHeaders: {
      ...details.responseHeaders,
      "Content-Security-Policy": [`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${app.isPackaged ? "" : " 'unsafe-inline'"}; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*`],
    } }))
    value.webContents.on("will-navigate", event => event.preventDefault())
    value.webContents.on("context-menu", (_event, params) => {
      const template = buildContextMenu({
        ...params,
        hasClipboardImage: params.isEditable && !params.editFlags.canPaste
          && clipboard.availableFormats().some(format => format.startsWith("image/")),
      }, {
        replaceMisspelling: word => value.webContents.replaceMisspelling(word),
        addToDictionary: word => value.webContents.session.addWordToSpellCheckerDictionary(word),
        copyText: text => clipboard.writeText(text),
      }, menuLanguage)
      if (template.length > 0) Menu.buildFromTemplate(template).popup({ window: value })
    })
    // Links open in the browser: web pages (a model source, a page a chat links to, a server on localhost) and
    // email addresses. Any other scheme could start another program, so it is not opened.
    value.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?:\/\/|mailto:)/i.test(url)) run(Effect.tryPromise(() => shell.openExternal(url)).pipe(
        // Only the origin (the scheme for mailto, which has none): the rest of a link can carry tokens or an email address.
        Effect.tapError(error => {
          const link = URL.parse(url)
          return Effect.logWarning("Could not open link", String(error.cause)).pipe(
            Effect.annotateLogs({ origin: link?.origin === "null" ? link.protocol : link?.origin }))
        }),
        Effect.catchAll(() => showNotice({ title: "Could not open the link", description: "Open your browser and try the link again." })),
      ))
      return { action: "deny" }
    })
    value.webContents.on("console-message", event => {
      if (event.level === "warning") {
        run(Effect.logWarning("Renderer console warning").pipe(Effect.annotateLogs({
          message: event.message,
          sourceId: event.sourceId,
          lineNumber: event.lineNumber,
        })))
      } else if (event.level === "error") {
        run(Effect.logError("Renderer console error").pipe(Effect.annotateLogs({
          message: event.message,
          sourceId: event.sourceId,
          lineNumber: event.lineNumber,
        })))
      }
    })
    value.webContents.on("preload-error", (_event, preloadPath, error) => {
      run(Effect.logError("Renderer preload error", error).pipe(Effect.annotateLogs({ preloadPath })))
    })
    return value
  }
  window = createWindow()
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    if (window && !window.isDestroyed()) window.destroy()
    window = undefined
  }))
  const cliLink = process.platform === "darwin" && app.isPackaged && !isolatedProfile && app.isInApplicationsFolder()
    ? yield* Fiber.join(harnessEnvironment).pipe(
      Effect.flatMap(environment => makeMacCliRegistration({ home: homedir(), resourcesDirectory: process.resourcesPath, environment })),
      Effect.provide(NodeContext.layer),
      Effect.forkScoped,
    ) : undefined
  const cliResult = <A, E>(operation: Effect.Effect<A, E>) => operation.pipe(
    Effect.tapError(Effect.logError),
    Effect.catchAll(() => showNotice({ title: "Couldn’t install the command-line tool", description: "Magnitude couldn’t register its terminal command. Check that your application is installed in a writable location." })),
  )
  const setApplicationMenu = () => Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenu(process.platform, {
    open: page => run(show(page)), quit: requestQuit,
    ...(cliLink ? { commandLine: {
      install: () => run(cliResult(Fiber.join(cliLink).pipe(Effect.flatMap(link => link.install)))),
      remove: () => run(cliResult(Fiber.join(cliLink).pipe(Effect.flatMap(link => link.remove)))),
    } } : {}),
  }, menuLanguage)))
  applyApplicationMenu = setApplicationMenu
  setApplicationMenu()
  yield* loadRenderer()
  // Initial activation belongs to launch intent. Subsequent Dock activation is an explicit Open.
  const activate = () => run(show())
  app.on("activate", activate)
  yield* Effect.addFinalizer(() => Effect.sync(() => app.removeListener("activate", activate)))
  if (wantsWindow) yield* show()
  if (cliLink && wantsWindow) yield* Fiber.join(cliLink).pipe(
    Effect.flatMap(link => link.install),
    Effect.catchAll(error => Effect.logWarning("Could not install the magnitude command", error.message)),
    Effect.forkScoped,
  )
  for (;;) {
    const intent = yield* Queue.take(quit)
    showWindowAfterRelaunch = BrowserWindow.getAllWindows().some(window => window.isVisible())
    if (!systemShutdownRequested && (yield* service.state)._tag === "Ready") {
      yield* recordResidentModelsBestEffort(endpoint, stateDir, intent === "Quit" ? "Desktop" : "Restart").pipe(Effect.provide(NodeContext.layer))
    }
    const stopped = yield* service.shutdown.pipe(Effect.either)
    if (stopped._tag === "Right") {
      if (systemShutdownRequested || intent === "Quit") return "Quit" as const
      return "Relaunch" as const
    }
    if (systemShutdownRequested) yield* Effect.logError(stopped.left.message)
    else {
      const retry = yield* resolveQuitFailure(stopped.left.message, {
        decide: decideQuitFailure,
        forceQuit: () => { exiting = true; app.exit(1) },
      })
      if (retry) yield* Queue.offer(quit, "Quit")
    }
  }
})).pipe(Effect.provide(nativeHostLayer(addonPath)), Effect.provideService(ProcessGroupController, ProcessGroupControllerLive))
Effect.runPromiseExit(program.pipe(
  Effect.tapErrorCause(cause => Effect.logFatal("Magnitude stopped unexpectedly", cause)),
  Effect.provide(desktopLogLayer(dataDir)),
)).then(Exit.match({
  onSuccess: intent => {
    exiting = true
    if (intent === "Relaunch") {
      // The renderer dev server dies with this process; its supervising script performs the relaunch.
      if (rendererServedByDevServer(process.env)) { app.exit(developmentRelaunchExitCode({ showWindow: showWindowAfterRelaunch })); return }
      // `args` replaces the argument list, so keep the original ones (the app directory in development).
      const args = [...process.argv.slice(1).filter(argument => argument !== "--background"), ...(showWindowAfterRelaunch ? [] : ["--background"])]
      // The packaged Linux app must start through its launcher, which passes the installation admission it adopts,
      // and without Electron's relauncher, whose no-new-privileges flag leaves Chromium without a sandbox.
      if (process.platform === "linux" && app.isPackaged) relaunchLinuxPackage(LINUX_DESKTOP_EXECUTABLE_PATH, args)
      else app.relaunch({ args })
    }
    app.quit()
  },
  onFailure: cause => {
    const message = Cause.pretty(cause)
    console.error(message)
    if (!canPresentErrors) { exiting = true; app.exit(1); return }
    const detail = startupFailureDetail(cause, process.platform === "darwin" && app.isPackaged && runsFromDiskImage(app.getPath("exe")))
    void app.whenReady().then(() => {
      if (!background && !systemShutdownRequested) dialog.showErrorBox("Magnitude couldn’t continue", detail)
      exiting = true
      app.exit(1)
    })
  },
}))

import { Effect, Option, Schema } from "effect"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { ProviderModelIdSchema } from "@magnitudedev/sdk"
import type { HarnessConnectionSpec } from "../contract"
import { isExecutableFile } from "../executable"
import type { HarnessConnectionPaths } from "../paths"
import { modelMaxTokens } from "../model-fields"
import {
  LOCAL_TOKEN,
  OPENAI_BASE_URL,
  defineConnector,
  jsonObject,
  readOr,
  removeJsoncPaths,
  updateJsonc,
  valueAt,
  writeIfChanged,
  type FallbackInstallation,
} from "../shared"

export const traeModels = (models: HarnessConnectionSpec["models"]) => models.map((model) => ({
  id: model.id,
  name: model.name,
  contextWindow: model.contextWindow,
  maxTokens: modelMaxTokens(model),
}))

export const traeProviderConfig = (
  models: HarnessConnectionSpec["models"],
  baseUrl = OPENAI_BASE_URL,
) => ({
  provider: "magnitude",
  name: "Magnitude",
  api: "openai-completions",
  baseUrl,
  apiKey: LOCAL_TOKEN,
  models: traeModels(models),
})

const traeCliNames = (platform: NodeJS.Platform) =>
  platform === "win32" ? ["trae-cn.cmd", "trae-cn.exe"] : ["trae-cn"]

/**
 * Trae CN installs its CLI shim beside the IDE's `resources` directory (`<install>/bin/trae-cn.cmd` on
 * Windows) and usually does not put that directory on PATH. Detection checks PATH first, common install
 * locations, and walks up from any Trae CN directories the IDE added to PATH (such as its bundled
 * `resources/app/modules/ai-agent/bin`) to find the shim.
 */
export const findTraeInstallation = (options?: {
  readonly searchPath?: string
  readonly platform?: NodeJS.Platform
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly home?: string
}): FallbackInstallation | undefined => {
  const platform = options?.platform ?? process.platform
  const environment = options?.environment ?? process.env
  const home = options?.home ?? homedir()
  const searchPath = options?.searchPath ?? ""
  const candidates: Array<string> = []
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA?.trim() || join(home, "AppData", "Local")
    const programFiles = environment.ProgramFiles?.trim()
    const programFilesX86 = environment["ProgramFiles(x86)"]?.trim()
    const roots = [
      join(localAppData, "Programs", "Trae CN"),
      ...(programFiles ? [join(programFiles, "Trae CN")] : []),
      ...(programFilesX86 ? [join(programFilesX86, "Trae CN")] : []),
    ]
    for (const root of roots) {
      candidates.push(...traeCliNames(platform).map((name) => join(root, "bin", name)))
    }
  } else if (platform === "darwin") {
    for (const root of ["/Applications", join(home, "Applications")]) {
      candidates.push(join(root, "Trae CN.app", "Contents", "Resources", "app", "bin", "trae-cn"))
    }
  } else {
    candidates.push(
      join(home, ".local", "bin", "trae-cn"),
      "/usr/share/trae-cn/bin/trae-cn",
      "/usr/local/bin/trae-cn",
      "/opt/Trae CN/bin/trae-cn",
    )
  }
  if (searchPath !== "") {
    for (const directory of searchPath.split(platform === "win32" ? ";" : delimiter).filter(Boolean)) {
      if (!/(^|[\\/])trae( cn)?([\\/]|$)/i.test(directory)) continue
      let current = resolve(directory)
      for (let depth = 0; depth < 7; depth += 1) {
        candidates.push(...traeCliNames(platform).map((name) => join(current, "bin", name)))
        const parent = dirname(current)
        if (parent === current) break
        current = parent
      }
    }
  }
  const executable = candidates.find((candidate) => isExecutableFile(candidate, platform))
  return executable === undefined ? undefined : { executable, probeVersion: true }
}

export const makeTraeCnConnector = (paths: HarnessConnectionPaths, baseUrl = OPENAI_BASE_URL) => defineConnector({
  id: "trae-cn",
  name: "Trae CN",
  executable: "trae-cn",
  fallbackInstallation: (searchPath) => findTraeInstallation({ searchPath }),
  versionArguments: ["--version"],
  skillInstallationTarget: "trae-user",
  configurationFiles: [paths.trae],
  selectedModel: readOr(paths.trae, "{}\n").pipe(Effect.map((source) => {
    const model = valueAt(jsonObject(source), ["model"])
    return typeof model === "string"
      ? Schema.decodeUnknownOption(ProviderModelIdSchema)(model)
      : Option.none()
  })),
  connect: (spec) => Effect.gen(function* () {
    const source = yield* readOr(paths.trae, "{}\n")
    const value = jsonObject(source)
    const previous = valueAt(value, ["model"])
    const changes: Array<readonly [ReadonlyArray<string>, unknown]> = [
      [["provider"], "magnitude"],
      [["name"], "Magnitude"],
      [["api"], "openai-completions"],
      [["baseUrl"], baseUrl],
      [["apiKey"], LOCAL_TOKEN],
      [["models"], traeModels(spec.models)],
    ]
    if (Option.isSome(spec.model)) changes.push([["model"], spec.model.value])
    yield* writeIfChanged(paths.trae, source, updateJsonc(source, changes))
    return Option.map(spec.model, () => ({
      model: typeof previous === "string" ? Option.some(previous) : Option.none(),
    }))
  }),
  disconnect: (spec) => Effect.gen(function* () {
    const source = yield* readOr(paths.trae, "{}\n")
    const value = jsonObject(source)
    if (valueAt(value, ["provider"]) !== "magnitude" && valueAt(value, ["baseUrl"]) !== baseUrl) return
    const without = removeJsoncPaths(source, [
      ["provider"], ["name"], ["api"], ["baseUrl"], ["apiKey"], ["models"],
    ])
    const currentModel = valueAt(value, ["model"])
    const next = typeof currentModel === "string" && Option.isSome(spec.restore)
      ? Option.match(spec.restore.value.model, {
          onNone: () => removeJsoncPaths(without, [["model"]]),
          onSome: (model) => updateJsonc(without, [[["model"], model]]),
        })
      : without
    yield* writeIfChanged(paths.trae, source, next)
  }),
})

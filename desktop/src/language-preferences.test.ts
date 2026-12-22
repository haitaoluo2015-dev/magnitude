import { NodeContext } from "@effect/platform-node"
import { Effect } from "effect"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { makeLanguagePreferences } from "@magnitudedev/daemon-management/desktop-native"

it("defaults to the system language and persists language without replacing other configuration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "magnitude-language-"))
  const make = () => Effect.runPromise(makeLanguagePreferences(directory).pipe(Effect.provide(NodeContext.layer)))
  try {
    const preferences = await make()
    expect(await Effect.runPromise(preferences.read)).toBe("system")
    const path = join(directory, "config.json")
    await writeFile(path, JSON.stringify({ autoDownloadUpdates: false, appearance: "dark", extra: { value: 42 } }))
    for (const language of ["en", "zh-CN", "system"] as const) {
      await Effect.runPromise(preferences.write(language))
      expect(await Effect.runPromise((await make()).read)).toBe(language)
      expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ language, autoDownloadUpdates: false, appearance: "dark", extra: { value: 42 } })
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it("reports unreadable language settings without modifying configuration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "magnitude-language-"))
  const path = join(directory, "config.json")
  try {
    const preferences = await Effect.runPromise(makeLanguagePreferences(directory).pipe(Effect.provide(NodeContext.layer)))
    await writeFile(path, '{"language":"invalid"}')
    expect((await Effect.runPromise(preferences.read.pipe(Effect.either)))._tag).toBe("Left")
    expect(await readFile(path, "utf8")).toBe('{"language":"invalid"}')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

import { Command } from "@commander-js/extra-typings"
import { registerApplicationCommand } from "./commands/application"
import { registerDocsCommand } from "./commands/docs"
import { registerCompletionCommand } from "./commands/completion"
import { registerStatusCommand } from "./commands/status"
import { registerServeCommand } from "./commands/serve"
import { registerInferenceCommands } from "./commands/inference"
import { registerConnectionsCommand } from "./commands/connections"

export const createProgram = (): Command => {
  const program = new Command()
    .name("magnitude")
    // Keep root `-v, --version` from consuming options passed to subcommands (e.g. `_verify-windows-installation --version <semver>`).
    .enablePositionalOptions()
    .option("-v, --version", "Print the Magnitude version")

  registerApplicationCommand(program)
  registerStatusCommand(program)
  // Release probe for the signed CLI's native database and runtime.
  program.command("native-runtime-check", { hidden: true })
    .action(() => import("./commands/native-runtime-check").then(({ runNativeRuntimeCheck }) => runNativeRuntimeCheck()))
  registerServeCommand(program)
  // Run as root to convert a server set up before the CLI-only install: `--unit` by the package's install step,
  // and with no option by the converted unit's ExecStartPre.
  program.command("_convert-server", { hidden: true }).option("--unit")
    .action(options => import("./startup/convert-server").then(({ runConvertServer }) => runConvertServer(options.unit === true)))
  registerInferenceCommands(program)
  registerConnectionsCommand(program)
  registerDocsCommand(program)
  registerCompletionCommand(program)
  program.command("_verify-windows-installation", { hidden: true })
    .argument("<offer>")
    .argument("<artifact>")
    .option("--version <version>")
    .argument("[selector]")
    .argument("[package]")
    .action(async (offer, artifact, selector, windowsPackage, options) => {
      const { verifyInstallationDownload } = await import("./startup/verify-installation")
      if (options.version) {
        await verifyInstallationDownload({ offer, artifact, version: options.version, package: selector ?? "windows-exe" })
      } else {
        await verifyInstallationDownload({ offer, artifact, channel: selector ?? "", package: windowsPackage ?? "windows-exe" })
      }
    })
  // Runs as root through sudo, or Polkit's installer wrapper. It validates the raw arguments itself instead of commander's parsing.

  program.command("_install-mac-application-update", { hidden: true }).argument("<request>").action(async (request: string) => {
    const { runMacApplicationInstallation } = await import("./startup/mac-installer")
    await runMacApplicationInstallation(request)
  })
  program.command("_install-mac-application", { hidden: true }).argument("<request>").action(async (request: string) => {
    const { runMacArchiveInstallation } = await import("./startup/mac-installer")
    await runMacArchiveInstallation(request)
  })
  program.command("_install-cli", { hidden: true }).action(async () => {
    const { runCliInstallation } = await import("./startup/install-cli")
    await runCliInstallation()
  })

  program.action(async (options) => {
    if (options.version) {
      const { CLI_VERSION } = await import("./version")
      process.stdout.write(`${CLI_VERSION}\n`)
    } else {
      program.outputHelp()
    }
  })

  return program
}

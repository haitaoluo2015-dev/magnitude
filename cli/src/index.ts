import { ignoreClosedOutput } from "./startup/closed-output"
import { createProgram } from "./program"

ignoreClosedOutput(process.stdout)

await createProgram().parseAsync()

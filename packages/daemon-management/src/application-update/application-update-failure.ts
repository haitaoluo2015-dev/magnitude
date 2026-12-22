import { Schema } from "effect"

/** An installation step refused or failed, carrying a sentence written for people. */
export class ApplicationUpdateFailed extends Schema.TaggedError<ApplicationUpdateFailed>()("ApplicationUpdateFailed", {
  message: Schema.String,
}) {}

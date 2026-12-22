import { Schema } from "effect"

export const LoginStartupState = Schema.Union(
  Schema.TaggedStruct("Enabled", {}),
  Schema.TaggedStruct("Disabled", {}),
  Schema.TaggedStruct("RequiresApproval", {}),
  Schema.TaggedStruct("Unavailable", { message: Schema.String }),
)
export type LoginStartupState = typeof LoginStartupState.Type

/** The process that owns ACN: the desktop app, or `magnitude serve`. */
export const ApplicationOwnerKind = Schema.Literal("Desktop", "Headless")
export type ApplicationOwnerKind = typeof ApplicationOwnerKind.Type
export const OwnerCapability = Schema.Literal("LaunchAtLogin", "RestartService", "Quit")
export type OwnerCapability = typeof OwnerCapability.Type

/** What the owner reports about itself; it sends a new state whenever any part changes. */
export const ApplicationOwnerState = Schema.Struct({
  owner: ApplicationOwnerKind,
  capabilities: Schema.Array(OwnerCapability),
  loginStartup: Schema.optionalWith(LoginStartupState, { as: "Option", exact: true }),
})
export type ApplicationOwnerState = typeof ApplicationOwnerState.Type

export const OwnerRequest = Schema.Union(
  Schema.TaggedStruct("SetLoginStartup", { enabled: Schema.Boolean }),
  /** Restarts the whole application, which applies settings read at startup. */
  Schema.TaggedStruct("RestartService", {}),
  Schema.TaggedStruct("Quit", {}),
)
export type OwnerRequest = typeof OwnerRequest.Type

export const OwnerReply = Schema.Union(
  Schema.TaggedStruct("Done", {}),
  Schema.TaggedStruct("Unsupported", {}),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
)
export type OwnerReply = typeof OwnerReply.Type

export class ApplicationOwnerUnavailable extends Schema.TaggedError<ApplicationOwnerUnavailable>()("ApplicationOwnerUnavailable", {
  message: Schema.String,
}) {}
export class OwnerRequestUnsupported extends Schema.TaggedError<OwnerRequestUnsupported>()("OwnerRequestUnsupported", {
  request: Schema.String,
}) {}
export class OwnerRequestFailed extends Schema.TaggedError<OwnerRequestFailed>()("OwnerRequestFailed", {
  message: Schema.String,
}) {}

import { Schema } from "effect"

/** Where models, repository metadata and search results are downloaded from. */
export const ModelDownloadSourceSchema = Schema.Literal("huggingface", "hf-mirror", "modelscope", "custom")
export type ModelDownloadSource = Schema.Schema.Type<typeof ModelDownloadSourceSchema>

export const DEFAULT_MODEL_DOWNLOAD_SOURCE: ModelDownloadSource = "huggingface"

/** The Hub endpoint each built-in download source speaks to. */
export const MODEL_DOWNLOAD_SOURCE_ENDPOINTS = {
  huggingface: "https://huggingface.co",
  "hf-mirror": "https://hf-mirror.com",
  modelscope: "https://www.modelscope.cn",
} as const

export const normalizeDownloadSourceEndpoint = (raw: string): string => raw.trim().replace(/\/+$/, "")

/** Returns why `raw` is not a usable mirror base URL, or `undefined` when it is. */
export const downloadSourceEndpointError = (raw: string): string | undefined => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "Enter the URL of the mirror to use."
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return "Enter a full URL, such as https://hf-mirror.com."
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "The mirror URL must start with https:// or http://."
  if (url.username.length > 0 || url.password.length > 0) return "The mirror URL must not include a user name or password."
  if (url.search.length > 0 || url.hash.length > 0 || trimmed.includes("?") || trimmed.includes("#")) {
    return "The mirror URL must not include a query string or fragment."
  }
  if (normalizeDownloadSourceEndpoint(trimmed).length === 0) return "Enter the URL of the mirror to use."
  return undefined
}

/** The endpoint a saved source uses, falling back to Hugging Face when a custom URL is unusable. */
export const endpointForDownloadSource = (
  source: ModelDownloadSource,
  customEndpoint?: string | null,
): string => {
  if (source !== "custom") return MODEL_DOWNLOAD_SOURCE_ENDPOINTS[source]
  const normalized = normalizeDownloadSourceEndpoint(customEndpoint ?? "")
  return downloadSourceEndpointError(normalized) === undefined
    ? normalized
    : MODEL_DOWNLOAD_SOURCE_ENDPOINTS.huggingface
}

/** `HF_ENDPOINT` overrides the saved choice, matching the Hugging Face ecosystem convention. */
export const effectiveDownloadSourceEndpoint = (
  saved: { readonly source: ModelDownloadSource; readonly customEndpoint?: string | null },
  environment: Readonly<Record<string, string | undefined>>,
): string => {
  const envEndpoint = environment.HF_ENDPOINT?.trim()
  if (envEndpoint && envEndpoint.length > 0) return normalizeDownloadSourceEndpoint(envEndpoint)
  return endpointForDownloadSource(saved.source, saved.customEndpoint)
}

/** The custom endpoint when one was saved, even if the active source is currently a built-in one. */
export const savedCustomDownloadSourceEndpoint = (
  source: ModelDownloadSource,
  customEndpoint?: string | null,
): string | undefined => {
  const normalized = normalizeDownloadSourceEndpoint(customEndpoint ?? "")
  return normalized.length > 0 ? normalized : undefined
}

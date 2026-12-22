import { describe, expect, it } from "vitest"
import {
  downloadSourceEndpointError,
  effectiveDownloadSourceEndpoint,
  endpointForDownloadSource,
  normalizeDownloadSourceEndpoint,
} from "./download-source"

describe("model download source endpoints", () => {
  it("maps built-in sources to their Hub endpoints", () => {
    expect(endpointForDownloadSource("huggingface")).toBe("https://huggingface.co")
    expect(endpointForDownloadSource("hf-mirror")).toBe("https://hf-mirror.com")
    expect(endpointForDownloadSource("modelscope")).toBe("https://www.modelscope.cn")
  })

  it("normalizes and validates custom mirror URLs", () => {
    expect(downloadSourceEndpointError("")).toBeDefined()
    expect(downloadSourceEndpointError("hf-mirror.com")).toBeDefined()
    expect(downloadSourceEndpointError("ftp://hf-mirror.com")).toBeDefined()
    expect(downloadSourceEndpointError("https://user:pass@hf-mirror.com")).toBeDefined()
    expect(downloadSourceEndpointError("https://hf-mirror.com/?x=1")).toBeDefined()
    expect(downloadSourceEndpointError("https://hf-mirror.com/")).toBeUndefined()
    expect(downloadSourceEndpointError("http://127.0.0.1:8080")).toBeUndefined()
    expect(normalizeDownloadSourceEndpoint(" https://mirror.example.cn/// ")).toBe("https://mirror.example.cn")
    expect(endpointForDownloadSource("custom", "https://mirror.example.cn/")).toBe("https://mirror.example.cn")
  })

  it("falls back to Hugging Face for an unusable saved custom mirror", () => {
    expect(endpointForDownloadSource("custom", undefined)).toBe("https://huggingface.co")
    expect(endpointForDownloadSource("custom", "not a url")).toBe("https://huggingface.co")
  })

  it("prefers HF_ENDPOINT over the saved source", () => {
    expect(effectiveDownloadSourceEndpoint({ source: "modelscope" }, { HF_ENDPOINT: "https://hf-mirror.com/" }))
      .toBe("https://hf-mirror.com")
    expect(effectiveDownloadSourceEndpoint({ source: "modelscope" }, { HF_ENDPOINT: "  " }))
      .toBe("https://www.modelscope.cn")
    expect(effectiveDownloadSourceEndpoint({ source: "custom", customEndpoint: "https://mirror.example.cn/" }, {}))
      .toBe("https://mirror.example.cn")
  })
})

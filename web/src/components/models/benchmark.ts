import { Option } from "effect"
import type { MachineMeasurement, MachineMeasurementPhase } from "@magnitudedev/sdk"
import { formatDateTime, translate as t } from "../../i18n"

export const HARDWARE_BENCHMARK_TITLE = "Benchmarking your hardware"

const phaseSubtitle: Record<MachineMeasurementPhase, string> = {
  Baseline: "Testing baseline compute",
  MemoryAndStorage: "Testing memory and SSD speed",
  TokenGeneration: "Testing token generation speed",
  PromptProcessing: "Testing prompt processing speed",
  LongContextAttention: "Testing long-context attention",
}

/** Shared status view for the hardware benchmark across onboarding and the Models empty state. */
export interface HardwareBenchmarkView {
  readonly title: string
  readonly subtitle: string
  readonly percent: number | null
  readonly fraction: number | null
  readonly failed: boolean
}

const retryLabel = (retryAt: number): string => {
  const formatted = formatDateTime(retryAt, { hour: "numeric", minute: "2-digit" })
  return t("Could not benchmark hardware · retrying at {time}", { time: formatted })
}

/** Live catalog ranking progress once hardware measurement has finished (`measured` of `rungs`). */
export interface RankingProgress {
  readonly measured: number
  readonly rungs: number
}

/**
 * Standardized benchmark state while recommendations are still settling. Returns `null` once recommendations are
 * settled (`picksComplete` or full `complete`).
 */
export const hardwareBenchmarkView = (
  measurement: MachineMeasurement | null,
  settled: boolean,
  hasGpu = true,
  ranking?: RankingProgress,
): HardwareBenchmarkView | null => {
  if (settled) return null
  const title = t(HARDWARE_BENCHMARK_TITLE)
  if (measurement === null) {
    return {
      title,
      subtitle: t(phaseSubtitle.Baseline),
      percent: 0,
      fraction: 0,
      failed: false,
    }
  }
  switch (measurement._tag) {
    case "Unmeasured":
      return {
        title,
        subtitle: hasGpu ? t("Waiting for your GPU to be free") : t("Waiting for your machine to be ready"),
        percent: null,
        fraction: null,
        failed: false,
      }
    case "Measuring": {
      const progress = Option.getOrNull(measurement.progress)
      const fraction = progress ? Math.min(1, Math.max(0, progress.completed / progress.total)) : 0
      return {
        title,
        subtitle: progress ? t(phaseSubtitle[progress.phase]) : t(phaseSubtitle.Baseline),
        percent: Math.round(fraction * 100),
        fraction,
        failed: false,
      }
    }
    case "Measured": {
      const hasCounts = ranking !== undefined && ranking.rungs > 0
      const measured = hasCounts ? Math.min(ranking.rungs, Math.max(0, ranking.measured)) : 0
      const fraction = hasCounts ? measured / ranking.rungs : 1
      return {
        title,
        subtitle: hasCounts
          ? t("Ranking models for your machine · {measured} / {total}", { measured, total: ranking.rungs })
          : t("Ranking models for your machine"),
        percent: Math.round(fraction * 100),
        fraction,
        failed: false,
      }
    }
    case "Failed":
      return {
        title,
        subtitle: retryLabel(measurement.retryAt),
        percent: null,
        fraction: null,
        failed: true,
      }
  }
}

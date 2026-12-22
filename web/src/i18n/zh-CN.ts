import { common } from "./zh-CN/common"
import { settings } from "./zh-CN/settings"
import { models } from "./zh-CN/models"
import { chat } from "./zh-CN/chat"

/** English source text to Simplified Chinese. Missing entries fall back to English. */
export const zhCN: Record<string, string> = {
  ...common,
  ...settings,
  ...models,
  ...chat,
}

import type { DesktopLanguage } from "./language"

const en = {
  quit: "Quit Magnitude",
  about: "About Magnitude",
  settingsEllipsis: "Settings…",
  commandLineTool: "Command-line Tool",
  installCommand: "Install magnitude Command…",
  removeCommand: "Remove magnitude Command…",
  file: "File",
  edit: "Edit",
  view: "View",
  models: "Models",
  chat: "Chat",
  connections: "Connections",
  usage: "Usage",
  settings: "Settings",
  window: "Window",
  addToDictionary: "Add to Dictionary",
  copyLink: "Copy Link",
  serviceRunning: "Service running",
  serviceNeedsAttention: "Service needs attention",
  stoppingMagnitude: "Stopping Magnitude…",
  serviceStarting: "Service starting…",
  modelStatusUnavailable: "Model status unavailable",
  openMagnitude: "Open Magnitude",
  stopModel: "Stop Model",
  windowUnavailable: "Window unavailable · Open Magnitude to retry",
} as const

export type DesktopMessageKey = keyof typeof en

const zhCN: Record<DesktopMessageKey, string> = {
  quit: "退出 Magnitude",
  about: "关于 Magnitude",
  settingsEllipsis: "设置…",
  commandLineTool: "命令行工具",
  installCommand: "安装 magnitude 命令…",
  removeCommand: "移除 magnitude 命令…",
  file: "文件",
  edit: "编辑",
  view: "视图",
  models: "模型",
  chat: "聊天",
  connections: "连接",
  usage: "用量",
  settings: "设置",
  window: "窗口",
  addToDictionary: "添加到词典",
  copyLink: "复制链接",
  serviceRunning: "服务运行中",
  serviceNeedsAttention: "服务需要处理",
  stoppingMagnitude: "正在停止 Magnitude…",
  serviceStarting: "服务启动中…",
  modelStatusUnavailable: "模型状态不可用",
  openMagnitude: "打开 Magnitude",
  stopModel: "停止模型",
  windowUnavailable: "窗口不可用 · 打开 Magnitude 重试",
}

export const desktopMessages: Record<DesktopLanguage, Record<DesktopMessageKey, string>> = {
  en,
  "zh-CN": zhCN,
}

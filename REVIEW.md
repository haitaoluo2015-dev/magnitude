# Magnitude 仓库审阅报告

审阅对象：`magnitude`（`main`，提交 `d91ac54`），TypeScript + Rust 单体仓库（Bun workspaces + Turbo + Cargo workspace）。
范围：架构与模块边界、构建与依赖、测试与 CI、代码质量、性能与资源、安全、文档与上手。
方式：仅静态阅读与分析，未修改任何代码。

标注：`快` = 快速见效（小时级、低风险）；`排期` = 需要排期的工程改造。

## 0. 规模与基线数据

| 维度 | 数值 |
| --- | --- |
| 跟踪文件 | 5,837 |
| TypeScript/TSX | 1,329 文件 / 191,395 行 |
| Rust | 1,598 文件 / 1,542,824 行 |
| Rust crate（Cargo.lock） | 606 个 package / 569 个不同名字，其中 34 个名字出现多个版本 |
| Bun workspace | 25 个（cli、desktop、web、inference、integrations/pi、packages/×21） |
| GitHub Actions | 19 个 workflow / 3,387 行 |
| TS 测试文件 | 426（vitest 风格 54 个用 `vi.`，`bun:test` 3 个） |
| Rust 测试 | 7,857 个 `#[test]`，201 个 `#[ignore]` |
| 仓库体积 | `.git` 66MB，其中入库媒体 42MB |

总体判断：工程质量在同类项目中偏高——API 契约有 OpenAPI 生成与 `check-generated` 守卫、SDK 有边界构建校验、发布流程有 preflight/candidate/裁剪与签名验证、本地服务的 Host 校验与 API key 模型设计严谨、`AGENTS.md` 把工程原则写成了可执行约束。**最大的短板不在代码本身，而在质量闸门：CI 只覆盖了很小一部分类型检查与测试，Rust 侧几乎没有 PR 级校验，而依赖与文档层存在明显的"双权威"漂移。**

---

## 1. P0：破坏交付可信度，应优先处理

### P0-1 约 45% 的 TS 测试从未在 CI 执行　`排期`（先做 1/3，其余排期）

**问题**：CI 只有 4 个 workflow 会触发测试，覆盖面是写死的子集：

- [integrations.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/integrations.yml#L43-L48)：`packages/sdk`、`daemon-management`、`release`、`acn-protocol`，加 `cli/src/harness-connections`、`cli/src/commands`。
- [desktop-native.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/desktop-native.yml#L89-L214)：desktop 与 daemon-management 的若干具体文件。
- [hosted-update-acceptance.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/hosted-update-acceptance.yml#L247-L301)：更新链路的具体文件。

完全没有 CI 执行入口的包（测试文件数）：`web`(56)、`packages/acn`(47)、`client-common`(28)、`storage`(17)、`utils`(16)、`icn`(8)、`event-engine`(8)、`agent`(7)、`effect-query`(3)、`openapi-effect`(3)、`markdown-cst`(1)，合计 **194 个 / 426 个 ≈ 45%**。此外 `bun run test:release-bootstrap` 也不在任何 workflow 中。

**影响**：`packages/acn` 是桌面/CLI 服务的实际运行时代码（102 个源文件，release 时由 `packages/acn/src/binary.ts` 编译成 `magnitude-service`），它的 47 个测试从未被执行；`web` 的 56 个测试同理。回归只能靠发布前的整体验收发现，缺陷发现成本被推到最晚一环。

**建议**：
1. 增加一个统一 `test` 任务：`turbo.json` 声明 `test`（`dependsOn: ["^build"]`、`outputs: []`），CI 用 `turbo run test --filter='...[origin/main]'` 或直接全量，跑所有包自带的 `vitest run`。
2. 把 `vitest.workspace.ts` 改成 `test.projects`（见 P0-4）后，用一个根级 `vitest run` 覆盖全部包，避免维护"哪些包在 CI 里跑"的清单。
3. 分层：PR 上跑受影响包的单测（分钟级），主分支/夜间跑全量。

**涉及**：`.github/workflows/*.yml`、`turbo.json`、`vitest.workspace.ts`、各包 `package.json`。

---

### P0-2 CI 只对 8/22 个 workspace 做类型检查，Electron 主进程从不被检查　`快`

**问题**：22 个 workspace 声明了 `typecheck` 脚本，CI 只调用了 8 个：[release-checks.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/release-checks.yml#L82-L89)（icn-protocol、release、cli、sdk、icn、acn）+ [integrations.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/integrations.yml#L38-L40)（version、release）。`web`、`client-common`、`daemon-management`、`storage`、`agent`、`acn-protocol`、`utils`、`harness-connections`、`event-engine`、`effect-query`、`openapi-effect` 都没有被 CI 类型检查。

更严重的是 [desktop/package.json](file:///workspace/magnitude-vqtnrk2s/desktop/package.json) 根本没有 `typecheck` 脚本，`desktop/tsconfig.json` 只服务于编辑器；Electron 主进程（[desktop/src/main.ts](file:///workspace/magnitude-vqtnrk2s/desktop/src/main.ts) 等 55 个文件）经由 electron-vite/esbuild 编译，**esbuild 不做类型检查**，等于整块代码没有任何类型校验。`packages/generate-id`、`packages/markdown-cst`、`inference/scripts` 同理。

**影响**：类型错误可以合入 `main`，直到打包或运行时才暴露；恰好是最活跃的大包（web 188 文件、daemon-management 182、client-common 88）在裸奔。

**建议**：CI 里用根级 `bun run typecheck`（已经是 `tsc scripts… && turbo typecheck`）替代手写的 8 行清单；给 `desktop`、`generate-id`、`markdown-cst` 补 `typecheck` 脚本，让 turbo 自动覆盖。清单越少越好——这就是现有 `turbo typecheck` 已经解决的问题。

**涉及**：`.github/workflows/release-checks.yml`、`desktop/package.json`、`packages/generate-id/package.json`、`packages/markdown-cst/package.json`、`turbo.json`。

---

### P0-3 Rust 侧在 PR 上没有任何 lint / test / format 校验　`快`（clippy+fmt）→ `排期`（分片测试）

**问题**：`cargo clippy` 只在 [release.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/release.yml#L208-L209)（发布时）跑；`cargo test` 只在 [model-store-volumes.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/model-store-volumes.yml) 与 desktop-native 的一个模块上跑；全仓没有 `rustfmt --check`（`rust-toolchain.toml` 装了 rustfmt 组件但无处使用）。PR 上唯一的 Rust 编译发生在 `icn:check-generated` 内部——它 `cargo run -p magnitude-service-api`（[packages/icn-protocol/scripts/generate.ts](file:///workspace/magnitude-vqtnrk2s/packages/icn-protocol/scripts/generate.ts#L27-L42)），只覆盖 service-api 这一条依赖链。

**影响**：154 万行 Rust 的 PR 只保证"service-api 能编译"。workspace 里 `[workspace.lints]` 明确 deny 了 `unused_must_use`、`disallowed_methods`、`large_stack_frames`（[inference/Cargo.toml](file:///workspace/magnitude-vqtnrk2s/inference/Cargo.toml#L126-L131)），但这些 deny 只会在发布时生效——即"红线在最后一道关卡才拦"，与 `inference/AGENTS.md` 声称的 "Clippy blocks" 不一致。

**建议**：
1. PR 加 `cargo clippy --locked --workspace --all-targets` + `cargo fmt --check`（Linux 单平台即可，先解决 90% 的问题；Metal/CUDA 相关可分平台按路径过滤）。
2. `cargo test` 按 crate 分片：先用 `--no-run` + 受影响 crate 的 `-p` 测试，夜间跑全量 `--workspace`。
3. 若编译时间不可接受，用现有 `sccache` 缓存（`.github/actions/build-cache`）配合 PR 级缓存写权限。

**涉及**：`.github/workflows/`（新增 `rust-checks.yml`）、`inference/Cargo.toml`、`inference/clippy.toml`。

---

### P0-4 两套测试运行器并存，且 `packages/utils` 内部互斥　`快`

**问题**：
- 根 [package.json](file:///workspace/magnitude-vqtnrk2s/package.json#L26) 的 `test` 是 `bun test`；各包是 `bunx --bun vitest run`。`turbo.json` 没有 `test` 任务，所以没有任何统一入口。
- 54 个测试文件使用 vitest 专有 API（`vi.fn`/`vi.mock`/`vi.hoisted`），3 个文件 `import { … } from "bun:test"`（`packages/utils/src/context-format.test.ts`、`log-file.test.ts`、`packages/markdown-cst/src/incremental.test.ts`）。
- `packages/utils` 同时包含两类：[process-groups/exact-process.test.ts](file:///workspace/magnitude-vqtnrk2s/packages/utils/src/process-groups/exact-process.test.ts#L5) 使用 `vi`/`vi.mock`，而同包的 `test` 脚本是 `bun test` → **任何一个运行器都无法跑通这个包的全部测试**。
- [vitest.workspace.ts](file:///workspace/magnitude-vqtnrk2s/vitest.workspace.ts) 只列了 12 个工程，缺 `web`、`desktop`、`event-engine`、`effect-query`、`openapi-effect`、`icn`、`icn-protocol`、`markdown-cst`、`integrations/pi`；且 vitest 3.2 已把 workspace 文件标记为废弃，应改为 `test.projects`。

**影响**：同一份代码"怎么跑测试"有三四种答案，且都只覆盖一部分；上面 P0-1 的漏跑正是因为没有一个权威入口。

**建议**：统一到 vitest。把 3 个 `bun:test` 文件改为 vitest 导入，删除 `packages/utils` 的 `bun test`；根 `test` 改为 `vitest run`（用 `test.projects` 全量枚举），`turbo.json` 增加 `test` 任务；删除伪造的 workspace 文件改为根 `vitest.config.ts` 的 `projects`。

**涉及**：`package.json`、`turbo.json`、`vitest.workspace.ts`、`packages/utils/package.json`、3 个 `bun:test` 文件。

---

### P0-5 依赖声明与真实引用脱节（Bun 侧），被 hoisted linker 掩盖　`快`

**问题**（用脚本比对每个 workspace 的 import 与自身 `package.json` 声明，命中如下）：

| 包 | 使用但未声明 |
| --- | --- |
| `packages/daemon-management` | `@effect/platform-node`（12 处，如 [previous-installation-live.ts](file:///workspace/magnitude-vqtnrk2s/packages/daemon-management/src/desktop-native/previous-installation-live.ts#L1)） |
| `packages/utils`、`packages/harness-connections` | `@effect/platform-node` |
| `packages/client-common` | `@effect-atom/atom`、`vitest` |
| `packages/release` | `@effect/rpc` |
| `packages/markdown-cst` | `micromark-extension-math`、`micromark-util-types` |
| `cli`、`desktop`、`web`、`packages/acn`、`packages/launcher` | `vitest`（都在脚本里执行 `vitest run`） |
| `web` | `remark`、`remark-gfm`（[markdown.tsx](file:///workspace/magnitude-vqtnrk2s/web/src/components/chat/markdown.tsx#L3)，声明在根 `dependencies`） |
| `packages/release`（脚本） | `mdast-util-from-markdown`（声明在根） |

根 `dependencies` 中 [beautiful-mermaid](file:///workspace/magnitude-vqtnrk2s/package.json#L77)、`remark-parse`、`remark-wiki-link` 全仓零引用；`@opentelemetry/exporter-trace-otlp-http`、`@types/mdast`、`eslint`、`@eslint/js`、`typescript-eslint` 同样零/近零引用（eslint 三件套见 P1-1）。

[bunfig.toml](file:///workspace/magnitude-vqtnrk2s/bunfig.toml) 设了 `linker = "hoisted"`，所以这些缺失依赖在本地"碰巧能跑"。一旦切到 isolated linker、把某个包单独构建/发布，或依赖树变化，就会立刻断掉。

**影响**：依赖图不可信 → 构建脆弱；零引用的根依赖是无谓的供应链暴露面（`beautiful-mermaid` 还带一组传递依赖）。

**建议**：
1. 把上表缺失声明补到各包；把 web 实际使用的 `remark*` 移到 `web/package.json`；把脚本用到的 `mdast-util-from-markdown` 移到 `packages/release`。
2. 删除根 `dependencies` 中零引用的包。
3. 增加一个"依赖完整性"校验脚本（类似已有的 [scripts/check-sdk-boundary.ts](file:///workspace/magnitude-vqtnrk2s/scripts/check-sdk-boundary.ts)），或在 CI 用 `bun install --linker=isolated --frozen-lockfile` 跑一条单独的 lane 来暴露隐式依赖。
4. 长期：用 Bun catalog（`workspaces.catalog`）收敛 `effect`/`@effect/*` 的版本声明。当前 `@effect/platform` 同时出现 `^0.96.0`(17 次)/`0.96.1`/`^0.96.1`，`effect` 同时 `^3.21.2`(14 次)/`3.21.2`(8 次)，靠根 `resolutions` 强行统一，声明与实际不一致。

**涉及**：`package.json`、`bunfig.toml`、`web/package.json`、`packages/{daemon-management,utils,harness-connections,client-common,release,markdown-cst,acn,launcher}/package.json`、`desktop/package.json`、`cli/package.json`。

---

## 2. P1：明确的工程债，需要排期

### P1-1 全仓没有 lint，也没有格式化　`快`

**问题**：根 `devDependencies` 有 `eslint@^10.6.0`、`@eslint/js@^10.0.1`、`typescript-eslint@^8.62.1`，但仓库里**没有任何 ESLint 配置文件，也没有 `lint` 脚本，CI 不跑 lint**；没有 Prettier/Biome。漂移已经可见：

- 引号风格分裂：`packages/storage` 27 个文件单引号 / 32 个双引号；`packages/utils` 20 / 32；`cli/src` 85 个双引号但有 1 个例外（[cli/src/version.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/version.ts)）。
- 模块写法分裂：`packages/icn` 的 import 带 `.js` 后缀，其它包不带（[packages/icn/src/index.ts](file:///workspace/magnitude-vqtnrk2s/packages/icn/src/index.ts)）。
- 唯一一处 `eslint-disable` 注释（[packages/utils/src/fsm/define.ts](file:///workspace/magnitude-vqtnrk2s/packages/utils/src/fsm/define.ts#L3)）实际不会生效。

**影响**：P1-2 的架构约束因此无法自动执行；代码评审要处理风格噪声；新人无法靠工具对齐规范（CONTRIBUTING 只写了"aligned with codebase patterns"）。

**建议**：加 `eslint.config.js`（flat config，先用 `@typescript-eslint` recommended 类型感知规则 + 专用于架构边界的 `no-restricted-imports`），加 Biome 或 Prettier 做格式化，`turbo.json` 加 `lint`/`format:check` 任务，CI 一条命令接入。首次格式化建议单独一个 commit，避免污染后续 diff。

**涉及**：根 `package.json`、新增 `eslint.config.js`、`turbo.json`、`.github/workflows/release-checks.yml`。

---

### P1-2 `AGENTS.md` 的边界条款没有执行手段，且已经被违反　`快`（用 P1-1 的 lint 规则落地）

**问题**：[cli/AGENTS.md](file:///workspace/magnitude-vqtnrk2s/cli/AGENTS.md#L11) 明确"Never import ACN, protocol, agent, AI, provider, storage, or inference-engine packages directly"，仅豁免 `daemon-management` 与 `harness-connections`。实际有 4 个非测试文件直接 import storage：

- [cli/src/commands/native-runtime-check.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/commands/native-runtime-check.ts#L2)
- [cli/src/commands/inference-runtime.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/commands/inference-runtime.ts#L33)
- [cli/src/commands/serve-runtime.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/commands/serve-runtime.ts#L7)
- [cli/src/server/local-harness-connections.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/server/local-harness-connections.ts#L6)

同时 [tsconfig.json](file:///workspace/magnitude-vqtnrk2s/tsconfig.json#L13-L32) 的 `paths` 只映射了 12 个包（缺 `@magnitude/markdown-cst`、`@magnitudedev/logger`、`@magnitudedev/launcher`、`@magnitudedev/openapi-effect`、`@magnitudedev/icn-protocol` 等），而 `web/tsconfig.json`、`desktop/tsconfig.json`、`web/vite.config.ts`、`web/vitest.config.ts` 又各自重复维护路径别名——新增一个包要改 3 处以上，漏改就靠运行时才发现。

**影响**：文档承诺的模块边界与代码实际不符；"单点所有权"在配置层就已经破了。

**建议**：把 AGENTS.md 的禁则写成 ESLint `no-restricted-imports`（按目录覆盖），CI 失败即视为违反；路径别名收敛到一处（例如让各包 `exports` 成为唯一真相，tsconfig 只保留根 `paths` 作为编辑器兜底，或引入 `tsconfig` 生成脚本）。

**涉及**：`cli/AGENTS.md`、`cli/src/commands/*`、`cli/src/server/*`、`tsconfig.json`、`web/tsconfig.json`、`desktop/tsconfig.json`、`web/vite.config.ts`。

---

### P1-3 Rust 依赖存在两套 OpenTelemetry 与两套 sha2，观测数据无法汇合　`排期`

**问题**：workspace 声明 `opentelemetry = 0.32.0`、`sha2 = "0.10.9"`（[inference/Cargo.toml](file:///workspace/magnitude-vqtnrk2s/inference/Cargo.toml#L188-L196)），但：

- `magnitude-engine` 及其 ~20 个 seismic/engine crate 硬钉 `sha2 = "=0.11.0"`，`engine` 与 `seismic/runtime` 硬钉 `opentelemetry = "0.33.0"`；
- `service/server` 使用 workspace 的 0.32 一套（`opentelemetry-*` 全 0.32）。

`Cargo.lock` 里因此同时存在：`opentelemetry 0.32+0.33`、`opentelemetry-http/otlp/proto/sdk` 各两份、`sha2 0.10.9+0.11.0`、`digest 0.10+0.11`、`block-buffer`/`crypto-common`/`cpufeatures` 各两份、`base64` 三个主版本、`syn 2+3`、`hashbrown 0.15+0.17`、`windows-sys 0.52/0.60/0.61`——34 个名字出现多版本。

**影响**：不只是编译时间与二进制的浪费。`opentelemetry` 的 `global` tracer/meter provider 是 crate 版本内的静态量，0.32 与 0.33 是**两套独立全局注册表**：[engine/src/telemetry.rs](file:///workspace/magnitude-vqtnrk2s/inference/engine/src/telemetry.rs#L58-L65) 自建 0.33 的 OTLP exporter，而服务侧用 0.32 初始化——同一个进程里 engine 的 span 与服务侧的 trace 无法进入同一条链路，也无法共享 sampler/resource。这正是 AGENTS.md 原则 2"不允许存在互相竞争的实现"的反例。

**建议**：
1. 把 `opentelemetry` 全族统一到单一版本，收敛到 `[workspace.dependencies]`（`tracing-opentelemetry` 的版本必须与所选 `opentelemetry` 匹配）。
2. `sha2` 统一到 0.11 或 0.10 其中一支，crate 内一律用 `sha2.workspace = true`，禁止 `"=x.y.z"` 硬钉。
3. 引入 `cargo deny`/`cargo tree -d` 检查，把"新增重复主版本"变成 CI 可见的信号（可先只报告不阻断）。
4. engine 的 telemetry 初始化应改为接收外部注入的 provider，而不是自建 exporter（观测初始化只应有一个 owner）。

**涉及**：`inference/Cargo.toml`、`inference/engine/Cargo.toml`、`inference/engine/*/Cargo.toml`、`inference/seismic/**/Cargo.toml`、`inference/engine/src/telemetry.rs`、`inference/service/server/src/*`。

---

### P1-4 版本与 changeset 作用域不一致，`@magnitude/markdown-cst` 会被单独版本化　`快`

**问题**：[.changeset/config.json](file:///workspace/magnitude-vqtnrk2s/.changeset/config.json) 用 `"ignore": ["@magnitudedev/!(cli)"]` 忽略除 CLI 外的所有内部包。但 [packages/markdown-cst/package.json](file:///workspace/magnitude-vqtnrk2s/packages/markdown-cst/package.json) 的名字是 `@magnitude/markdown-cst`（少一个 `dev`），不匹配该 glob，于是它不受 ignore 保护；其余 24 个 workspace 都是 `0.0.1`，只有 `packages/launcher`（`@magnitudedev/cli`）是 `0.3.49`。

顺便：`packages/markdown-cst` 在全仓**零引用**（不在任何 `package.json` 依赖、不在 `tsconfig` paths、不在 vitest 工程列表里），22 个文件、1 个测试从不运行。

**影响**：changesets 会要求为它写 changeset 并单独产出发布计划，与"只有 CLI 发布"的模式冲突；同时仓库里留着一整包死代码，违反原则 2（logic must earn its existence）。

**建议**：先确认 markdown-cst 是"未接入的功能"还是"遗留物"：前者改名为 `@magnitudedev/markdown-cst` 并接入使用点与 CI；后者删除整包（含 vitest/lock 收敛）。然后把 changeset 的 ignore 规则改为显式包名列表，避免 glob 与命名强耦合。

**涉及**：`.changeset/config.json`、`packages/markdown-cst/**`、`bun.lock`。

---

### P1-5 `packages/acn` 是主要运行时代码，却只在发布时才被真正构建/执行　`排期`

**问题**：`packages/acn`（102 个源文件）的唯一生产入口是 [packages/acn/src/binary.ts](file:///workspace/magnitude-vqtnrk2s/packages/acn/src/binary.ts)，由 [packages/release/scripts/build/acn.ts](file:///workspace/magnitude-vqtnrk2s/packages/release/scripts/build/acn.ts#L22-L89) 在 release 阶段用 Bun 编译成服务可执行文件，并注入 web app 与 ripgrep 资源。仓内没有任何其他包 import 它（`grep` 只命中根 `tsconfig.json` 的 paths 映射）。CI 里它只出现两次：desktop-native 的路径过滤、release-checks 的 `typecheck`。

**影响**：入口处的组装逻辑（web 资源嵌入、ripgrep 路径解析、Windows cwd 处理、命令行选项）只有发布时才被验证；一旦坏掉，最早在 release build 暴露，而 PR 阶段全绿。47 个测试文件同样从不执行（见 P0-1）。

**建议**：PR 里加一条 `bun run icn:build`（或至少 `Bun.build` 打一次 acn 入口 + 跑一次 `--help`/`--version` 冒烟），把"能不能组装出二进制"提前到分钟级反馈；把 `packages/acn` 的测试纳入 P0-1 的 test 任务。

**涉及**：`.github/workflows/`、`packages/release/scripts/build/acn.ts`、`packages/acn/src/binary.ts`。

---

### P1-6 文档与产品漂移：连接器缺一页，贡献者没有任何上手路径　`快`

**问题**：
- [registry.ts](file:///workspace/magnitude-vqtnrk2s/packages/harness-connections/src/registry.ts#L37-L50) 注册了 9 个连接器，含 `trae-cn`；README 与 `docs/integrations/*` 只描述 8 个（Pi、OpenCode、Hermes、OpenClaw、Codex、Claude Code、Oh My Pi、Cline）。全仓文档对 `trae` 零提及。
- [README.md](file:///workspace/magnitude-vqtnrk2s/README.md) 只有面向用户的内容，没有"从源码构建"；[CONTRIBUTING.md](file:///workspace/magnitude-vqtnrk2s/CONTRIBUTING.md) 只讲流程，没有任何命令（如何安装依赖、跑测试、跑本地服务、前置条件），也没提到 `AGENTS.md` 与 `docs/`；`uv`（mrig 需要）、`cargo`、`bun` 版本要求散落在 `AGENTS.md` 和 `inference/README.md` 里。CONTRIBUTING 还有拼写错误 `facilate`。
- `docs/docs.json` 的导航没有 contributor/architecture 分组；而 `inference/docs/` 下有完整的架构文档却没有对外入口。

**影响**：外部贡献者（本项目明确欢迎）第一次上手必须自己拼装 4 个文件里的碎片；新连接器容易漏文档。

**建议**：README 增加 "Development" 段（前置工具链 + `bun install` + `bun run dev` + `bun run typecheck/test` + `bun icn:build`），CONTRIBUTING 链接 `AGENTS.md`、`inference/README.md`、`inference/docs/`；补 `docs/integrations/trae-cn.mdx` 并加入 `docs.json`；把"连接器注册表 ↔ 文档页"做成一个校验脚本（注册表驱动），避免下次再漂移。

**涉及**：`README.md`、`CONTRIBUTING.md`、`docs/docs.json`、`docs/integrations/`、`packages/harness-connections/src/registry.ts`。

---

### P1-7 安全与治理缺口：无 SECURITY 策略、无依赖更新、issue 内容外发　`快`

**问题**：
- 无 `SECURITY.md`、`CODEOWNERS`；无 Dependabot/Renovate 配置。安全漏洞报告只能走公开 Issue。
- [issue-triage.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/issue-triage.yml#L36-L48) 会把每个新 Issue 的内容 POST 到第三方 `https://api.typesafe.ai/v1/systemone`。这与 README 强调的"nothing leaves your machine"形成对比，也让潜在漏洞细节流向第三方。
- 仓库带 [.github/actionlint.yaml](file:///workspace/magnitude-vqtnrk2s/.github/actionlint.yaml) 但**没有任何 workflow 运行 actionlint**，自托管 runner 标签拼错也无法被发现。
- 本地服务的安全模型本身是好的（Host 准入 [admitsRequestHost](file:///workspace/magnitude-vqtnrk2s/packages/acn/src/server.ts#L681-L688)、CORS 白名单 [isAllowedCorsOrigin](file:///workspace/magnitude-vqtnrk2s/packages/acn/src/server.ts#L193-L195)、远程 API key 校验 [server.ts#L572-L580](file:///workspace/magnitude-vqtnrk2s/packages/acn/src/server.ts#L572-L580)）——这点应保持并写进文档。

**影响**：漏洞披露路径缺失；第三方外发缺少声明与开关；CI 配置错误只能靠失败重跑发现。

**建议**：加 `SECURITY.md`（私密披露渠道）与 Dependabot（bun + cargo 两组 ecosystem，或 Renovate 以支持 workspace）；issue-triage 增加"敏感关键词/安全模板时跳过外发"的分支，并在文档声明；CI 增加 `actionlint` + `zizmor`（workflow 静态检查）。

**涉及**：新增 `SECURITY.md`、`.github/dependabot.yml`、`.github/workflows/*`。

---

### P1-8 `packages/storage` 的 test 脚本硬编码文件清单，漏跑 3 个测试　`快`

**问题**：[packages/storage/package.json](file:///workspace/magnitude-vqtnrk2s/packages/storage/package.json) 的 `test` 逐个列出 14 个测试文件，而包内有 17 个；`src/auth/storage.test.ts`、`src/config/download-source.test.ts`、`src/session/stored-event.test.ts` 永远不被执行（该包也没有 `vitest.config.ts`）。

**影响**：静默漏测；且这种"手写文件清单"会随新增文件持续腐化（同类的还有 8 个包完全没有 vitest 配置：storage、event-engine、effect-query、openapi-effect、icn、icn-protocol、utils、markdown-cst）。

**建议**：改成 `bunx --bun vitest run`（配 `include: ["src/**/*.test.ts"]` 的配置），删除文件清单；顺手补齐上述 8 个包的 vitest 配置。

**涉及**：`packages/storage/package.json`、`packages/storage/vitest.config.ts`（新增）、其余 7 包。

---

### P1-9 大文件/大函数集中区，改动的回归半径过大　`排期`

**问题**：

| 位置 | 规模 |
| --- | --- |
| [inference/engine/executor/src/mesh/sharded.rs](file:///workspace/magnitude-vqtnrk2s/inference/engine/executor/src/mesh/sharded.rs) | 38,481 行 / 1.7MB 单文件 |
| [inference/engine/kernels/tests/routed.rs](file:///workspace/magnitude-vqtnrk2s/inference/engine/kernels/tests/routed.rs) | 21,988 行 |
| [cli/src/commands/serve-runtime.ts](file:///workspace/magnitude-vqtnrk2s/cli/src/commands/serve-runtime.ts) | 单函数 `runServe` 约 180 行、60+ 个顺序绑定的局部量 |
| [packages/acn/src/server.ts](file:///workspace/magnitude-vqtnrk2s/packages/acn/src/server.ts) | 1,163 行，含 5 种协议的网关与 CORS/鉴权/生命周期 |
| [packages/event-engine/src/engine.ts](file:///workspace/magnitude-vqtnrk2s/packages/event-engine/src/engine.ts) | 1,222 行 |

**影响**：`sharded.rs` 是 MoE 分片执行的核心，任何改动都会触碰一个 38k 行文件（编译单元大、评审不可读、merge 冲突高发）；`runServe` 这种"线性 composition root"无法单测，只能靠整机验收。

**建议**：`sharded.rs` 按职责拆分（放置决策 / 传输 / 调度 / 统计分开），先做纯移动不改行为；`runServe` 抽出 `resolveProfile`、`resolveUpdates`、`resolveContinuation` 等具名步骤，让每个步骤可单测；`packages/acn/src/server.ts` 的网关（openai/anthropic/codex/hermes）抽成独立模块。

**涉及**：上述文件。

---

## 3. P2：值得做，但可以排到后面

### P2-1 Turbo 配置与真实构建路径脱节　`快`

`turbo.json` 只有 `build`/`typecheck`/`dev`：没有 `test`、`lint`；`build.outputs` 只声明 `dist/**`、`bin/**`，但 `desktop` 的 `electron-vite build` 输出到 `out/`，`inference` 的 `build-local.ts` 输出到 `target/`，命中缓存时这些产物不会被恢复；`typecheck` 也没有 `dependsOn`。而实际上 CI 从不调用 `turbo build`（走 `build:release`），`turbo dev` 也不被根 `dev`（`scripts/dev.ts`）使用。建议：补齐任务与 outputs，或明确"turbo 仅用于 typecheck"，删掉无效配置。**涉及**：`turbo.json`、`desktop/package.json`、`inference/package.json`。

### P2-2 `engine` 依赖 `service/utils`，service 子树不再是 engine 的上层　`排期`

`magnitude-engine` 直接使用 `magnitude-service-utils` 的 `worker_ipc`/`process`/`blocking`（[worker/preparation.rs](file:///workspace/magnitude-vqtnrk2s/inference/engine/src/worker/preparation.rs#L27)、[worker/transport.rs](file:///workspace/magnitude-vqtnrk2s/inference/engine/src/worker/transport.rs#L271-L290)），而 `service/server` 又依赖 `magnitude-engine`。这些"进程/IPC/稀疏文件"工具是双方共用的基础设施，却放在 `service/` 下。建议像 `magnitude-ggml` 一样抽一个中立 crate（如 `magnitude-platform`）承载 `process`/`worker_ipc`/`sparse_file`/`blocking`，让 `engine`、`service`、`seismic` 同层依赖它。**涉及**：`inference/service/utils/**`、`inference/engine/**`、`inference/Cargo.toml`。

### P2-3 仓库体积：42MB 媒体入库，其中 7.8MB 文件重复两份　`快`

`docs/demo9-9.gif` 与 `assets/readme/demo9-9.gif` 是字节相同的两个 7.8MB 文件（md5 `266a496e…`）；另有 `docs/maglocaldemo.gif` 9.0MB、两个 mp4 共 8.8MB。`.git` 已达 66MB。建议：媒体放到 docs 站点的托管/CDN 或 Git LFS，重复文件改为引用一处；`docs/videos/` 的 mp4 是否需要在仓库内也可评估。**涉及**：`docs/*.gif`、`docs/videos/`、`assets/readme/`、`assets/benchmarks/`。

### P2-4 `.gitignore` 无锚点模式会误伤同名目录　`快`

`dist`、`sessions`、`specs`、`bugs`、`qa`、`jobs`、`notes`、`handoffs`、`campaigns` 都没有前导 `/`，会匹配任意层级。未来新增 `packages/x/src/sessions/` 之类的目录会被静默忽略。建议改成 `/sessions`、`/specs` 等根锚定写法（`dist` 可保留但建议显式列出各包输出目录）。**涉及**：`.gitignore`。

### P2-5 Electron `sandbox: false`　`排期`

[desktop/src/main.ts](file:///workspace/magnitude-vqtnrk2s/desktop/src/main.ts#L556) 的 `webPreferences` 已正确设置 `contextIsolation: true`、`nodeIntegration: false`，但 `sandbox: false`；preload 里引入了 `effect`、`@effect/rpc`、`client-common` 等一整套运行时，这是关掉 sandbox 的常见原因。建议评估：把 preload 精简为纯 `ipcRenderer` 桥（重逻辑留主进程），即可开启 `sandbox: true`，获得渲染进程的 OS 级隔离。**涉及**：`desktop/src/main.ts`、`desktop/src/preload.ts`、`desktop/src/electron-rpc.ts`。

### P2-6 根 `package.json` 存在断链脚本　`快`

`"tbench": "bun run evals/tbench/cli.ts"` 指向不存在的路径（仓库无 `evals/`）。建议删除或补上。顺带核对：其余脚本引用的 `scripts/*.ts` 均存在。**涉及**：`package.json`。

### P2-7 CI 成本倒挂：PR 触发全平台 release 构建，却没有单测　`排期`

[release-checks.yml](file:///workspace/magnitude-vqtnrk2s/.github/workflows/release-checks.yml#L24-L36) 在任何 `cli/**`、`packages/**`、`inference/**` 变更时触发，并 `needs: [static, integrations]` 后调用 `release-build`（6 个 host 的完整产物 + 发布候选验收）。反馈周期长、成本高，却拦不住本可由单测/类型检查发现的问题。建议按改动面分层：静态检查（全量，分钟级）→ 受影响的单元测试 → 单平台构建 → 多平台产物（仅 main/标签/手动）。**涉及**：`.github/workflows/release-checks.yml`、`release-build.yml`。

### P2-8 6 个 `patchedDependencies` 的维护风险　`排期`

[package.json](file:///workspace/magnitude-vqtnrk2s/package.json#L93-L100) 补丁了 6 个依赖，其中 [patches/just-git@1.7.0.patch](file:///workspace/magnitude-vqtnrk2s/patches/just-git@1.7.0.patch) 直接修改依赖的**压缩后 `dist/index.js`**：任何一次依赖升级都会让补丁失效（表现为 install 失败或静默不生效），且无法评审。三个 `@betteroffice/*` 同为 0.5.1 也锁死了升级路径。建议：为每个补丁写下"为什么"和"何时可以移除"（放 `patches/README.md` 或注释），优先推动上游修复；对 dist 补丁考虑改用自己的薄封装替代。**涉及**：`patches/**`、`package.json`。

### P2-9 201 个 `#[ignore]` 测试没有归属说明　`排期`

Rust 侧 201 个被忽略的测试没有统一的登记处说明"谁在什么条件下运行它们"（`mrig`？特定硬件？）。建议：加一个 `inference/docs/ignored-tests.md` 或在 CI 里对 ignore 数量做快照，新增 ignore 需要在 PR 里说明理由——否则它们会慢慢变成"永远不会跑"的测试。**涉及**：`inference/**`、`AGENTS.md`。

### P2-10 无 CI 的 `inference/evaluation`（Python/mrig）与 `inference/scripts`　`快`

`mrig` 是 AGENTS.md 指定的唯一硬件校验入口（`uv run --project inference/evaluation mrig …`），但 `inference/tsconfig.json` 的 `scripts/typecheck`、`inference/package.json` 的 `scripts:test` 都不在 CI 里，Python 侧也没有 lint/类型检查。建议：CI 增加 `bun run --cwd inference scripts:typecheck` 与 Python 的 `ruff`/`pyright`（不需要硬件）。**涉及**：`inference/evaluation/pyproject.toml`、`inference/package.json`、`.github/workflows/`。

### P2-11 无效的 tsconfig 覆盖与重复配置　`快`

[packages/acn/tsconfig.json](file:///workspace/magnitude-vqtnrk2s/packages/acn/tsconfig.json) 显式关闭 `noUnusedLocals`/`noUnusedParameters`，但根 `tsconfig.json` 从未开启它们——这是一条"看起来在约束、实际无效"的配置，属于典型的 ceremony。`packages/markdown-cst/tsconfig.json` 还带 `outDir`/`rootDir` 却不产出构建。建议清理，并在根 tsconfig 统一开启 `noUnusedLocals`（分步：先 `noUnusedParameters`）。**涉及**：`packages/acn/tsconfig.json`、`packages/markdown-cst/tsconfig.json`、`tsconfig.json`。

---

## 4. 快速见效清单（建议一个迭代内完成）

1. **CI 补两行**：把 `bun run typecheck` 换成根级命令，覆盖 22 个 workspace，并给 `desktop` 补 `typecheck`（P0-2）。
2. **CI 补一个 job**：`cargo fmt --check` + `cargo clippy --workspace --all-targets`（P0-3 第一步）。
3. **统一测试入口**：3 个 `bun:test` 文件改 vitest，`packages/utils` 改 `vitest run`，根 `test` 改 `vitest run`，`turbo.json` 加 `test`（P0-4）。
4. **补依赖声明 + 删零引用依赖**（P0-5），并加一条 isolated-linker 校验 lane。
5. **接入 ESLint + 格式化**，先把 AGENTS.md 的 import 禁则写成规则（P1-1、P1-2）。
6. **修正 changeset ignore 规则**，明确 `markdown-cst` 去留（P1-4）。
7. **补 SECURITY.md / dependabot / actionlint**（P1-7）。
8. **补 README 开发段 + CONTRIBUTING 命令 + trae-cn 文档页**（P1-6）。
9. **修 `packages/storage` 测试脚本**与 8 个缺失的 vitest 配置（P1-8）。
10. **删 `tbench` 断链脚本、去重 7.8MB GIF、修 `.gitignore` 锚点**（P2-3、P2-4、P2-6）。

## 5. 需要排期的工程改造

1. **测试分层架构**：PR 跑受影响包单测（`turbo run test --filter='...[origin/main]'`），main/夜间跑全量 + `cargo test --workspace`；补齐 `packages/acn`、`web` 的执行入口（P0-1、P1-5）。
2. **CI 分层**：静态 → 单测 → 单平台构建 → 多平台产物，把 6 主机构建从"每个 PR"移到 main/标签（P2-7）。
3. **Rust 依赖统一**：opentelemetry 单版本、sha2 单版本、`workspace.dependencies` 为唯一来源，观测初始化单一 owner（P1-3）。
4. **边界可执行化**：ESLint 规则 + 依赖完整性脚本 + 连接器文档校验，把 AGENTS.md 的条文变成 CI 信号（P1-2、P1-6）。
5. **拆分热点**：`sharded.rs`、`runServe`、`acn/server.ts`、`event-engine/engine.ts`（P1-9）。
6. **服务基础库中立化**：`service/utils` → `magnitude-platform`（P2-2）。
7. **Electron 加固**：preload 瘦身 + `sandbox: true`（P2-5）。
8. **仓库瘦身**：媒体迁移/LFS（P2-3）。

---

## 6. 值得保留的做法（避免改造时破坏）

- `packages/icn-protocol` 的 OpenAPI 生成 + `icn:check-generated` 守卫，是"生成物与真相源不漂移"的正确形态。
- [scripts/check-sdk-boundary.ts](file:///workspace/magnitude-vqtnrk2s/scripts/check-sdk-boundary.ts) 用 `Bun.build` 的 metafile 校验 SDK 的浏览器纯净性——比人工 review 可靠。
- 本地服务的安全模型（Host 准入、CORS 白名单、远程 API key、容器内非特权 + 去 setuid）设计完整且有测试。
- 发布链路（preflight → candidate 验收 → 签名/公证验证 → 发布 → 回写元数据）具备幂等与失败诊断产物。
- `inference/AGENTS.md` 的"检查成本阶梯 / 只为决策而跑 / 正确性优先于计时"是可复用的工程纪律，建议把同样的分层思想搬到 TS 侧 CI。

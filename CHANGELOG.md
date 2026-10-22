# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。发版步骤见 `spec/tech-stack.md` 的「发版」一节。

## [Unreleased]

## [0.1.2] - 2026-10-22

### Fixed

- **命令行用法错也走结构化错误行**（0.1.1 真装验收暴露）：`--output-format bogus`、`--resume` 缺值、
  未知命令等此前各自 `console.error + process.exit`，绕开了错误分类器 ⇒ `json` / `stream-json` 档
  下 stdout 一个字节都没有。现在统一抛 `CliUsageError`，与运行期失败同一条
  `{"type":"error","code":"usage","retryable":false,"detail":"…"}` + 退出码 42。
- `--output-format` **缺值**时被判成非机读（`raw === undefined` 同时表示「flag 没出现」与
  「flag 出现但没给值」，而缺省回落 `text`）⇒ 现在算「要机读」。

## [0.1.1] - 2026-10-22

### Added

- `--output-format json|stream-json` 的 `result` 新增 `context_tokens` / `context_window`
  （本轮上下文水位与窗口大小，窗口来自压缩预算表）。此前 SDK 里已有 `contextTokens`，
  走 CLI 的脚本拿不到。
- 失败时（`json` / `stream-json` 档）stdout 会吐**一行结构化错误**：
  `{"type":"error","code":"config|network|timeout|auth|rate-limit|…","retryable":bool,"detail":"…"}`。
  `code` 与 `text` 档的错误分类同源，`retryable` 是**宿主视角**（值得重试吗）。
  **这是一处有意的契约变更**：此前失败时 stdout 一个字节都没有，脚本只能靠退出码猜原因。
- `ToolOutcome.success.unchanged`（SDK）与 `tool/result.unchanged`（事件）：工具可以自报
  「世界没有变，我在等」。两层重复检测据此豁免合法的轮询（等构建、等部署），
  并把这类调用的等待次数如实记进事件。
- MCP server 可以用 `structuredContent.unchanged === true` 自报同一件事（严格等于 `true`，
  字符串 `"true"` 不算；错误结果不认）。

### Fixed

- **合法的等待不再被判成死循环**：同工具同参数的轮询此前第 3 次就弹确认（`run` / headless 直接
  报错）、第 12 次被熔断。现在只要工具自报 `unchanged`，就不再计入重复链；等待也有上限
  （60 次）与两档提醒（30 / 55 次），到顶后仍由既有阈值收尾。
- **read-first 凭据按会话存活**：同一会话里先读后改，跨多轮 run 不再被要求重读；
  凭据按 `sessionId` 隔离，不会串到别的会话。
- **npm 包页不再是空白**：`packages/core/README.md` 与 `LICENSE` 现在复制进 `packages/core/dist`，
  `files` 字段也带上它们（npm 只自动收录**包目录**里的 README/LICENSE，而 core 是从 `dist` 发的）。
  `scripts/verify-sdk.ts` 与 `verify-install.ts` 各加一条判据，缺了直接红。

## [0.1.0] - 2026-10-21

首个公开版本，两个包都发布到公共 registry。

### Added

- `@daluo/core`（SDK）：`createAgentSession`（内存/文件会话）、`assembleTools`（16 个工具）、
  事件订阅（`session/created`、`message/user`、`prompt/system`、`context/injected`、`message/assistant`）
- `@daluo/cli`：`run` / `chat` / `tui` / `ls` / `config`，全局 `daluo` bin
- 两个包都声明 `engines.node >= 22.18.0`（用到 Node 原生 TypeScript 执行）

### 已知限制

- 0.1.0 的 npm 包页没有 README（发布前 README 还没进 `dist`），0.1.1 修
- Windows 未验：`verify-sdk.ts` 的真 PTY 探针在 `win32` 上跳过并打印理由

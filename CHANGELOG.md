# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。发版步骤见 `spec/tech-stack.md` 的「发版」一节。

## [Unreleased]

## [0.1.1] - 待发

### Fixed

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

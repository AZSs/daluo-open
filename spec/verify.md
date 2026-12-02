# 内置验证闭环（verify / run-skill-generator）

> 状态：**设计（2026-12-02）**。
> 一个完整能力：`verify` 判定「这次改动是否真的生效」并给证据；`run-skill-generator` 为项目生成
> 「怎么把应用跑起来并驱动」的项目级技能。两者都不靠「跑一遍测试就算验证」。

## 要解决什么

测试与类型检查证明的是「没弄坏别的」，**不证明改动真的生效**：

- 改了一个 CLI 子命令：测试全绿，但真跑一次可能直接报错（入口没接上）；
- 改了一个界面：测试全绿，但按钮点下去没反应；
- 改了提示词/技能正文：根本没有测试，只有「跑一次 agent 看它怎么做」。

这需要的是**运行时观察**：把应用跑起来、驱动到改动执行的地方、抓到看到的东西。缺的是一份
「怎么跑、怎么驱动、抓到什么才算证据」的知识，以及「这次该驱动哪一端」的判定。

## 用户故事

- 作为**改完想确认真的生效的人**，我要**验证驱动真实的一端并给可复核证据**，以便**不用在「测试绿了」和「它到底行不行」之间猜**。
- 作为**在大罗里做验证的 agent**，我要**知道这次改动该驱动终端、浏览器还是桌面**，以便**不白跑一端、也不把无关的东西当证据**。
- 作为**维护者**，我要**第一次验证就把「怎么跑起来」沉淀成项目技能**，以便**下一个会话不必重新摸索启动方式**。

**独立测试**：`packages/core/test/skill/verify-surface.test.ts`（端类型判定）、
`packages/core/test/skill/verify-skill.test.ts`（两个内置技能的正文与调用面）、
`packages/core/test/agent/web-verify.test.ts`、`packages/core/test/agent/desktop-verify.test.ts`
（按需 Playwright 的缺失路径、参数校验与 `external` 声明）。

## 验收场景

- AC-1：假设用默认内置表，当列出技能，则 `verify` 出现且来源是 `bundled`，正文含「终端 / 浏览器 / 桌面」三类面。
- AC-2：假设加载 `verify`，则正文明确禁止拿「跑测试 / 类型检查」当验证（这两件事证不了改动生效）。
- AC-3：假设加载 `verify`，则正文要求第一次验证时把「怎么跑起来、怎么驱动」写成 `.daluo/skills/verifier-<scope>/SKILL.md` 并复用。
- AC-4：假设改动只碰前端文件，当判定端类型，则得到 `web`；纯文档改动则 `skippable`（结论是 SKIP）。
- AC-5：假设用默认内置表，当渲染模型侧清单，则 `run-skill-generator` 不在其中（`disable-model-invocation`），但显式按名仍能加载。
- AC-6：假设加载 `run-skill-generator`，则正文要求产出 `SKILL.md` 与可提交的驱动脚本（`driver.mjs` 等），且完成判据含「在干净环境里启动并驱动过」。
- AC-7：假设调用 `verify` 时把改动路径作为参数（如 `packages/web/src/a.tsx`），当加载技能，则正文追加「本改动的面」并给出 `web`；假设只给文档路径，则结论处提示 `SKIP`。
- AC-8：假设本机没装 Playwright，当调用 `web_verify`，则返回**可行动的安装命令**而不是假装验证过；假设动作序列里有坏 `kind`/缺选择器/`fill` 缺值，则点名第几条；装了 Playwright 时驱动 url → 动作序列 → 截图并回结构化 `data`。
- AC-9：假设调用 `desktop_verify` 却没给 `appPath`，则直接报错；没装 Playwright 则回含 `electron` 前置说明的安装提示；动作序列坏 `kind` 点名第几条；装了 Playwright + Electron 时启动窗口 → 动作 → 截图并回结构化 `data`。
- AC-10：假设权限档是 `read-only`/`workspace`，当模型调用 `web_verify` 或 `desktop_verify`，则 policy 判为 `ask`（两者都声明了 `external`），不得静默放行任意 executablePath/args。

## 机制

### 1. 端类型判定（纯函数）

`端类型Of(改动的文件路径[]) → { surfaces, skippable }`。**唯一生产调用点**：`verify` 的代码钩子
（`skill/hooks.ts` 的 `verifyHook`）把参数里的路径交给它，并把结果拼进正文——正文只解释口径，不另写一份判定。

| 改动落在 | 面 | 怎么驱动 |
|---|---|---|
| `packages/web/**`、`webview`、`ui`、`renderer`、`*.tsx`、样式 | `web` | Playwright：打开页面、走一遍流程、截图 |
| `packages/cli/**`、`tui`、`bin/**`、`scripts/**` | `terminal` | 真跑命令，抓 stdout/stderr 与退出码 |
| `packages/desktop/**`、`electron` | `desktop` | 启动应用（或 mock 宿主）并驱动窗口 |
| 其它产品源码 | `library` | 从**包边界**调用公开导出，不在内部函数上写单元测试冒充 |
| 只有 `.md` / `.d.ts` | —— | **SKIP**（没有运行时面） |

**不参与判定**：测试与夹具（`.test.ts` / `test/` / `fixtures/`）——改测试不证明产品生效；`dist/` 产物——
改产物不等于改行为。只剩这些路径时结论是 SKIP。顺序固定 `web → terminal → desktop`（多端并列，不合并）。

**不默认成 web**：判不准时宁可 `library`。默认成 web 会产出与改动无关的「证据」，比不验证更坏。

### 2. `verify` 内置技能（正文）

- 序：取改动 → 判面（§1）→ 找项目的 `verifier-*` 技能 → 没有就写一份（`.daluo/skills/verifier-<scope>/SKILL.md`）
  → 跑起来 → 驱动 → 抓证据 → 给结论。
- **禁止**：跑测试/类型检查当验证、`import` 内部函数再 `console.log`（那是单元测试）、把「命令退出 0」当生效证据。
- 结论三态：`PASS`（带证据）/ `FAIL`（带现象）/ `SKIP`（没有运行时面）。
- 第一次生成的 `verifier-*` 技能必须写清**怎么启动**、**怎么驱动**（命令或脚本路径），供后续会话复用。
- 发现根只扫**会话工作目录**的 `.daluo/skills`：改动在子目录时，项目技能要么放根上，要么由用户显式加技能根；
  正文不承诺「子目录自动发现」。

### 3. 网页与桌面驱动 harness：`web_verify` / `desktop_verify`

- 形态：**原生 Playwright API，按需加载**（`import('playwright')`，装不上再试 `playwright-core`）。
- 为什么不选 Playwright MCP：要在用户侧配 server/端口，工具名随版本变；CLI（`npx playwright`）只能
  打开/截图，做不了「点一下再截图」的动作序列。
- 契约：`{ url, actions?: [{kind: 'click'|'fill'|'wait'|'text', selector, value?}], screenshot?, timeoutMs? }`
  → 落盘截图 + `data: {url,title,screenshot,consoleErrors,动作数}`。
- **没装 Playwright 时不静默降级**：回一段安装命令（`npm i -D playwright && npx playwright install chromium`），
  与 `repo_graph` 的「始终注册、给可行动错误」同一条口径。
- **桌面端**：`desktop_verify` 用 Playwright 的 `_electron`（同一个按需依赖）：`appPath` 指向应用 main 入口，
  等首窗 → click/fill/wait/text → 窗口截图；`executablePath` 可显式指定 Electron（本仓 `node_modules/electron`
  可能是占位，或用户要指定别的版本）。
- **必须剥掉 `ELECTRON_RUN_AS_NODE`**：从 Electron 应用（如 daluo 桌面端）里起的子进程会继承它，
  Electron 会退化成 node，Playwright 传的调试端口参数被当成未知选项——实跑踩过，报错只有一句 `bad option`。
- **两者都必须声明 `external: true`**：它们会启动本机进程 / 读任意 `file://` 并写截图。不声明时 policy 会走到
  「非路径工具放行」——read-only/workspace 档下等于不经确认执行任意程序（P0 审查发现）。
- 真浏览器/真 Electron 驱动属**冒烟**，不进 pre-commit；pre-commit 钉的是缺失依赖与参数校验。
  冒烟判据：`packages/core/test/agent/web-verify.smoke.test.ts`（本地页 → 点击 → 文本 → 截图 → 控制台错误）、
  `packages/core/test/agent/desktop-verify.smoke.test.ts`（最小 Electron 窗口 → 点击 → 文本 → 截图）。

### 4. `run-skill-generator` 内置技能（正文，默认不对模型可见）

- 目标：产出 `<unit>/.daluo/skills/run-<unit>/SKILL.md` + 驱动脚本（`driver.mjs` / `smoke.sh` / 内联 Playwright）。
- 完成判据：**在干净环境里启动并驱动过**、驱动脚本与技能一起提交、`SKILL.md` 把驱动方式作为首选路径。
- `disable-model-invocation: true`：它是「被明确要求时才写项目技能」的工具，不该被模型在日常任务里自动挑到。

## 边界情况

- **`verify` 跑不起来**（缺依赖/端口占用）：如实报 FAIL/证据缺口，并说明卡在哪；不静默降级成「跑测试」。
- **项目已有 `verifier-*` 技能**：优先用它；它过期（启动命令变了）时先更新它，再按新方式验证。
- **多端改动**：按 §1 的顺序逐端驱动；只驱动一端就在结论里明说「未覆盖 X 端」。
- **`run-skill-generator` 生成后应用仍启动失败**：不算完成；把失败现象写回技能或删掉它，不留一份跑不起来的技能。

## 非目标（明确排除）

- **自动生成/维护 Playwright 用例集**：生成的是**驱动脚本与知识**，不是回归测试套件。
- **给 `verify` 接 LLM 裁判**：结论由 agent 依据抓到的证据给，不引入第二套评审模型。
- **CI 集成**：`verify` 是本地/会话内的验证知识，不是流水线闸（流水线用测试与静态闸）。

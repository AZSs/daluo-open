# 命令注册表（斜杠命令）

> 状态：**accepted（实现与本文同批，2026-09-15）**。里程碑 M2-1（`TODO.md`「对齐 dsh Web 端」；
> `spec/web-desktop.md`：宿主能力，dsh 证据 `packages/interaction/commands/src/index.ts:314-315`）。

## Problem Statement

daluo 有 `skill` 工具（模型侧），但用户侧没有**斜杠命令**：用户在输入行敲 `/title 新名` 这类
**宿主动作**，目前只能退出会话跑 CLI 子命令。命令注册表是 UI 的宿主前置——composer 把 `/` 开头的行
交给注册表执行，**不发给模型**（dsh 原文语义：*without sending it to the model*）。

## Solution

### 决策 1：注册表在 core，执行面先接 CLI（HTTP 端点推迟到 UI 批次）

- core（`packages/core/src/session/commands.ts`）：`CommandRegistry`——
  `register({ name, description, handler, recordArgs? })` → 返回注销 disposer；
  `list()` → 按名排序的 descriptor；`execute(log, line)` → 解析并执行。
- CLI（chatLoop）：输入行以 `/` 开头 → 走 `registry.execute`（不进 `runner.run`）；其余照旧。
  HTTP 端点不做（M1-2/M1-3 同款结论：与 UI/API 面同批，单做是半截 API）。
- **名字校验 fail loud**：`/^[a-z][a-z0-9-]*$/`（不含斜杠/空白/大写）；重复注册同名 → throw。

### 决策 2：生命周期落事件（log-only，不包 turn、不进 messages）

对齐 dsh 的判据形态，两个新事件（契约演进，加 union 成员）：

| 事件 | 字段 | 时机 |
|---|---|---|
| `command/run` | `commandId`, `name`, `args?`, `source: 'user'` | handler 调用**前** append |
| `command/done` | `commandId`, `outcome: { kind: 'ok' \| 'error', message? }` | handler settle 后 append（抛错/中止 → `kind: 'error'`，错误信息即 message） |

- **log-only**：不进 `messages`（fold 对两事件 no-op——用户视角命令是宿主动作，不是对话内容），
  与 `session/renamed` 同类；`commandId`（`c-<uuid>`）配对 run/done。
- **admission miss 不落事件**：语法不对（不以 `/` 开头后的合法名字形态）或名字未注册 →
  `execute` 返回 `undefined`、**不 append 任何事件**（没进过 handler 就没有历史——dsh 同款）。
- `recordArgs: false` 可选（缺省 true）：声明了就不落 `args`（敏感命令的面）。
- **run 落盘失败 → 执行失败 fail loud**（事件都进不了日志，历史就断了）；done 落盘失败在
  handler 出错路径上**让位**给 handler 的错误（不覆盖真正的失败原因）。

### 决策 3：handler 签名与内置命令

- `handler: (ctx: { args: string, log: EventLog, registry: CommandRegistry }) => Promise<string>`
  ——返回值即 `command/done` 的 message（用户可读的结果文本）。
  `log` 让命令能做会话级动作（v1 的核心场景），`registry` 让 `/help` 这类自省命令存在。
- **内置命令**（判据的真跑载体，全部复用既有宿主能力、零新真相）：
  - `/help` —— 列出注册的命令（名字 + 描述）
  - `/title <新名>` —— `renameSession`（M1-3）
  - `/archive` / `/unarchive` —— `setArchived`（M1-3）
- 内置命令注册在 CLI 装配处（chatMain），core 只提供注册表本身——内置集是**产品决策**不是契约。

## Testing Decisions

- schema：两事件合法 fixture；坏样本（outcome.kind 非法、缺 commandId）fail loud；演进防线仍绿。
- fold：两事件 no-op（messages 不变，深比较）。
- 注册表：注册 → `list` 可见且按名排序；重名/坏名注册 throw；disposer 注销后不可见。
- execute（★ 判据链「注册 → 列出 → 执行 → 结果落事件」）：
  - `/name args` → `command/run`（含 args）→ handler 执行 → `command/done`（ok + message）；
    `EventLog.restore` 重放后两事件仍在（真持久化，非内存对象复用）。
  - handler 抛错 → `command/done` `kind: 'error'` + 错误信息，`execute` **不抛**（settle）。
  - 未知名 / 非 `/` 行 → `undefined` 且快照长度不变（不落事件）。
  - `recordArgs: false` → run 事件无 args 字段。
- CLI E2E（真文件）：`/title 新名` 真改会话标题（restore 后 title 在）；`/help` 输出含命令名；
  `/未知` 提示未找到且会话事件数不变；普通行照旧进模型。

## Out of Scope

- HTTP 端点（与 UI 批次同做）；命令的参数补全/建议（呈现层）；附件准入（daluo 附件是 M2-8，
  现在没有附件面）；agent 作用域分层/遮蔽（dsh 的 scoped layer——daluo v1 单主会话无此需求）。

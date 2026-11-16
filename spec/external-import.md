# 外部会话导入（Claude Code / Codex → daluo）

> 状态：**accepted（本片落地，2026-10-13）**。`TODO.md` 的 **`G3-06`**（来源 `F§2A6#6`）。
> 上游：sirius `packages/sirius/src/session/external-import.ts` + `claude-import.ts` + `codex-import.ts`
> + `external-import.sql.ts`（**双源扫描 / 去重 / resync / 分源统计**，元数据落 SQLite）。
> 实现：`packages/core/src/session/external-import.ts`；用户入口 `packages/cli/src/session.ts` 的
> `daluo session import`；事件契约见 `spec/session-event.md`（`session/imported`）。

## Problem Statement

换到 daluo 的人手里**有别的 harness 的历史**：Claude Code 的 `~/.claude/projects/<slug>/<uuid>.jsonl`、
Codex 的 `~/.codex/sessions/<年>/<月>/<日>/rollout-*.jsonl`。这些对话**进不了 daluo** ——
要么重讲一遍背景（贵、且丢细节），要么把那份历史当不存在（那正是「换 harness」最大的迁移成本）。
本仓此前**没有任何导入路径**（全仓 `导入` / `import` 0 命中）。

## Solution

### 决策 1：只映射**对话骨架**，映射不了的一律**按类型计数如实报出**

导入的产物是**合法 daluo 会话**（`EventLog.restore` 可读、请求可重建、工具调用有配对结果）——
不是「看起来像对话的一段文本」。映射表（形状**照真样本核对**，判据用合成夹具）：

| 源 | 映射成 | 跳过（并计数） |
|---|---|---|
| Claude `type=user/assistant` 的 `message.content` | `message/user`（文本）/ `message/assistant`（`text` / `tool_use` → tool-call） | 其它块（`unsupported-block`）、`thinking`（**思维链不进本仓日志**）、空内容（`empty`）、`isMeta`（`meta`）、缺 id/name 的 `tool_use`（`incomplete-tool-call`）、同一条消息里重复 id 的 `tool_use`（`duplicate-tool-call`） |
| Claude `tool_result` 块（塞在 user 轮的 content 里） | `tool/result`（`tool_use_id` → toolCallId；`toolUseResult` 优先作 output） | **孤儿**结果（没有对应调用 ⇒ `orphan-tool-result`：写进日志会被 `EventLog.append` 拒收）；同一调用的**第二条**结果（`duplicate-tool-result`） |
| Claude 其余顶层 `type` | — | 按 **type 名**计数（`mode` / `attachment` / `file-history-*` / `system` / `ai-title` / `queue-operation` …） |
| Codex `response_item.payload.type=message` | `message/user` / `message/assistant`（文本） | 非 user/assistant 的角色（`message/<role>`）、空内容 |
| Codex `function_call` / `function_call_output` | tool-call / `tool/result`（`call_id`；`arguments` 能 parse 就 parse） | 缺 `call_id`/`name` 的调用（`incomplete-tool-call`）、孤儿结果（同上）、同一调用的第二条结果（`duplicate-tool-result`） |
| Codex 其余 | — | 按名计数（`reasoning`（思维链）/ `event_msg` / `world_state` / `turn_context` / `token_usage_record` / `compacted` / `session_meta` …） |

**为什么「跳过」是设计而不是偷懒**：本仓没有的东西（思维链不进日志、附件字节、外部权限与快照记录）
**不编假事件去凑**；而「导入成功」这句话**不该让人以为全都在里面了** ⇒ 跳过的东西必须**列出来**
（CLI 输出一行 `跳过 N 条：<kind>×<count>…`）。同一格**不重复计数**（条目级 before/after 判定）。

**三类「表达不了」的调用形状**（`incomplete-tool-call` / `duplicate-tool-call` / `duplicate-tool-result`，
2026-11-14 随 issue #17 / #18 加入）：契约现在要求 `toolCallId`/`toolName` 非空、同消息 id 唯一、
一次调用一条结果。外部源不受我们控制，照着映射的话 `appendEvents` 会把**整批**拒掉——
一次脏块 = 一整份历史进不来。所以这三类逐条计数跳过（跳过之后它对应的结果自然落进
`orphan-tool-result`，两笔账对得上）。**这不是可选的礼貌**：把去重关掉的那次实测里，导入「成功」了，
但写出来的日志 `EventLog.restore` 当场抛「已有结果」——即决策 1 的「产物必须是合法会话」当场破。

### 决策 2：去重与 resync 靠**源身份 + 游标**，不靠猜内容

每次导入落一条 `session/imported`（`file` / `format` / `sourceSessionId?` / `entries` / `digest`），
`fold` 取**最新一条**为当前游标（last-wins）。再导入时（`--into <目标>`）：

1. 目标必须**是导入来的**（没有游标 ⇒ fail loud：**不往别人的会话里塞历史**）；
2. 源文件 basename 必须与游标记的一致（不同源不能 resync 到同一个目标）；
3. **已导入的那 `entries` 条逐条校验**（`digest`）——变了 ⇒ fail loud（**源被改写 ≠ 新内容**）；源比已导入的还短 ⇒ fail loud（被截短）；
4. 全都过 ⇒ **只追加新增**（`seq` 续、旧的不重复），并落一条新游标。

**先校验、后副作用**：上述任一条不过 ⇒ **目标一个字节都不动**（判据钉着：`readFile` 逐字节相同）。
**幂等**：源没变时再导入一次 ⇒ `imported = 0`、目标文件逐字节不变（去重的可观测形态）。

### 决策 3：入口是 `daluo session import`（薄壳），不碰 `run.ts`

```
daluo session import <源文件> [--from claude|codex] [--into <目标会话>]
```
- 不给 `--from` ⇒ **自动识别**（认不出 ⇒ fail loud，列出支持的两种源与 `--from` 的用法；**不猜**）；
- 不给 `--into` ⇒ 新造 `s-<ts>.jsonl`（与 run/chat/fork 同一命名约定，撞名递增避让）；
- `--from` / `--into` **缺值** ⇒ exit 42（不许静默退化成「没给」）；
- 与 `daluo session` 同档：**本地操作、不需要 LLM 凭证**（`run.ts` 只在 usage 文本里多一行，**零位移**）。

## 边界（如实记）

- **外部格式是它们的产品格式**，会随版本变。本片按**实测形状**映射；遇到不认识的条目**计数跳过**
  （不抛、也不猜）——导入是「尽力保真」，**不承诺等价**。
- **不导入的东西**：附件/图片字节、权限与审批记录、外部快照（file-history）、压缩摘要、token 账
  —— 一律计数跳过（要它们就得另立契约，本片不做）。
- **不合并**：导入是「这一份源 → 这一份目标」；同一个目标不做多源合并（`file` 必须一致）。
- **不自动发现**：不给路径就不去 `~/.claude` / `~/.codex` 扫描（本仓不做隐式读用户目录）。
  上游的「双源**扫描**」在本仓落成「**显式给路径** + 双源解析」——理由同 `daluo doctor` 的只读纪律。

## Testing Decisions

判据落 `packages/core/test/session/external-import.test.ts`（10 条，**合成夹具**——形状照真样本、
内容是我们自己的；真样本只做**人工复核**，不进仓）与 `packages/cli/test/session.test.ts`（+4 条）：

- 两种源分别映射（含 `tool_use` → tool-call、`tool_result` → tool/result、`function_call*` → 工具对）；
- **跳过按类型计数**逐条对齐（含 `thinking` / `reasoning` / `attachment` / 事件类）；
- **孤儿 tool_result** ⇒ 计数跳过（不写进日志）；
- 认不出格式 ⇒ fail loud；
- 导入后**真能用**：`EventLog.restore` + `foldToLlmMessages` 折出 `user/assistant/tool` 三态且工具调用有配对结果；
- **去重**（再导入一次 ⇒ 0 新增、逐字节不变）/ **resync**（源追加 ⇒ 只补新增、游标推进）/
  **源被改写**（fail loud + 目标未动）/ 目标不是导入来的（fail loud）；
- `digest` 的确定性（同内容同值）。

**变异（真跑，四条全红）**：**M1** 去掉 resync 的 digest 校验 ⇒ **1 红**；**M2** resync 不按游标切
（整份重导）⇒ **2 红**；**M3** Claude 的 `tool_result` 不查孤儿 ⇒ **1 红**；**M4** Codex 不映射
`function_call_output` ⇒ **1 红**。

**真样本人工复核**（只读、不落仓）：本机一份 12 MB 的 Codex rollout ⇒ 映射 **1743** 条 / 跳过 3835 条
（`event_msg×2397`、`reasoning×700`、`token_usage_record×700`、`message/developer×7` …）；
一份 Claude Code 会话 ⇒ 映射 **603** 条 / 跳过 **1262** 条（`attachment×566`、`thinking×255`、`ai-title×88` …），
导入产物 1.0 MB、折出的请求 `{user:24, assistant:311, tool:268}` ⇒ **真样本上也是「能读、能续跑」的会话**。

## 演进：源里的合法 JSON null 行按 `unknown-entry` 记账（2026-11-16，issue #31）

> 这一节已迁出（2026-11）：正文见 `external-import-history.md`（同名小节）。

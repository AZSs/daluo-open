# B1 CLI 完整形态（会话列表 + 错误分类 + 参数完善）

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 B B1——产品壳第一块。从「run/chat 单会话薄壳」到「能管理多会话的 CLI」。
> 完成判据（roadmap）：**CLI 能管理多会话**（`daluo ls` 列出历史会话 + 输出 logFile 供 `chat --resume` 续跑）。自审：产品壳真用上核心能力（ls 摘要经 EventLog.restore fold 态，非空壳重造）。

## Problem Statement

当前 `daluo` 只有 `run "<prompt>"` 与 `chat [--resume <log>]`——会话落在 `.daluo/sessions/s-<ts>.jsonl` 后没有视图：用户不知道有哪些历史会话、哪个在续跑什么任务；遇到错误只有一行 message，无法区分「缺配置 / 日志损坏 / 网络挂了 / 用法错了」，排障全靠猜。需要 CLI 完整形态：能**列出/管理多会话**，**错误分类给出可操作提示**，**参数/usage 完善**。

## Solution

### 1. `daluo ls`：会话列表（判据核心——管理多会话）

列出 `cwd/.daluo/sessions/*.jsonl` 的每个会话：

```
$ daluo ls
s-1690000000000.jsonl  会话 s-1690000000000  12 事件  2026-09-09T10:00  「读 data.txt 并告诉我内容」
s-1690000000001.jsonl  会话 s-1690000000001   3 事件  2026-09-09T09:30  「帮我写个脚本」    [corrupt]
```

- 每会话：logFile（basename）、sessionId、事件数、lastActive（mtime）、摘要（fold 态末条消息——user 原句或 assistant 文本，截断）。
- **摘要经 `EventLog.restore` fold 态取**（真用核心——不是自己 parse JSONL 拼凑）；单个会话损坏（restore throw）→ 标 `[corrupt]` 继续列其他，不中断整表。
- sort：lastActive desc。无会话 → 提示「无历史会话（.daluo/sessions 空）」。
- ls 输出 logFile 名供 `daluo chat --resume <logFile>` 续跑——闭环「管理多会话」。

### 2. 错误分类 + exit codes

CLI 顶层统一分类，每类可操作 hint + 稳定退出码（脚本可判）：

| kind | 识别 | exit | hint |
|---|---|---|---|
| `usage` | 缺命令/缺 prompt/未知命令 | 2 | usage 文本 |
| `config` | zod 缺 `DALUO_LLM_*`（loadLlmConfig throw 的 issue path） | 3 | 项目根 `.env` 或环境配 `DALUO_LLM_BASE_URL/API_KEY/MODEL` |
| `corrupt` | session log 损坏 / format version（EventLog restore throw） | 4 | 日志文件损坏（路径）；可忽略/删 |
| `network` | fetch 失败 / ECONNREFUSED / 连接 | 1 | 检查网络 / base URL |
| `timeout` | AbortError（超时） | 1 | 重试或调大超时 |
| `unknown` | 其他 | 1 | 错误 message |

- 纯函数 `classifyCliError(error)` 可测；`main` 接线统一打印 `daluo: <分类消息>` + hint，`process.exit(code)`。

### 3. 参数/usage 完善

- usage 文本列全命令：`daluo run "<prompt>"` / `daluo chat [--resume <log>]` / `daluo tui` / `daluo ls` /
  **`daluo usage [<会话文件>]`**（2026-09-14 加：会话 token 用量表，消费 `message/assistant.usage`——
  见 spec/session-event.md 演进节）/ `daluo mcp` / `daluo config`。
- run 无 prompt、未知命令 → usage（exit 2，fail loud——现状已如此，整理进 usage）。
- **flag 语义（2026-09-15 补）**：未知 `--flag` 按**布尔语义**处理、**不消费**后续位置参数
  （`--dry-run dir` 的 `dir` 仍是位置参数——只有显式注册的带值选项才吃值）；
  带值选项（如 `--resume`）**缺值一律报错 exit 2**，不静默降级成 flag
  （否则 `daluo run "问" --resume` 会静默开新会话，丢了 resume 意图——对齐 chat 的
  `--resume 文件不存在 → fail loud` 精神）。`parseCliArgs` 接受按命令注入的 `valueOptions`
  （如 workspace 的 `--title`/`--before`），子命令不另起第二套解析器。

### 配置管理的最小落点

roadmap B1 列「配置管理」——v1 落成**错误分类的 config 分支**（缺 key 给可操作的 `.env` 指引）。独立 `daluo config` 子命令/查看/编辑 UI 超判据，不做（记 Out of Scope）。

## Testing Decisions

- **在哪测**：`packages/cli/test/ls.test.ts`（7 用例）+ `packages/cli/test/errors.test.ts`（6 用例）（纯函数；vitest 根跑已含 cli）。
- **ls 测试**：seedSession（EventLog.append）造 2 会话 → listSessions 按 lastActive desc + fold 态末条消息摘要正确（末条 assistant text / user 原句两况）；空目录/目录不存在 → []；损坏文件 → 标 corrupt 且不中断其它会话；非 .jsonl 忽略。
- **错误分类测试**：真实错误形态——`loadLlmConfig({})` zod throw（config, exit 3）、`EventLog.restore` 损坏日志 throw（corrupt, exit 4）、`new Error('fetch failed', {cause: ECONNREFUSED})`（network, exit 1）、AbortError（timeout, exit 1）、unknown（exit 1）；非 Error 字符串兜底不崩。
- **接线**：run.ts 顶层 catch 用 classifyCliError 打印 hint + `process.exit(exitCode)`；usage（无命令/无 prompt/未知命令）exit 2。chat 的 `--resume` 文件不存在仍 throw → unknown（参数/文件环境错，不做 usage 特判）。
- **seam 确认**：listSessions(sessionsDir)/summarize/truncate + classifyCliError(error) 纯函数——不碰 process.cwd/exit，可注入可测；printSessions 是薄打印壳。

## Out of Scope

- TUI（B2）、server（B3）。
- 独立 `daluo config` 子命令（配置管理=config 错误提示，编辑 UI 后续）。
- ls 的全文 fold 摘要/过滤/分页（v1 末条消息采样够管理；大目录性能优化后续）。
- 会话删除/归档命令（roadmap 判据「管理多会话」= 列出 + 续跑，删除留后续）。

## Further Notes

- **真用核心**：ls 摘要经 EventLog.restore（fold/snapshot/state），不是空壳重造解析；corrupt 单会话容错是管理视图该有的韧性（ls 不该被一个坏会话炸掉整表）。
- 防糊弄：ls 测试断言「会话 A 的摘要 = A 会话 fold 态末条消息」，证明真从日志重放而非假列。

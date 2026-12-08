# P1 剩余项收口裁定（2026-11-20）

> 本文件是「P1 未实现项」的**逐条终局**：已做的给入口，不做的给理由、重估条件与证据指针。
> 背景与 24 条「部分实现」审计见 `.scratch/p1-partial-audit-2026-11-20.md`；P1 族按惯例不勾选，
> 实现状态只认各 spec 的演进节与本表。目标：不再有「既没做、也没写为什么不做的」条目。

## P1-74 IDE/SDK 嵌入（ACP 面已落，其余裁定）

| 子项 | 状态 | 依据 |
|---|---|---|
| ACP 最小面（initialize / session/new / session/prompt / session/cancel / session/load） | ✅ 已落 | `spec/acp.md`；`packages/cli/test/acp.test.ts` 8 例 |
| 权限往返 `session/request_permission` + 图片 prompt 块 | ✅ 已落 | 同上；限制（modify 不映射、allow-persist 不写设置）写进 spec |
| `fs/read_text_file` / `fs/write_text_file`、`terminal/*` 客户端能力 | **不做** | 这些是「agent 通过客户端读写」的能力面；本仓 agent 的工具在**宿主进程**本地执行（bash/edit/read 不经编辑器）。实现它们只会得到「声明支持但从不使用」的假能力。重估：真出现「工具必须落在编辑器沙箱里」的宿主 |
| `session/list` | **暂不做** | ACP 编辑器按 id 管理会话；本版 id 即日志文件名、可用 `session/load` 恢复。重估：编辑器侧出现「会话选择器」需求 |

## P1-73 桌面端机制面（8 项终局）

| 项 | 状态 | 依据 |
|---|---|---|
| 内嵌终端 / GoalBar | ✅ 早已在 | `spec/web-terminal.md`、`GoalBar.tsx` |
| 多会话标签 | ⛔ 2026-12-08 撤销 | 2026-11-20 曾落 Web 顶栏会话页签条（`sessionTabs.ts` + 3 例）；用户口径「顶部的标签栏，是不是也不需要了」⇒ 删掉（侧栏已承担切换/新建，且顶部已有「对话/轨迹」tab）；见 `spec/web-ui.md` 决策 88 撤销行 |
| Rewind（Web 侧） | ✅ 2026-11-20 | 右栏「回退」页签 + `/revert` 两条 HTTP；`workspace-rewind.md` |
| SideChat | ✅ 2026-11-20 | 旁路对话抽屉（独立新会话、建后归档、不写主日志）；`spec/side-chat.md` + 3 例 |
| Cockpit（驾驶舱） | **不做（待产品定义）** | 仓库内无 Cockpit 的需求描述（只有词），现有能力已被「轨迹页 + 右栏回退 + 团队/子智能体面板 + 目标条」覆盖；再造一页总览没有用户故事可验收。重估：出现明确的「一眼看全局」用户故事与字段清单 |
| 语音 | **不做** | 需要「麦克风采集 + STT 供应商 + 设备权限」三件外部依赖，本仓没有任何 STT 接入位；空壳语音按钮＝假 affordance。重估：确定 STT provider（本地 whisper 或云）并把音频采集接口纳入 spec |
| 系统集成（electron/tauri/tray） | **不做** | 大罗的载体是「浏览器 + 本机 serve」（`spec/web-transport.md`）；托盘/自动启动/系统通知属于**另立桌面壳产品**，不在 web 包内长。重估：产品决定出桌面安装包时单独立项 |

## P1-70 外部 hook（剩余）

- 已接：PreToolUse / PostToolUse / SessionStart / SessionEnd / Stop / SubagentStop / PreCompact（`external.ts` 事件闭集；判据 `session-hooks.test.ts` 等）。
- `UserPromptSubmit`：**不做**（本仓 prompt 注入有既有决策点，不在外部命令面开第二套）。
- 异步 hook（`{async:true}` + watchPaths）：**不做**（v1）——判定/阻断类事件必须**返回前**定下来（`external.ts` 头注①）；观察类事件（Stop/SessionEnd/PreCompact）已经不在关键路径上，异步化只买到极小的耗时，却让回执幂等与失败出声失去同步点。重估：真实 hook 脚本出现「秒级阻塞观察事件」的现场。

## 其它 P1 真缺口（审计表里的「缺件真不在」）

P1-09 两半（声明驱动 + 指纹复用）2026-11-20 已落；审查上下文完整性/结论通道**不做**（`permission-response.md`）。
P1-10 的 TTL + 审计摘要 2026-11-20 已落；一次性授权不做（工具级 allow-once 已覆盖）。
其余 20 条按 `.scratch/p1-partial-audit-2026-11-20.md` 的「判不做 + 重估条件」维持——每条都有
原 spec 的裁定与证据，不重复搬进本表。

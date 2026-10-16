# claudecode 设计深读（2026-10-14，cc2）

> 对象：`/Users/zhangzhi/Documents/myproject/claudecode`（**无 git**，泄露源码快照 2026-03-31；Bun + React/Ink；`src/` 1902 个 ts/tsx、~512k 行）。
> 图工具：`node scripts/code-graph.ts --root=.../claudecode --out=/tmp/cg-cc.json` → **1332 文件 / 47.6 万行 / 7531 符号 / 11163 import 边**，0.97s。
> 目录体量（按行）：`src/utils` 176.5k / `services` 53.6k / `tools` 42.5k / `ink` 15.8k / `hooks` 13.8k / `bridge` 12.6k / `cli` 11.9k / `commands` 9.9k。

## 0. 更新量盘点

- **无 git ⇒ 不可算「窗口内提交」**。与旧审计篇的差异：`G-cc-codex-opencode.md` 与 `spec/claude-reviews-claude.md`（2026-09-13，17 章 docs-vs-source 对账）**已经把「文档说了什么 / 哪些说法是错的」做完了**。
- 所以本片**不重复章节级对账**，只做**机制级深读**：读的是那两份都没展开的实现内部（缓存断裂判据、时间触发微压缩、慢操作探针、清理与保留期、请求面锁存）。
- 旧结论是否仍成立：`spec/claude-reviews-claude.md` 第一节「三类必须现查源码」**仍成立**——本片复核到的 `MIN_CACHE_MISS_TOKENS=2000`（`:120`）、`MAX_TRACKED_SOURCES=10`（`:107`）、`DEFAULT_CLEANUP_PERIOD_DAYS=30`（`utils/cleanup.ts`）都是它未收的。

## 1. 发现表

| 发现 | 上游证据（文件:行） | daluo 现状（实测） | 判决 | 建议 |
|---|---|---|---|---|
| **断裂「触发」锚在实测 cache_read 下降，指纹只作解释** | `services/api/promptCacheBreakDetection.ts:484-495`（`tokenDrop = prevCacheRead − cacheRead`；`cacheRead >= prev*0.95` 或 `drop < 2000` ⇒ **直接 return，不算断裂**）、`:574-585`（无客户端改动时的三种文案） | daluo 在**发请求前**就落 `prompt/cache-break`（`agent/request-step.ts:347-365`），判据纯指纹（`agent/cache-break.ts:120` `diffPromptFingerprints`）——**从不看 response 里的 `cachedTokens` 有没有真降** | **真缺口（半）** | 见 §2-1 |
| **断裂归因除「为什么」还要「是不是过期」** | 同文件 `:122-126`（`CACHE_TTL_5MIN_MS` / `CACHE_TTL_1HOUR_MS`）、`:458-463`（`Date.now() − 末条 assistant 时间戳`）、`:112-113`（haiku 排除）、`:574-583` | `agent/cache-break.ts` 全文件**无时间维度**（`grep "Date.now\|ts:"` 零命中）；`session/cache-observability.ts` 无 TTL/空闲概念 | **真缺口** | 见 §2-2 |
| **「我们自己刚做过」的预期下降必须有抑制通道** | 同文件 `:670-687` `notifyCacheDeletion`（置 `cacheDeletionsPending`）、`:466-478`（命中则**不报警**、进度重置）、`:688-699` `notifyCompaction`（把 `prevCacheReadTokens` 置 null ⇒ 下一次只建基线） | daluo 有 `compaction/reclaim` 事件（含 `beforeTokens/afterTokens`），但**没有**任何「本次命中率下降是预期」的标记；归因与回收两条线互不知道 | **真缺口** | 见 §2-3 |
| **缓存冷热决定「该不该现在动手回收」** | `services/compact/timeBasedMCConfig.ts:1-42`（gap > 60min ⇒ 服务端缓存**必然已过期**，前缀反正重写 ⇒ 先把旧工具结果清掉再发）、`services/compact/microCompact.ts:245-262`（时间触发**短路优先**，且此时**跳过** cached MC：编辑的前提是缓存还热） | daluo 的回收闸判据是**大小**：`session/reclaim-gate.ts:19-22` 绝对地板 2000 + 相对 5%，冷却按 **token 增长**（`:88-116`）；**全仓零时间维度** | **真缺口** | 见 §2-4 |
| **同步慢操作要有运行时探针（阈值 + 归因到调用点）** | `utils/slowOperations.ts:22-40`（阈值：env > dev 20ms > ant 300ms > `Infinity`）、`:110-141`（`AntSlowLogger` 在 `Symbol.dispose` 里结算）、`:52-66`（**只在真慢时**才格式化栈，取第一帧非本文件的调用者） | 全仓零命中：`rg "slowOperation\|慢操作\|SLOW_OPERATION"` 在 `packages`、`scripts` 均无 → 主线程被一次 8s 的 `JSON.stringify` 卡住时，`agent/stall-watchdog.ts` 只能说「停顿」，**说不出是谁** | **真缺口** | 见 §2-5 |
| **派生物要有保留期 + 让路用户的节流清理** | `utils/cleanup.ts:27`（`DEFAULT_CLEANUP_PERIOD_DAYS=30`，读 `settings.cleanupPeriodDays`）、`utils/backgroundHousekeeping.ts:26-40`（24h 周期 + 启动 10min 后才做 + **用户一分钟内动过就让路**）、同文件 import：清理 messages / tool-results / image caches / pastes / **陈旧子代理 worktree** / 旧版本 | daluo 的每项目派生全落在 `.daluo/{sessions,tool-results,snapshots/shadow.git,worktrees,index}`（`session/project-paths.ts:23-164`），**没有任何保留期/GC/体积上限**；`rg "保留期\|retention\|cleanupPeriod"` 在 TODO.md **零命中** | **真缺口** | 见 §2-6 |
| **请求面开关要「一旦发出就锁存」** | `services/api/claude.ts:1404-1452`（beta header / fast mode / cache editing / thinking-clear 四个 latch，注释原话：中途翻转会改服务端缓存键、炸 **50–70K token**；只在 `/clear`、`/compact` 清）、`:1444-1450`（**只从 agentic 查询锁存**，免得分类器调用把主线程翻掉）、`:1466-1471`（归因喂**锁存值**而非实时状态） | daluo 只有一条同向的：工具面**会话初冻结**（`G1-01`）；其余请求面输入（system 块、动态上下文块白名单）靠「追加式 + 不逐轮临时注入」的**纪律**，没有「一旦发出即锁存」的**机制**（`spec/llm-transport.md:323` 只写纪律） | **真缺口（通则缺一条机制）** | 见 §2-7 |

## 2. 真缺口建议（可直接贴进 TODO.md）

- [ ] **G1-54 缓存断裂判据改为「实测 cache_read 下降触发 + 指纹只作解释」** —— 现状：本仓在**发请求前**就落 `prompt/cache-break`（`agent/request-step.ts:347-365`），纯指纹判据（`agent/cache-break.ts:120`），**从不看 response 的 `cachedTokens` 是否真降** ⇒ 前缀改了但没打中缓存断点的场景会**假阳**（把「改了」说成「断了」）。**上游证据**：claudecode `services/api/promptCacheBreakDetection.ts:484-495` —— 触发条件是 `cacheRead < prev*0.95` **且** `drop ≥ MIN_CACHE_MISS_TOKENS(2000)`，指纹差异只用来**解释**已发生的下降；`:112-113` 还按模型排除（haiku 缓存行为不同，不参与）。**落法**：事件分两半——发送前落 `prompt/fingerprint`（现状内容，改名/改义），收到 usage 后**再**落 `prompt/cache-break`（带 `prevCacheRead/cacheRead/drop`），只有真降才产生断裂；`session/cache-observability.ts` 的 `breaksTotal` 随之只数真断裂。；来源：2026-10-14 claudecode 深读（promptCacheBreakDetection 触发口径）、1
- [ ] **G1-55 缓存断裂归因补「时效」这一维** —— 现状：`agent/cache-break.ts` 无时间字段，`session/cache-observability.ts` 无事效概念 ⇒ 空闲两小时回来那一次未命中，会被归成「无客户端改动」（= 什么都不报），而真实原因是**服务端 TTL 过期**。**上游证据**：claudecode `promptCacheBreakDetection.ts:122-126` 两条阈值（5min / 1h）、`:458-463` 用「末条 assistant 消息时间戳到现在」做间隔、`:574-583` 在无客户端改动时按间隔给三种文案（>1h / >5min / <5min 判「大概率服务端」）。**落法**：指纹里加 `sinceLastAssistantMs`（从日志末条 assistant 的 `ts` 推，不新增状态），断因枚举加 `ttl-maybe-expired-5m|1h` 与 `likely-server-side`；顺带给归因加降幅地板（与 §2-1 同提交）。；来源：2026-10-14 claudecode 深读（TTL 归因 + BQ「<5min 且无改动时 ~90% 是服务端」）、1
- [ ] **G1-56 「我们刚做过」的预期下降要有抑制通道（归因与回收接线）** —— 现状：本仓回收/压缩（`session/reclaim-gate.ts`、`session/compaction.ts`）会合法地让下一轮 `cachedTokens` 下降，但归因侧不知道 ⇒ 自己造的噪声被记成故障。**上游证据**：claudecode `promptCacheBreakDetection.ts:670-687` `notifyCacheDeletion`（置 `cacheDeletionsPending`，`:466-478` 命中则**明确不报警**并打一行「expected drop」）+ `:688-699` `notifyCompaction`（把上一轮读数置 null ⇒ 下一次只建基线，不比较）。**落法**：本仓已有 `compaction/reclaim` 事件 ⇒ 归因读日志时**看到本 SEQ 之后紧跟的回收/压缩**即视为预期下降（**不加新状态**，符合原则①）；同时回收侧在冷缓存时不再假装「一定会炸前缀」。；来源：2026-10-14 claudecode 深读（notifyCacheDeletion / notifyCompaction）、1
- [ ] **G1-57 回收闸补「缓存冷热」维度：冷的时候才清，热的时候别动** —— 现状：`session/reclaim-gate.ts` 的两个地板只回答「**回收量够不够大**」，冷却按 token 增长（`:88-116`）——**没有任何一处问「现在的前缀缓存还是热的吗」**；同一份清理在暖缓存下是负收益（炸前缀），在冷缓存下是纯收益（反正要重写）。**上游证据**：claudecode `services/compact/timeBasedMCConfig.ts:1-21`（gap 超过 60min ⇒ 服务端缓存**必然已过期**，清旧工具结果让重写的那一份变小）+ `services/compact/microCompact.ts:245-262`（时间触发短路优先，且**显式跳过**「编辑式微压缩」——编辑的前提是缓存还热）。**落法**：闸的输入加 `sinceLastAssistantMs`（同上从日志推）+ 服务端缓存期声明（缺省按 5min 保守，可配 1h）；冷 ⇒ 越过相对地板直接清（绝对地板保留），热 ⇒ 维持现状。；来源：2026-10-14 claudecode 深读（time-based microcompact）、1
- [ ] **G8-31 同步热路径的慢操作探针（阈值 + 归因到调用点 + 默认零开销）** —— 现状：全仓零命中（`rg "slowOperation\|SLOW_OPERATION"` 无）；会话一大，`JSON.stringify(历史)`/深拷贝/同步写盘会把主线程卡住数秒，`agent/stall-watchdog.ts` 只能报「停顿」，**点不出是谁**。**上游证据**：claudecode `utils/slowOperations.ts:22-40`（阈值 env > dev 20ms > ant 300ms > 其余 `Infinity` = 默认不测）+ `:110-141`（`using _ = slowLogging\`...\``，`Symbol.dispose` 结算；**只在真慢时**构描述、才读 `.stack`；`isLogging` 重入守卫防「日志慢 → 写日志 → 再测」自激）+ `:52-66`（取第一帧非本文件的调用者，报警指向真凶）。**落法**：`packages/core` 出一个 `slow.ts`（包装 `JSON.stringify` / 深冷冻 / `writeFileSync`），阈值走 `scripts/config-registry.ts` 登记，默认 `Infinity`（**不测=不花钱**），`--debug` 一类把它开起来；产物进现有 `cli/debug-channel.ts`，不改会话日志。；来源：2026-10-14 claudecode 深读（slowOperations）、1
- [ ] **G8-32 派生物的保留期与让路式后台清理** —— 现状：`.daluo/` 下 `sessions/`（每会话一条 append-only JSONL）、`tool-results/`（溢出产物）、`snapshots/shadow.git`、`worktrees/` **都没有保留期**（`rg "保留期\|retention\|cleanupPeriod"` 在 TODO.md 零命中）⇒ 用户长期使用后目录无界长。**上游证据**：claudecode `utils/cleanup.ts:27`（`DEFAULT_CLEANUP_PERIOD_DAYS=30`，可被 `settings.cleanupPeriodDays` 覆盖）+ `utils/backgroundHousekeeping.ts:26-40`（24h 周期、启动后 10min 才动、**用户一分钟内操作过就让路**；清理 messages / tool-results / image caches / pastes / **陈旧子代理 worktree** / 旧版本）。**边界（先定，否则不能动手）**：会话日志是**唯一真相**，默认**不删**——第一片只做「**派生物**」（`tool-results/` 溢出件、非当前项目的陈旧 worktree、索引缓存），且**只清有明确重建路径的**；真删会话日志必须显式配置 + 明示。；来源：2026-10-14 claudecode 深读（cleanup / backgroundHousekeeping）、1

（第 7 条锁存见 §6「值得借的设计」，本片只作**补注**：它没有独立可落点，落法是给 `spec/llm-transport.md:323` 的纪律配一条机制——把「已发出的请求面形状」登记成锁存值，动态开关改它时**当轮不生效、下个前缀段生效**。）

## 3. 查了但不是缺口（防下次重复劳动）

| 机制 | 上游 | daluo 实测 |
|---|---|---|
| 逐工具 schema 指纹 | `promptCacheBreakDetection.ts:180-196` 每工具一个 hash | **本仓更细**：`agent/cache-break.ts:85-93` 拆 `name:description:parameters` 三段 |
| 跟踪表上限 | `:107` `MAX_TRACKED_SOURCES=10`（无淘汰策略，满了直接丢） | **本仓更强**：`agent/cache-break.ts:213/223` `MAX_TRACKED_SESSIONS=10` + 先删再插 = **LRU** |
| 连续压缩失败熔断 3 | `services/compact/autoCompact.ts:70` | 已落且引了上游：`session/scheduler/steps/overflow.ts:82`（还并列了 sirius 的同类常量） |
| 压缩阈值常量（13k/20k/3k） | `autoCompact.ts:64-68` | `session/context-budget.ts` + 溢出 step 已在案（`spec/claude-reviews-claude.md` §三 已判「可对齐阈值口径」） |
| ToolSearch / 延迟加载工具 | `tools/ToolSearchTool/*`（471+121 行）+ `utils/toolSearch.ts`（756 行）：`select:`/关键词/`+必须` 三种查询、`shouldDefer`/`alwaysLoad`、延迟清单走 system-reminder | **已登记排低**：`G1-42` + `spec/compat-sirius.md:16/89/117` 三处，且**有实测**（300 次调用 / 40+ 工具 / 0 次选错工具）。触发条件未到 ⇒ 维持不做 |
| 截断缓冲（BRIEF 里的 `HeadTailBuffer`） | 实际只有 `utils/CircularBuffer.ts`（平凡环形缓冲），无 head+tail 拼接口径 | 本仓工具结果的 head/tail 截断 + 64MiB 杀进程已在案（`G2-31/G2-32`、`spec/result-budget.md`） |
| LSP 编辑后诊断 | `services/lsp/*`（2460 行：LSPClient / DiagnosticRegistry / passiveFeedback） | **本仓有**：`spec/c3-lsp.md` + `lsp/manager.ts`（单 manager 两消费者）+ `waitForDiagnostics`（FIFO 永不 reject）；细分缺口已登记 `G2-55…G2-60` |
| 录制回放夹具（VCR） | `services/vcr.ts:33-60`：按输入 sha1 命名夹具，测试环境自动录/放 | 本仓有等价物且更强：`scripts/record-session-fixture.ts` + 冻结夹具 + `G10-10`（已落，含 sha256 冻结判据） |
| 配置的机器可读 schema | `utils/settings/types.ts` 有 **58 处 `z.`**（运行期 fail loud），但**没有** JSON Schema 导出（`rg "jsonSchema"` 只在 `--json-schema` 结构化输出里命中） | 只**加强** `G10-38` 的触发条件：连 claudecode 也只做到运行期校验；**编辑器可校验的那一份**仍只有 dsh `#4705` 一个参照 |
| `bootstrap/state.ts` 全局可变态（1759 行 / 180 入边） | 集中式单例 + 注册 API（cleanup、slow ops、latch、sdk betas） | 本仓**有意分叉**：`spec/in-process-state.md` 明文契约（可丢弃、不参与 fold），不引单例 |
| `cache_control` 作用域/TTL 翻转哈希、`extraBodyHash` | `promptCacheBreakDetection.ts:31-34`、`:293` | **不适用**：Anthropic 专有请求参数（本仓 provider 面无 `cache_control`/`extraBody`）；可迁移的只是通则「归一化会抹掉的字段要单独再哈希一份」 |
| 提交归因（哪些行是 AI 写的） | `utils/attribution.ts` + `utils/commitAttribution.ts` | **不适用**：上游用于内部数据归集，非 agent 内核能力 |

## 4. 值得借的设计

1. **触发与解释分离**（本片最该抄的一条）：**真金白银的证据**（`cache_read` 真的降了、降幅过地板）当触发，**代码指纹只当解释**。本仓现在是反过来的（指纹当触发），代价是假阳——「我把 system 块改了个字」和「这一次真的多花了 200 万 token」被记成同一件事。
2. **噪声地板与证据地板并存**：`>5%` 相对 + `≥2000 token` 绝对 + 按模型排除。三个一起才叫「这是一次断裂」，少一个都会把抖动记成故障。
3. **凡「我们自己刚做过」的合法指标变化，都要有 notify 通道**：`notifyCacheDeletion` / `notifyCompaction` 的本质不是打日志，是**把归因的基线重置**——否则归因会把自己造的噪声当故障，而且**第一次就会**。本仓已有 `compaction/reclaim` 事件，等于「notify 通道」的数据已经在日志里，只差读取侧认它。
4. **冷热感知比大小感知更省**：同一次清理，暖缓存下是负收益、冷缓存下是纯收益。**阈值不该只有「量够不够」，还该有「现在做会不会额外付钱」**——这条可以直接搬回 `reclaim-gate.ts`。
5. **探针必须默认零开销**：`using _ = slowLogging\`...\`` + 单例 NOOP + 惰性构描述 + 惰性读栈 + 重入守卫。四点合起来才是「可以常驻在生产代码里」的探针；少任何一点，探针本身就成了要观测的那个问题（`isLogging` 那段注释写的就是这个坑）。
6. **保留期是产品责任，不是运维责任**：一个每轮追加 JSONL、每轮可能溢出工具结果的产品，**必须**自带保留期与让路式清理；否则「用户的 `.daluo/` 无界长」只是时间问题，而不是有没有问题。
7. **锁存（latch）胜过纪律**：`spec/llm-transport.md:323` 已经把「header 与工具 schema 稳定」写成纪律，但纪律靠人守；claudecode 把它做成**机制**——四个 latch 字段（`claude.ts:1404-1452`），一旦发出去就锁到 `/clear`/`/compact`，并且**归因喂锁存值而不是实时状态**（`:1466-1471`）。末半句尤其值得抄：连观测都要按「实际发出去的东西」算，否则归因的输入本身就是漂的。

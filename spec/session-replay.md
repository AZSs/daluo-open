# 会话重放验证面（`replayFile` / `renderSession`）

> 状态：**accepted（本片落地）**。`TODO.md` 的 `G3-39`（`TODO.md:1438`）。
> 上游来源 `G#31` / `F§1.3`：sirius/dsh 的 `src/replay/`（49 行）——`.scratch/agent-gap-research/F-dsh-sirius.md:130`
> 记其机制为 `replayFile` + `renderSession`，定位是「**「会话真相 = 事件日志」的端到端验收**」。
> 实现落 `packages/core/src/session/replay.ts`。契约底座：`spec/event-log.md`（组装层）、
> `spec/fold.md`（投影）、`spec/jsonl-store.md`（格式与 IO 纪律）、`spec/session-log-inspect.md`（读侧检视）。

## Problem Statement

三原则①「会话真相 = 事件日志」在仓内已有**三块**：`foldSession`（纯重放，`fold.ts:652`）、
`EventLog.restore`（盘 → 态，`event-log.ts:79`）、以及增量投影（`append` 里逐条 `foldEvent`，`event-log.ts:154`）。
但**没有任何一处把它做成「可执行的端到端验收」**，两个缺口都在「真」字上：

1. **等价只在玩具序列上成立。** 现存判据 `event-log.test.ts:167` 拿**两条手写事件**比
   `log.state`（增量）与 `foldSession(log.snapshot())`（全量）。**没有任何判据证明「一次真 run
   （多轮 + 工具调用 + 压缩 + 元数据事件）只靠磁盘那份日志就能完整重建」** —— 而那正是①完成判据
   第一条「每次会话可恢复」的字面要求。等价证明覆盖不到真数据，就等于没验。

2. **没有只读的重放入口。** 唯一现成的「盘 → 态」入口 `EventLog.restore` 是**活的**：它返回可继续
   `append` 的 `EventLog`，并在末行 torn tail 时**物理截断文件**（`event-log.ts:101` →
   `jsonl.ts:264 repairTornTail`，并写一份修复账，见 `spec/repair-observability.md`）。
   ⇒ **拿它当「重放 / 验收」用，会改掉被验收的那份日志。**

第 2 条不是假想。`daluo ls`（`ls.ts:69`）与 `daluo usage`（`usage.ts:39`）都是**只读命令**，却都走
`EventLog.restore`，且都传 `onTruncated: () => undefined`。于是：对目录里**每个**崩溃过（末行写一半）的会话，
列一次目录就**改了文件**（截掉残行 + 写修复账），而且**连"我改了"都不说**（回调被吞）。这与命令的名字相反，
也与本仓「禁止静默」的纪律相反。

要的是两件东西：**一个只读的重放入口**（读 = 只读），以及**拿真数据把它验穿的判据**。

## 参考语义

逐条带出处；**本仓既有纪律一律继承**，不发明第二套：

| 语义 | 出处（本仓） | 本片怎么用 |
|---|---|---|
| 全量重放 = `reduce(foldEvent, emptySession())` | `fold.ts:652`（`foldSession`） | 直接复用，**不重写投影** |
| 盘 → 事件（含 torn tail / ignorable / 超版本头 三态） | `jsonl.ts:295`（`loadEventsDetailed`） | 直接复用，**不重写读取** |
| 规范序列化（键序 + `$sha256`） | `jsonl.ts:33`（`serializeEvent`）、`:45`（`eventChecksum`） | `renderSession` 复用，**不给第二份格式** |
| torn tail 的**修复**是写动作 | `jsonl.ts:264`、`event-log.ts:101` | 本片**不**做（只读侧不许修） |
| 只读命令的既有形态 | `ls.ts:49`、`usage.ts:37`（薄壳 + 纯函数 + corrupt 不中断） | 沿用，只换读侧 |
| 上游定位：重放**验证面** | `.scratch/agent-gap-research/F-dsh-sirius.md:130` | 沿用（`replay.ts` 是验证面，不是产品面） |

## Solution

### 决策 1：`replayFile` 是「盘 → 态」的**只读**入口，且是唯一组合点

```ts
export interface ReplayResult {
  /** 重放读出的事件（被跳过的 ignorable 事件不在内——如实报告走 onIgnored）。 */
  events: SessionEvent[]
  /** 全量投影 = `foldSession(events)`。 */
  state: FoldedSession
  /** 末行 torn tail 的如实报告。**只报不修**（与 EventLog.restore 的关键分野）。 */
  truncated?: TornTailInfo
}

export async function replayFile(
  file: string,
  opts?: { onIgnored?: (info: IgnoredEventInfo) => void },
): Promise<ReplayResult>
```

**三不**（「只读」的运行时含义，不是注释里的形容词）：

1. **不修文件** —— torn tail 只通过返回值 `truncated` 报告，**不调 `repairTornTail`、不写修复账**。
2. **不建身份** —— 不读 `fileIdentity`（那是 `EventLog` 的续写防呆，只读侧不需要）。
3. **不落盘、不锁** —— 不碰 writer lock、不建目录、不创建文件（ENOENT → 空重放）。

**为什么必须是「一个名字」而不是让调用方自己拼**：`loadEventsDetailed(...)` + `foldSession(...)`
分开写时，漏一步**不会报错**；更糟的是调用方会顺手挑 `EventLog.restore`（唯一装好的那个），
于是把写带进来 —— 这正是 `ls`/`usage` 今天的处境。收成 `replayFile` 一个组合点，**只读才是默认**。

### 决策 2：`renderSession` 是**规范转写**，不是第三份渲染表

```ts
export function renderSession(events: readonly SessionEvent[]): string
```

实现 = 逐事件一行 `serializeEvent(event)`（`jsonl.ts:33`），即**磁盘格式的规范形态**（含 `$sha256`）。
确定性：**只依赖入参**（不读时钟、不读时区、不读磁盘）。

三条边界，都是为了不造第二份表：

- **不按 `type` 分支**。终端里「好看」的渲染是 `daluo log`（`log.ts:75 渲染事件`）与 web-ui 的事；
  再写一份按类型的分支表 = 同一语义两份表，此后必然漂移（`log.ts:49-56` 已明确拒过一次）。
- **不读本地时区**。`daluo log` 用 `new Date(ts).toTimeString()`（本机时区）——那是给**人**看的；
  验收要的是**可复现**，故用事件自带的 ISO `ts`。
- **不做载荷摘要**。摘要规则属检视面（`log.ts:57 载荷摘要`）；验收件只答「这条是什么类型、内容哈希是多少」。

它的**两个真实职责**（都不是装饰）：

1. **确定性证据**：同一份日志重放两次 ⇒ 逐字相同的文本（验收判据 4）。
2. **「重放 ≡ 磁盘」对账**：对本仓写入方产出的日志，`renderSession(replayFile(f).events)` 与磁盘文件
   去掉版本头后的正文**逐字相同**（验收判据 5）—— 这一条直接兑现「日志没有在被"理解"的过程中被改写」。

### 决策 3：只读命令改走只读入口（消费方收口）

`daluo ls`（`ls.ts:69`）与 `daluo usage`（`usage.ts:39`）改走 `replayFile`。**行为其余不变**
（仍薄壳 + 纯函数 + 单会话损坏标 `corrupt` 不炸整表 + 末行残行容忍），**变的只有一件事：不再改文件**。

为什么不给它们加「截断提示」：`ls`/`usage` 是**汇总视图**，逐会话打 stderr 会把表格冲散；且它们对
「读不了」的会话已有 `corrupt` 标注位（torn tail 属**可恢复**、不算 corrupt，维持现状）。
**修复动作仍在真正的续写路径上**（`daluo chat --resume` 等走 `EventLog.restore`）——只读命令不再越权代做。

## 边界（如实记）

- **只读 ≠ 不报**：torn tail / ignorable 仍要**看得见**，只是从「写盘 + 吞掉」变成「返回值里如实带出」。
- **「重放 ≡ 磁盘」只对本仓写入方产出的日志断言**（实测：见 Testing Decisions 6）。手写 / 异序键 /
  无 `$sha256` 的日志，重序列化会**规范化**它（键序按 schema、补 `$sha256`）⇒ 不逐字相同。
  这是**判据的边界**，不是 bug：`renderSession` 输出的是**规范形态**，不是原字节。
- `replayFile` **不校验 seq 连续性之外的任何会话语义**（如 team 校验）——那些是 `fold` 的职责，
  且 fold 对已落盘事件的违规是**拒应用 + 记录**（`fold.ts:192` 起），不抛。

## Testing Decisions

判据落 `packages/core/test/session/replay.test.ts`（core 侧）与既有 CLI 测试（`log.test.ts` /
`ls.test.ts` / `usage.test.ts`，只加「不改文件」一条）。核心判据钉在**真数据**上：真 `AgentRunner` +
脚本化 `LlmClient` + 真事件日志（不手写事件、不绕过 dispatch）。

1. ★ **端到端等价**：真 `AgentRunner` 跑多轮（含工具调用与元数据事件）→ 落盘 → `replayFile(file).state`
   与运行时 `log.state` **深比较相等**，`events` 与 `log.snapshot()` 逐条相等。
2. ★ **只读纪律（torn tail）**：造一份末行残行的日志 → `replayFile` 后**文件字节不变**、
   **不产生 `.repairs`**；同一份文件走 `EventLog.restore` **会**截断（**正例对照**：证明判据 2
   不是「检测器永远返 nothing」）。
3. ★ **只读纪律（正常文件）**：`replayFile` 前后文件字节相同（不建 identity、不写任何东西）。
4. ★ **确定性**：同一份文件重放两次 ⇒ `renderSession(events)` 输出**逐字相同**；`state` 深比较相等。
5. ★ **重放 ≡ 磁盘**：真 run 产出的日志（去掉首行版本头）与 `renderSession(replayFile(f).events)`
   **逐字相同**。
6. ★ **边界**：异序键 / 无 `$sha256` 的手写日志 ⇒ 判据 5 **不成立**（如实钉住边界，防后来者误以为
   它是「任意日志的字节恒等」）。
7. **坏日志 fail loud**：中间行损坏 / 末行 schema 非法 / 超版本头 ⇒ `replayFile` 抛（继承
   `loadEventsDetailed` 的三态），**不静默给一个"差不多"的态**。
8. ★ **ignorable 如实报告（不依赖调用方传回调）**：未知但标 `ignorable` 的事件被跳过时，
   `replayFile` 的**返回值 `ignored` 里恒有** `{file, line, type, seq}`（干净日志 = 空数组，正控）；
   传了 `onIgnored` 则**另外**再收到一遍（附加通道）。回调型判据（只验回调）**不足以**覆盖这条：
   全仓曾有 20+ 个调用点一个都没传（见演进 2026-10-23）。
9. ★ **`daluo ls` / `daluo usage` 不再改文件**：对末行残行的会话目录跑一次，**目录内每个文件字节不变、
   不新增 `.repairs`**（回归判据 —— 修前这条必红）。

范式参照：`event-log.test.ts`（restore/等价的既有口径）、`extension-surface.test.ts`（真 `AgentRunner`
+ 脚本化 `LlmClient` + 真事件日志）、`log.test.ts`（CLI 纯函数 + 假 `io`）。

## Out of Scope

- **不做 `daluo log --replay`**（或任何 CLI/产品出口）。对**本仓写出的**日志，`renderSession` 的输出
  = 磁盘正文 ⇒ 一个 CLI 出口与 `cat` **逐字等价**，那是装饰。等真出现「需要按规范形态 diff 两份日志」
  的场景再加，且那时也应挂在检视面（`log.ts`）而不是重放面。
- **不做增量 / 冷热恢复**（`ctx.sessionProjections` 那一路，见 `.scratch/agent-gap-research/F-dsh-sirius.md` 的
  「增量投影缝」）。本片是**全量重放**的验收，不是恢复性能。
- **不做语义级 turn 闭合修复**（上游 `interrupted-turn.ts` 的 synthetic closer）。本仓只有**字节级**
  torn tail 容忍；语义修复是另一件事（另立条目）。

## 演进

- **2026-10-10（本片）**：`replayFile` + `renderSession` 落地；`daluo ls` / `daluo usage` 由
  `EventLog.restore` 改走只读入口 —— **只读命令第一次真的不改文件**；「会话真相 = 事件日志」第一次有
  **真数据**的端到端验收（此前只在两条手写事件上验过）。

### 2026-10-23：`ignored` 变成**返回值**（「只读 ≠ 不报」此前只兑现了一半）

**前提更正（先取证再动手）**：`TODO.md` 那条（`G1-04` 自审 L5）写「`onIgnored` 全仓零接线」——
**不成立**。2026-10-13 第 9 批已把 `RunInput.onIgnored` 接到六个有用户当场看着的入口
（`run.ts:393` / `chat.ts:192` / `tui/session.ts:259` / `mcp-agent.ts:175` /
`server.ts:1333` / `log.ts:210` 的尾读）。实测覆盖率是 **6 / 47** 处 `EventLog.restore`
（`lifecycle.ts` 4 处、`server.ts` 另 16 处、`tui/tui.ts` 3 处、`session.ts` 4 处…全无）。
所以真实缺口不是「零接线」，而是「**汇总视图那一侧**没有任何出口」。

**问题**：边界那条写的是「torn tail / ignorable 仍要**看得见**，从『写盘 + 吞掉』变成『返回值里如实带出』」
——`truncated` 兑现了（`ls` / `usage` 都印 `[torn-tail]`），`ignored` 没：它**只有** `onIgnored`
回调这一个出口，而 `daluo ls` / `daluo usage` 是**没有"用户看着一行日志"这种通道**的汇总视图，
回调在那里无处可接。于是「日志比代码新」在汇总视图上不可见 —— `prompt/cache-break` 那类 `ignorable`
事件整条消失，`daluo usage` 上只表现为「这条会话没断过」，而 `jsonl.ts` 的注释还写着
「不给回调就等于静默丢，本仓不允许」。

**修法**：跳过的事实**默认收集进返回值**，回调降级为附加通道（41 处不必逐个补回调）。
- **收集点只有一个**：`loadEventsDetailed` 的返回值加 `ignored: IgnoredEventInfo[]`（顺手把回调处那 6 行
  对象字面量提成一个 `项`，净 0 行 —— `jsonl.ts` 正卡在预算 ceiling 上）。两处重复的 `ignored.push` 是
  同一概念的**第二份表达式**，不收拢的话以后加第三个读入口还得记得再写一遍。
- `EventLog.ignored` 与 `ReplayResult.ignored` 都是**透传**（`EventLog` 额外 `Object.freeze`，
  与 `deepFreeze(events)` 同一条「交出即只读」纪律）；两者**必填**，干净日志 = `[]`；
- 两个读侧出口印 `[ignored N: 类型]`（与 `[torn-tail]` / `[corrupt]` 并列，同一行）：
  `daluo usage` 的 `UsageReport.ignored` + `formatIgnored`（**标记文案单点定义**，`ls.ts` 复用它，
  不写第二份表达式）、`daluo ls` 的 `SessionMeta.ignored`。`UsageReport.ignored` 并进已有的
  `truncated` 分片（同族标记），不新开第 5 个声明合并块。

**为什么是「默认收集」而不是「注释要求调用方传」**：6/47 就是这么来的 —— 契约放在注释里、
违约没有任何信号，接不接全凭那个调用点有没有用户当场看着。放进返回值则「拿到 log / 拿到 replay
结果」就必然拿到它。

**判据**（core 2 + cli 2，各带正控）：
1. `forward-compat.test.ts` — ★ 不传 `onIgnored` ⇒ `log.ignored` 上仍有那条（干净日志 `[]`，正控）；
2. `replay.test.ts` — ★ 不传回调 ⇒ 返回值 `ignored` 里仍有那条（干净日志 `[]`，正控）；
3. `usage.test.ts` — ★ 输出含 `[ignored 1: telemetry/heartbeat]` 且账照算（`prompt 100` 正控）；
   干净日志**不含** `[ignored`（标记不许常驻）；
4. `ls.test.ts` — ★ `SessionMeta.ignored` 有明细 + 输出含同一标记；干净会话 `ignored === undefined`。

**变异（4/4 真红，一处变异同时打穿四条 —— 因为收集点只有一个）**：
① 去掉 `jsonl.ts` 的 `ignored.push(项)` ⇒ 上述 1–4 **全红**；
② 两个命令的 `{ ignored }` 字段去掉 ⇒ 3/4 红；
③ 字段保留但渲染改为 `''`（「有字段、读侧不印」的旧缺陷形态）⇒ 3/4 也红。

**未做（如实记）**：`readTailEvents` 仍只经 `onIgnored` 告知 —— 它当前**生产零调用点**（只有测试），
故不改签名；注释已写明「将来有生产调用点先改成返回 `{ events, ignored }`」。
那六个已接线的入口**不动**（它们要的是"当场提示"，不是汇总标记）。TODO 里那句「顺带修 `server.ts`
的『下标即 seq-1』密度假设」**前提已废**：`server.ts` 现在（`server.ts:1983/2314`）已一律走
`log.nextSeq()`，是 P0-6 那一轮就修掉的。

## 演进：**录制会话回放**夹具 + 所有权约定（`G10-10`，2026-10-13）

上游（dsh `test-support/session-snapshot` + `pnpm run test:snapshot`（真 profile 启动、**keyless 重放**）
+ `snapshots/AGENTS.md` 的**所有权约定**）要两件事。本仓**不引新框架**，落成：

### 决策 1：一份**冻结的真日志**当夹具（就是「录制」）

- 夹具：`packages/core/test/fixtures/session-recorded-v1.jsonl` —— 由 `scripts/record-session-fixture.ts`
  用**真 `AgentRunner` + 脚本化 LLM**（离线、**不要 key**）跑出来的**一次真会话**，含一轮真正的
  工具往返（read → write → 收尾），并且走的是 `env.cwd` 的真实装配路径。
- **为什么是「一次真跑的冻结件」而不是可复算的产物**：事件 `ts` 取自真实时钟
  （`new Date().toISOString()`）⇒ **重录必然得到不同字节**。所以夹具的价值就是**冻住一份老日志**。
- **固定工作区路径**（`/tmp/daluo-recorded-fixture`，不是 `mkdtemp`）：夹具会记下 workspace 路径与工具结果里的
  文件名，随机临时目录会让冻结件带上「谁在哪台机器上录的」这种噪音。

### 决策 2：判据钉三件事（`core/test/session/recorded-replay.test.ts`，4 条）

1. ★ **夹具没被顺手改**：sha256 前缀对得上；要重录就跑脚本并**显式更新常量**（顺手改夹具当场红）。
2. ★ **零迁移可读**：`EventLog.restore` 成功 + 事件序列与 `seq` 链逐条对得上（只读向前兼容的**真数据回归**）。
3. ★ **重放 ≡ 当时**：`foldToLlmMessages` 折出的请求与原会话一致 —— 角色序列、用户原话、**动态上下文块**
   （`context/injected` 折成的 user 侧消息）、两次工具调用的**原参数**、最终文本，且两次调用都有配对结果（请求合法）。
4. ★ **规范化重序列化 ≡ 磁盘正文**：`renderSession(replayFile(f).events)` 与磁盘去掉版本头后**逐字相同**
   （「重放没有在理解的过程中改写它」）。

### 决策 3：所有权约定（就近放，仓根不堆「快照大锅」）

- **夹具放读它的判据旁边**（`packages/core/test/fixtures/`），**owner = 读它的那条判据**；
  上游那句「顶层目录留给会话驱动用例、其他期望输出归 owner-local」在本仓的等价物就是这条**就近原则**。
- **重录姿势写进判据的注释里**（`node scripts/record-session-fixture.ts --write` → 更新 sha 常量 → 提交说明写清为什么重录）。
- 本仓**没有**共享的快照目录：期望类文件（`core/api-surface.json` / `protocol/surface.json` /
  `scripts/source-budget.json` 等）本来就**各在自己 owner 的包/脚本旁边**，且各自有对账判据 —— 不另立一套。

### 边界（如实记）

**不做「真 provider 的录制回放」**：那要先花一次真 key、并把 provider 的原始响应冻进仓；
本仓的 mock 是**手写的脚本化 LLM**（形状照真 provider）。这条判据的价值**不在**「复现某次线上回答」，
而在「**冻住一份真会话，证明将来的改动没有把老日志读坏/折坏**」。

**变异（真跑，两条全红）**：**M1** 改夹具一个字节 ⇒ **4 条全红**（sha / 零迁移 / 重放 / 对账都看得见）；
**M2** 让 `renderSession` 丢掉行校验和 ⇒ **对账那条红**。

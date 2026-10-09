# 单事件体积上限（事件入队前 JSON 快照）

> TODO `G3-34` + 同源 `P0-29`（**同一件事**，`TODO.md` 记了两遍）⇒ 本片合并收口：
> 只造一份实现、成事就两条一起勾。
> 参考语义 = `spec/agent-parity.md:670`「JSONL 崩溃安全的四个细节」之**第 ④ 条**；
> 判据面见同文 `:626`「日志里看不到超长 payload（**有断言：单条日志体积上限**）」。

## Problem Statement

daluo 的「事件」是全仓**唯一真相**（原则①）：一条事件既落盘（`appendEvent` → `write` + `fsync`），
又可能被外发（`onAppend` → SSE / NDJSON / HTTP），还被 `EventLog` 常驻在内存里（`this.events`）。
**但这条链上没有任何体积上限** —— 实测（2026-10-09，`packages/*/src` + `scripts` 全扫）

```
grep -rnE 'MAX_EVENT_BYTES|eventByte|体积上限|payloadLimit' packages scripts   →  0 命中（事件层）
```

（既有的体积上限都在**别的层**：`net/fetch.ts:24` 2 MB、`workspace/snapshot.ts:25` 2 MB、
`agent/tool-images.ts:17` 4 MB、`mcp/blocks.ts:26` 8 MB、`git/facts.ts:56` 256 KB —— 没有一条管事件本身。）

后果（任一条畸形 / 恶意的巨型事件即可触发）：

1. **落盘退化**：`appendLines` 单次 `write` 一份巨型 payload；`loadEventsDetailed` 用 `readFile`
   把**整个文件**读成字符串再 `split('\n')`（`jsonl.ts:295`）⇒ 每次 `restore` 都要在内存里铺开一个巨型事件。
2. **传输退化**：`onAppend` 那条路把事件原样外发（SSE 帧 / NDJSON 行）⇒ 单帧撑爆对端。
3. **内存退化**：`EventLog.events` 常驻一份（`jsonl.ts` 不设上限，`deepFreeze` 只防改不防大）。

**实测口径**（52 个真实会话日志、1080+ 事件，一次性探针 `.scratch/g3-34-2026-10-09/measure-event-bytes.mjs`）：

| 分档 | 类型 | 实测 max | 备注 |
|---|---|---:|---|
| 载荷型 | `prompt/system` | **31373 B（30.6 KiB）** | 全仓最大单事件 |
| 载荷型 | `tool/result` | 17413 B | 工具输出 |
| 载荷型 | `context/injected` | 12582 B | 注入上下文 |
| 载荷型 | `message/assistant` | 11704 B | 助手消息 |
| 控制型 | `goal/set` | 978 B | 控制型里最大 |
| 控制型 | 其余（`session/*`、`plan/mode`、`inbox/*`、`feedback/*`…） | < 700 B | — |

⇒ 两档之间差**一个数量级**，这是「**按事件类型可覆盖**」的实测依据（不是拍脑袋分档）。

## 参考语义

- `spec/agent-parity.md:670`：第 ④ 条 = 「**单事件体积上限（按类型可覆盖）+ 事件入队前 JSON 快照**」。
- `spec/agent-parity.md:667-669`：同组另三条里，本仓已落「header 与首事件同次 append」与「以分片为真相」
  （`jsonl.ts:179`、`log-io.ts:39+45`）；「记录器不抛」= `G3-32`/`P0-27`，**不在本片**。
- `TODO.md` 两条记录（`G3-34`、`P0-29`）+ 参考实现 `session-log.ts:186-206,329-362`（I#32）。
- **本仓先例（体积上限的既有形态）**：`git/facts.ts:56`（256 KB，超限**如实列出**）、
  `workspace/snapshot.ts:119`（>2MB **排除 + 记账**）、`agent/tool-images.ts:67`（>上限 ⇒ 不附 + 如实说理由）。
  ⇒ 本仓对「超限」的既有态度 = **拒 + 说清**，不是静默截断。
- **本仓先例（「A 再 B 才完整」要收成一个名字）**：`G9-15` 的 `encodeFramedMessage`（漏一步不报错 ⇒
  收成唯一组合点）。本片同型：**上限判定与「落盘那份序列化」必须同源**，否则量的是一个数、写的是另一个数。

## Solution

### 决策 1：口径 = 「落盘那一行」的内容字节（含 `$sha256`、**不含**末尾换行）

`serializeEvent(event)`（`jsonl.ts:33`）的产物就是最终落盘的那一行（`JSON.stringify({...event, $sha256}) + '\n'`）。
判定**直接量这份字符串**，不另算「对象属性之和」也不估算：

```
bytes = Buffer.byteLength(serializeEvent(event), 'utf8') - 1      // 减末尾 '\n'
```

- **含 `$sha256`**：它是落盘行的一部分（每事件固定 +27 字节），量它才与真实落盘一致。
- **不含 `\n`**：换行是行**分隔符**，不是事件内容。
- 「减法是有依据的」：`serializeEvent` 显式 `+ '\n'`，UTF-8 下 `\n` 恒 1 字节。

### 决策 2：两档上限 —— 默认 64 KiB（控制型）+ 覆盖表 2 MiB（载荷型）

```ts
export const DEFAULT_EVENT_MAX_BYTES = 64 * 1024          // 控制型：实测 max 978 B ⇒ 67× 余量
export const PAYLOAD_EVENT_MAX_BYTES = 2 * 1024 * 1024    // 载荷型：与 fetch/snapshot 的 2 MB 档一致
export const EVENT_MAX_BYTES_BY_TYPE: Readonly<Record<string, number>> = { /* 载荷型 12 个 */ }
```

- **覆盖表**（载荷型 → 2 MiB）：`prompt/system`、`tool/result`、`context/injected`、`message/user`、
  `message/assistant`、`assistant/delta`、`compaction/summary`、`subagent/report`、`session/branch-summary`、
  `team/message/queued`、`team/message/delivered`、`team/task/result`。取舍依据 = 「内容长度由**用户/模型数据**
  决定」，且实测它们就是最大的一批。
- **默认（收款型）给控制型**：`session/*`、`plan/mode`、`inbox/*`、`feedback/*`、`command/*`、`goal/*`、
  `todo/update`、`policy/profile`、`prompt/cache-break`、`verify/verdict`、`memory/extract`、`subagent/start` …
  —— 它们是**结构化元数据**，正常只有几百字节；出现 100 KB 的 `plan/mode` 本身就是异常，该拒。
- **2 MiB 的由头**：载荷型事件的**上游 cap** 最高就是 2 MB（`fetch.ts:24` / `snapshot.ts:25`）；
  事件上限与之一致 ⇒ 不误伤「工具原样回吐一份 2 MB 以内内容」的合法路径。

### 决策 3：上限表是**代码常量**，不提供用户配置开关（与 `G10-05` 同哲学）

一个能把上限调高/关掉的配置项**本身就是绕过口**（「把闸关掉就不红了」）。上限差异只由
**事件类型**决定 —— 类型是代码里的事实（`SESSION_EVENT_TYPES` 从 union 派生），不是运行时可变的输入。

### 决策 4：入队前 JSON 快照 = 与 `serializeEvent` **同一份序列化**

「快照」在本仓的实现 = `serializeEvent(event)` 的产物。判定**量这一份**（决策 1），不重算、不估算
⇒ 「量的数」与「写的数」**字面同源**（同型先例：`G9-15` 的唯一组合点）。
入队后的不可变性另由 `deepFreeze`（`G9-16`，`event-log.ts:152`）保证 —— 两者互补：**先量、后冻**。

### 决策 5：判定收成一个函数，两个入队面都调它

```ts
export class EventTooLargeError extends Error { /* name + type/bytes/limit 三字段 */ }
export function eventMaxBytes(type: string): number          // 查表 ?? 默认
export function assertEventSize(event: SessionEventType): SessionEventType   // fluent（返回 event，便于嵌进调用链）
```

接入**两个入队面**（本仓只有这两处能把事件送进日志）：

1. **单条**：`EventLog.append`（`event-log.ts:127`，覆盖**文件档 + 内存档** —— 判定在两条档分叉之前）。
2. **批量**：`appendEvents`（`jsonl.ts:139`，`forkSession` 的复制路径，`session/lifecycle.ts:196`）。

> `appendEvent`（`jsonl.ts:144`）无外部消费方（只被 `EventLog.append` 调）⇒ 由①覆盖，不重复检。

### 决策 6：检查在「落盘 / 内存推进之前」（拒收 ⇒ 不落盘、内存不前进）

`EventLog.append` 的检查在 schema 校验处（`assertEventSize` 先于 `safeParse`）：
一个 100 MB 的事件**先被体积拦下**，不必先走一遍字段级校验，更不必先 `write`。
拒收时**文件大小不变**、`snapshot().length` 不变、`state` 不变（与既有「拒收」纪律一致）。

> **顺序是有意的**：体积是「事件整体形状」的约束，先于字段级校验合理；spec 在此如实记录该取舍。

### 决策 7：错误如实报告（type / 实际字节 / 上限）

`EventTooLargeError.message` 含三项 + 处置建议（「拒收该事件；若确属合法大载荷，请给该类型在
`EVENT_MAX_BYTES_BY_TYPE` 里定上限并说明理由」）—— 对齐 `SessionFormatUnsupportedError`（`jsonl.ts:250`）
与 `snapshot.ts` 的「排除并如实列出」风格：**不静默、可归因**。

## 边界（本片**不做**）

1. **不压缩、不分片、不截断改写**事件：超限 = **拒收**（真相不可被悄悄改写）。
2. **不提供用户级配置开关**（决策 3）。
3. **不做「按会话 / 全局累计字节预算」**：那是另一个量（总量），与「单条上限」正交。
4. **不改落盘格式**：不新增字段、不改 `DEFAULT`（`DALUO_FORMAT_VERSION` 不动）。
5. **不改 `EventLog.append` 的既有拒收顺序**（schema → 体积 → seq → sessionId → 孤儿）。

## Testing Decisions

1. `eventMaxBytes`：载荷型 → 2 MiB；控制型 → 64 KiB；**未知类型 → 默认 64 KiB**（安全方向）。
2. **零误报**：实测最大同形事件（`prompt/system` ~30 KiB）**通过**；全仓实测无一条超 64 KiB。
3. **口径**：`eventLineBytes(event)` == `Buffer.byteLength(serializeEvent(event),'utf8') - 1`，
   且 == `JSON.stringify({...event, $sha256: eventChecksum(event)})` 的字节数（**含校验和、不含换行**）。
4. **字节非字符**：用**多字节 UTF-8**（中文 1 字符 = 3 字节）构造恰好卡边界的事件 ⇒ 证明量的是字节。
5. **边界**：**恰好等于上限 → 通过**（`>` 才拒）；超 **1 字节** → 抛。
6. **如实报告**：`EventTooLargeError.message` 含 type / 实际字节 / 上限。
7. **`EventLog.append` 拒收不改状态**：超限 ⇒ 抛 + **文件大小不变** + `snapshot().length` 不变 + `state` 不变。
8. **批量面同样受检**：`appendEvents` 收到含超限事件的批 ⇒ 抛（不是绕过口）。
9. **内存档同纪律**：`createInMemory` 的会话超限同样抛（`EventLog.append` 两条档同一行判定）。
10. **可捕获**：`err instanceof EventTooLargeError` 且 `err.name === 'EventTooLargeError'`
    （消费方能据此映射成 4xx 并如实报告）。
11. **控制型更严是真的**：同一份 payload 放进 `plan/mode`（控制型）⇒ 拒；放进 `tool/result`（载荷型）⇒ 过。

## Out of Scope

1. **上游各工具自己的 cap**（`read` / `git diff` / `webfetch`）—— 它们与本片正交，本片是**最后一道**安全网。
2. **HTTP 侧把 `EventTooLargeError` 映射成 4xx**：本片只在 core 给出判定与如实错误；server 的消费属后续
   （本片**不**动 `server.ts` —— 它在 `G10-05` 账本里是 4121 行的点名巨石，能不加就不加）。
3. **compaction 联动**（把超大历史压小）：那是 `compaction/*` 的事。
4. **`G3-32`/`P0-27`「记录器绝不抛」**：同组第 ③ 条，另立片。

## 演进

- **2026-10-09（本片）**：首落。`G3-34` + 同源 `P0-29` 合并收口 —— `jsonl.ts` 末尾追加
  `DEFAULT_EVENT_MAX_BYTES` / `PAYLOAD_EVENT_MAX_BYTES` / `EVENT_MAX_BYTES_BY_TYPE` / `eventMaxBytes` /
  `EventTooLargeError` / `assertEventSize`（**零位移**：既有 `file:line` 引用全部不动）；
  两个入队面各 **1 行换 1 行**接上（`event-log.ts:127`、`jsonl.ts:139`）；`index.ts:63` **行内加名**导出。
  判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。

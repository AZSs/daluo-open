# 会话日志检视（反向扫描 + `daluo log`）

> 状态：**proposed（2026-10-08）**。`TODO.md` 的 `G3-10`（`TODO.md:1409`），**同源** `P0-28`（`TODO.md:1094`，
> 两条记的是同一件事 —— 只造一份实现）。上游来源 `G#27`：天枢 `rollout/src/reverse_jsonl_scanner.rs:19-40`
> （Rust，从文件尾读最后 N 行；用途「大文件取尾部状态不必全量加载」，记为恢复性能的前置）。
> 实现落 `packages/core/src/session/storage/jsonl.ts` 的 `readTailEvents`（**追加在文件末尾**，
> 见「零位移」）+ `packages/cli/src/log.ts`。契约底座：`spec/jsonl-store.md`（格式与 IO 纪律）、
> `spec/event-log.md`（组装层）、`spec/b1-cli.md`（退出码）。

## Problem Statement

会话的唯一真相是 `.daluo/sessions/*.jsonl`，而**读它只有一条路**：全量。`loadEventsDetailed`
（`jsonl.ts:295`）先 `readFile` 把整个文件读成字符串，再 `split('\n')` 逐行 `JSON.parse` + 校验和 + zod。

两处直接代价：

1. **「看最近发生了什么」的开销与日志长度成正比。** 一个跑了几千条事件的长会话（工具结果、压缩摘要、
   子代理回传都记在里面），想回答「刚才那几条是什么」，必须先付全额读 + 逐行 zod 的钱。
2. **乘上会话数就是 N 倍。** `daluo ls` 对**每个**会话 `replayFile`（`ls.ts:69`，逐会话全量重放 +
   fold）、`daluo usage` 同（`usage.ts:39`）—— 目录里有几十个长会话时，这条命令的墙钟由「最长的那个」
   决定，而它只需要每个会话的**少数几个**字段。

缺的是一个**从文件尾反向读**的原语：先读最后一块，数够 N 条就停，够不够再往前扩——开销与
「要看多少」成正比，而不是与「文件多大」成正比。它同时要有**人类可读的出口**（否则又是一个没有消费方的
原语），故本片一并落 `daluo log`。

## 参考语义

逐条带出处；**本仓既有纪律一律继承**，不发明第二套：

- **版本头**：首行 `{"$daluoFormat": N}` 不是事件（`jsonl-store.md` §1、`jsonl.ts:14`/`:22`）。反向读**必须
  认出它**并跳过——否则「只读尾部」在大文件上永远读不到它，而小文件（一次读完）会把它当成第 0 条事件
  ⇒ **同一条命令在文件大小两侧给不同的答案**。
- **行级校验和**：每行附 `$sha256`（sha256 前 16 位，`jsonl-store.md`「演进：行级校验和」、`jsonl.ts:33`/`:50`）。
  它存在的理由是抓「JSON 仍合法、内容被改过」——反向读**读到的每一行都要校验**，不然「只读尾部」就成了
  「绕过完整性检查的近路」（这正是那条演进的靶子）。
- **torn tail**：末行物理写一半 ⇒ 容忍截断 + 告知（`jsonl-store.md:19-25`、`jsonl.ts:295-333` 的
  `lastContentIdx` 判定）。反向读的**第一块**就是文件末尾 ⇒ 撞上残行的概率比全量读更高，必须同样处理。
- **未知事件的方向感知**：`type` 是字符串但不在 `SESSION_EVENT_TYPES` 里 ⇒ 标了 `ignorable` 的跳过并
  `onIgnored`（且**占着 seq**），没标 ⇒ `SessionFormatUnsupportedError`（`jsonl.ts:360-386`）。
- **seq**：全量读校验到「严格 +1」（`jsonl.ts:401-405`）。反向读**看不到窗口外的上一条**，故这条纪律
  只能收窄（见「边界」）。
- **写侧不动**：本片是**纯读**特性，`appendEvent` / `appendEvents` / `repairTornTail` 一字不改
  （`repairTornTail` 是写操作，`jsonl.ts:264` —— 检视命令**不得**顺手修文件）。
- **上游对照**：天枢的 `reverse_jsonl_scanner` 是「从尾读最后 N 行」的通用原语（`G#27`）；daluo 的差异是
  本仓的 JSONL 有**版本头 + 校验和 + schema**三层（上游那份是纯行扫描）⇒ 我们的反向读要在这三层上
  给出明确取舍，而不能只是「读最后 N 行」。

## Solution

### 1. 反向扫描原语

```ts
export interface TailReadOptions {
  /** 末行物理写一半（torn tail）被丢弃时的告知——与 `LoadOptions.onTruncated` 同形。 */
  onTruncated?: (info: TornTailInfo) => void
  /** 未知但标了 `ignorable` 的事件被跳过时的告知（不给就等于静默丢，本仓不允许）。 */
  onIgnored?: (info: IgnoredEventInfo) => void
}

/**
 * 从文件尾部读**最近 n 条**事件（按原文件顺序返回，最早的在前）。
 *
 * 开销与 n 成正比、与文件大小无关（按块从尾往前读，数够 n 条即停）。
 */
export async function readTailEvents(
  file: string,
  n: number,
  opts?: TailReadOptions,
): Promise<SessionEventType[]>
```

- **`n` 的合法域**：`Number.isSafeInteger(n) && n >= 1`，否则 `RangeError`（fail loud；`n <= 0` 不是
  「要 0 条」的意思——调用方要「不要」就不该调）。
- **`ENOENT` / 空文件 / 只有版本头** ⇒ `[]`（与 `loadEvents` 对「新会话」的宽容同口径）。
- **返回顺序 = 文件顺序**（不是反向）：调用方要看的是「这些事件按发生顺序长什么样」。内部反向收集、
  返回前反转。
- **`ignorable` 的未知事件不计入 `n`**（它是「本版本不认的」，占 seq 但不占结果）——与全量读把
  `events` 与 `lastSeenSeq` 分开是同一件事。
- **块读**：从 `size` 往前按块（`TAIL_READ_CHUNK_BYTES`）读；块内按 `\n` 切，**从后往前**取行，直到攒够
  `n` 条可用事件或已到文件头。首块 = 文件尾，残行判定与全量读同口径（末行 JSON 解析失败且**其前有完整
  事件**）。
- **跨块的长行**：一条事件行可能比块大（工具结果、压缩摘要动辄百 KB）⇒ 攒不够就继续往前读，**不做
  「行太长就放弃」的截断**（截断会把一条合法事件变成半个 JSON，落进下面的 fail-loud 分支 ⇒ 报「损坏」，
  而文件是好的）。

### 2. CLI：`daluo log [<会话>] [--lines N]`

与 `daluo usage [<会话文件>]`（`run.ts:40-49`）同档：**本地只读，不需要 LLM 凭证**，故放在凭证引导之前
（与 `ls` / `usage` / `session` / `workspace` 同组）。

```
daluo log                      最近一个会话的最近 20 条
daluo log s-1759...jsonl       指定会话（basename 即可，走 resolveResumeTarget）
daluo log --lines 5            最近 5 条
```

- **缺省会话** = 当前目录最近活动的那个（`listSessions(...)[0]`，`ls.ts:49`）；没有会话 ⇒ 一句提示 +
  退出码 0（与 `printSessions` 的「无历史会话」同款）。
- **`--lines` 非法值**（缺值 / 非整数 / `< 1`）⇒ **退出码 `EXIT.input`（42）**，**不许静默退回缺省 20**
  —— 与 `--output-format` 的纪律同款（`run.ts:216-230`：非法值必须报错，不许悄悄退化成缺省，那是脚本
  拿到错数据却不自知的一类失败）。
- **输出**：每行一条事件 —— `#<seq>  <HH:MM:SS>  <type>  <载荷摘要>`；`<会话文件>` 与「最近 N 条」表头
  一行。
- **载荷摘要 = 纯形状规则（不按 `type` 分支）**：事件去掉 `seq`/`ts`/`sessionId`/`type` 后剩下的字段 ——
  只有一个键且值是非空字符串 ⇒ 直接给该字符串；否则 `JSON.stringify` 后截断到 120 字；无剩余字段 ⇒ 不打。
  形状规则而非类型表，是**有意**的：本仓最忌讳「同一语义两份表」，而 UI 的事件渲染（`web-ui.md` 的
  `page.js` 渲染器）面向的是**浏览器里的展示**，与「终端里快速看一眼」不是一个消费方。「按 type 写一张
  漂亮的终端渲染表」会让两者立刻开始漂移——检视命令要的是**忠实**，不是**好看**。

## 边界（如实记，都是「不做」而非「没想到」）

1. **不承诺「整文件无损坏」。** 反向读只看尾部窗口；窗口之外的中间损坏行**看不到**（这正是它省下开
   销的来源）。故：**「读到了」不等于「这份日志是健康的」**——要那个结论请用 `EventLog.restore`（全量）。
   ★ 这条有**正面判据**（见 Testing Decisions 第 4 条）：在文件中部埋一个损坏行，`readTailEvents` 必须
   **照常返回**尾部事件。
2. **窗口内不做「严格 +1」的 seq 校验**，只要求**严格递增**（`后 > 前`）。理由：「+1」的判定需要看到
   上一条，而窗口的第一条没有上一条；用「窗口内 +1」会在**恰好在 `ignorable` 空档后开窗**时把健康日志
   判成损坏（`loadEventsDetailed` 为此专门用 `lastSeenSeq` 而不是数组末条，`jsonl.ts:399-405`）。
   严格递增仍能抓住「尾部被拼错/乱序」这类真损坏。
3. **不做 `tail -f`（跟随）/ 分页游标 / 按条件过滤**：那是「实时观察」与「查询」，与本片的「快照读最近
   N 条」是两件事。协议侧已有真正的实时通道（`GET /events` 的 SSE）。
4. **不改 `log-io.ts`**（记忆 / 工作区注册表的共享 IO）：那两个日志今天**没有**尾部检视的消费方，
   为它们铺一份反向读是空壳。要时再抽。
5. **不做「读侧修文件」**：撞上 torn tail 只**丢弃并告知**，不调 `repairTornTail`（那是写操作；一个
   `daluo log` 顺手改用户的日志是不可接受的副作用）。

## Testing Decisions

- **测什么**：真临时文件（`mkdtemp`，不 mock fs）上的 `readTailEvents` 语义；CLI 侧真 `EventLog` 造日志
  ⇒ `runLogCommand` 的渲染与退出码。
- **好测试的样子**（★ = 最关键）：
  1. **最近 N 条**：12 条事件取 5 条 ⇒ 恰好后 5 条，且顺序为文件顺序；
  2. **不足 N 条**：3 条取 10 ⇒ 全 3 条；
  3. **`n` 非法**：`0` / `-1` / `1.5` / `NaN` ⇒ `RangeError`（fail loud，不许静默返回 `[]`）；
  4. ★ **不必全量加载**：写 200 条，**在中部埋一个损坏行**（非法 JSON），读尾部 3 条 ⇒ **照常返回 3 条**
     —— 它没读中间。（同一条断言也是「不承诺整文件健康」这条边界的证据。）
  5. ★ **跨块的长行**：一条事件的载荷超过块大小 ⇒ 读最近 1 条能拿到**完整**事件（不被块边界截断）；
  6. ★ **行级校验和**：窗口内某行内容被外部改过（JSON 仍合法）⇒ **throw**（不许因为「只读尾部」就免检）；
  7. **torn tail**：末行写一半 ⇒ 丢弃残行、返回其前的事件、`onTruncated` 被调用；
  8. **版本头**：只有版本头的文件 ⇒ `[]`；超版本头（`{"$daluoFormat": 99}`）⇒ throw「需升级」；
  9. **未知事件**：标 `ignorable` 的未知事件 ⇒ 跳过 + `onIgnored`，**不占 n**；未标的 ⇒
     `SessionFormatUnsupportedError`；
  10. **seq 严格递增**：尾部两行 seq 倒序 ⇒ throw（边界 2 的正面判据）；
  11. **`ENOENT` / 空文件** ⇒ `[]`；
  12. **CLI**：真日志 ⇒ `daluo log --lines 3` 输出 3 行且带 seq/type；缺省会话取最近一个；
      `--lines 0` / `--lines abc` ⇒ 退出码 42；无会话目录 ⇒ 提示且 0。
- **在哪测**：`packages/core/test/session/storage/jsonl-tail.test.ts`（**新文件**——既有
  `jsonl.test.ts` 被 docs 站按行号引用，不在它里面加行）、`packages/cli/test/log.test.ts`。
- **seam 确认**：core 侧只测 `readTailEvents` 公共接口（真文件）；CLI 侧测 `runLogCommand(argv, io)` 的
  返回值与 `io` 收到的行（不依赖被 runner 接管的 stdout，同 `workspace.ts` 的 `WorkspaceCommandIO` 范式）。

## Out of Scope

- `tail -f` / 跟随 / 分页游标 / 过滤（边界 3）。
- `log-io.ts` 的反向读（边界 4）。
- 读侧修复 torn tail（边界 5）。
- 把 `daluo ls` / `daluo usage` 改成走反向读：**那是有价值的后续**（它们今天逐会话全量），但它要动的是
  「一个会话需要哪些字段」的口径（`title` / `archived` / `forkedFrom` 都是 **fold 态**，反向读给不了），
  属另一件。本片只交付**原语 + 一个真消费方**。
- 会话日志导出 / 压缩：HTTP 侧已有 `GET /sessions/export`（`spec/session-export.md`，已实现于
  `server.ts:3822`），CLI 侧 `daluo log --export` 也已落地（`G8-26`，见该 spec 演进节）；**压缩**仍不做
  （该 spec Out of Scope 第 1/2 条）。

## 演进

> 这一节已迁出（2026-11）：正文见 `session-log-inspect-history.md`（同名小节）。

## 演进：损坏日志的**可见 / 可读 / 可归因**（2026-11-25）

**现场**：本机 144 份会话里 **15 份**校验和不匹配（mtime 全是 `Nov 10 14:34:12`，一次批量拷贝留下的）。
三条路全堵着：`daluo log` 直接报错退出 4、`--repairs` 说「无修复记录」、`usage` 一律 `[corrupt]` 分不出原因。
更糟的是**行号是错的**——`取尾部事件` 报「第 12 行」，而坏行其实在第 84 行（窗口内相对行号），照它去修只会改错行。

**原则不变**：真相读（`loadEventsDetailed` / `readTailEvents`）**遇到中间坏行必须 fail loud**——不给它加
「跳过坏行」的开关，否则所有调用方都能一键关掉完整性，校验和就白做了。

**三处补齐（全部只读）**：

1. **绝对行号**（`jsonl-tail.ts`）：`readTailEvents` 捕获 `CorruptLogError` / `SessionFormatUnsupportedError` 后，
   在**错误路径**上做一次全量扫描定位首个坏行，再用绝对行号抛。正常读零代价（窗口内相对行号只用于错误文案）。
2. **抢救读**（新 `session/storage/jsonl-salvage.ts` + `daluo log --salvage [--lines N]`）：逐行校验，
   坏行（校验和不匹配 / JSON 解析失败 / 非对象 / 版本不认识 / schema 失败）**记进 `skipped` 并继续**，
   其余事件照常给尾部 N 条；stderr 逐条「跳过第几行：为什么」（>10 条折叠），并明说**没有改盘**。
   可与 `--lines` 同用，与 `--repairs` / `--export` / `--tree` 互斥。
3. **归因**（`usage.ts`）：`corruptReason` = `checksum` / `format` / `parse` / `other`，读数印成
   `[corrupt：校验和不匹配]`，checksum 档附一句指路 `daluo log <file> --salvage`。

**判据**：`jsonl-salvage.test.ts` 6 条（干净文件零跳过 / 校验和不匹配给绝对行号 / 中间坏行·非对象·陌生类型·
schema 四类原因 / **只读：字节不变** / ENOENT 空结果 / 版本过新）；`jsonl-tail.test.ts` 1 条（80 条事件里第 71 行
坏 ⇒ 报 `:71:` 而不是窗口内行号）；`log.test.ts` 2 条（`--salvage` 读得出来而真相读仍 exit 4；三出口互斥）；
`usage.test.ts` 2 条（checksum 与 parse 分得开、前者指路）。

**边界（如实记）**：抢救读**不修文件**（不重算校验和——那等于替篡改背书），也不承诺「读出来的会话可续写」
（seq 空洞仍在；要续写仍须让真相读通过）。版本比代码新时如实回一行原因，不假装读完。

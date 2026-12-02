# 统一错误契约（R3）：`code` 必填、枚举、由状态码兜底

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R3**（统一响应契约）。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「产品暂无人使用，可进行破坏性变更，
> 但**需要文档记录**」。同片的另一件（**R4 请求体上限可配**）在 `spec/web-transport.md` §7；
> 路由表与注入在 `spec/web-routing.md`，静态面在 `spec/web-static.md`。

## Problem Statement（实测，带计数）

清单原话：「`{error, code?}` 的 `code` **时有时无**（`/chat` 400 无 code、`/answer` 无 code、
`/terminal` 用 `bad-request` 之类）——我不能依赖它。」

本仓实测（`.scratch/r3/scan.mjs`：按大括号配对切出每个 `json(<status>, {…})` 的响应体，逐个看有没有
`code:`；**不是**按行 grep——多行响应体会被 grep 漏掉）：

| 状态 | 响应数 | 其中**没有** `code` |
|---|---|---|
| 400 | 124 | **23** |
| 401 | 1 | **1** |
| 404 | 35 | **4** |
| 405 | 4 | 0 |
| 409 | 18 | **3** |
| 413 | 6 | **3** |
| 500 | 12 | **2** |
| 501 | 2 | 0 |
| **合计** | **202** | **36** |

三条具体证据：

- `server.ts:1023` `json(400, { error: 'body 非 JSON' })`、`server.ts:1068`
  `json(400, { error: '缺 prompt（非空字符串）' })` —— 同一个 `/chat` 上的两个 400，
  一个**有** code（`meta 值必须是字符串` 那条，本会话刚加的）一个**没有**。
- `server.ts:1027` `json(401, { error: 'token 不对（用启动行打印的那个）' })` —— **唯一的 401 没有 code**。
- **码与状态码互相矛盾**：4 处 405（`server.ts:2253` / `2282` / `2408` / `2437`）写的是
  `code: 'bad-request'`；而 413 在 `server.ts:975`（静态超限）用 `too-large`、
  在别处又有不带 code 的。

于是产品能拿到的只有 `error` 这句**人话**——它随文案改动而变，`switch` 不了、i18n 不了，
也就无法真正依赖（清单原话）。**非对象体的错误响应：0 处**（全是 JSON 对象），所以统一收口没有例外。

## Solution

新增 `packages/server/src/error-codes.ts`（**纯函数，不碰 IO**）：

```ts
export const ERROR_CODES = [...] as const           // 封闭词表（见下）
export type ErrorCode = (typeof ERROR_CODES)[number]
export const DEFAULT_ERROR_CODE: Readonly<Record<number, ErrorCode>>   // 状态码 → 缺省码
export function isErrorCode(v: unknown): v is ErrorCode
export function withErrorCode(status: number, body: unknown): unknown  // 给 4xx/5xx 补码；越界即抛
```

`server.ts` 的 `json(status, body, headers)` 是**所有** JSON 响应的唯一漏斗（实测：静态面也走它，
`server.ts:967-969`），在那里对 `status >= 400` 调一次 `withErrorCode`。转发与适配器那两处
（node:http 的 413）也调同一个函数——**同一份形状，没有第二条路**。

词表（23 个，一条不许少、一条不许多）：

| 来源 | 码 |
|---|---|
| 状态码推出的通用码（同时也是 `DEFAULT_ERROR_CODE` 的值域） | `bad-request`(400) `unauthorized`(401) `forbidden`(403) `not-found`(404) `method-not-allowed`(405) `conflict`(409) `payload-too-large`(413) `unsupported-media-type`(415) `internal`(500) `not-implemented`(501) `too-many-requests`(429，2026-12-02 随会话级并发闸新增：等 `Retry-After` 再来) `service-unavailable`(503，2026-12-02 随就绪探针 `/ready` 新增：未就绪不是出错，编排器据它摘流量) |
| 领域特定的显式码（比状态码更具体，写在 payload 里） | `busy` `disabled` `unsupported` `unknown-command` `unknown-app` `outside-workspace` `not-directory` `not-regular-file` `not-text` `no-screen` `launch-failed` `corrupt-session` `unsupported-format` |

> 后三个（`not-directory` / `not-regular-file` / `not-text`）是**补进去的**：它们由 `files.ts` 的
> `FileApiError` 拼出来，第一版的取源只扫了 `server.ts` 的字面量，于是漏掉——上线即让那几条端点变 500
> （全量跑逮到）。教训写进结构门：**闸的扫描面要盖住"码能从哪来"，不是"我最常改哪个文件"**。

`withErrorCode` 的判定（顺序即语义）：

1. `status < 400` ⇒ **原样返回**（R3 只管错误形状；见决策 6）。
2. 体不是 JSON 对象 ⇒ **抛**（错误响应必须有结构化的 `error`；实测当前 0 处违反）。
3. 显式给了 `code` ⇒ 必须在词表里（不在就**抛**）；**显式优先**，不改写。
4. 没给 ⇒ 查 `DEFAULT_ERROR_CODE[status]`；查不到也**抛**（新增状态码必须进映射表）。

## 决策（含「为什么不是另一种写法」）

**决策 1：不做「响应适配器」（清单给的备选），只把错误形态定稳。**
理由来自本仓的现实：`RouteDef.run` 返回的 `Response` 基座**原样透传**（R1 已给的自由度）——
产品要在自己的路由上发 `{success,code,message,data,requestId}` 信封，**现在就能发**，
不需要新接缝。而"全局响应适配器"反而会**拆掉内建 UI**：`ui.ts` 的前端直接读 `/sessions` 的
`sessions`、`/chat` 的 `reply`，一个把 200 也裹进信封的 wrapper 会让内建页面当场白屏。
所以基座该负责的是**错误形态可预测**，不是"替产品包装响应"。
（清单原话也是两句并列：「至少需要基座**不跟我抢响应体**、且**错误形态可预测**」——
第一句已经由 R1/R2 满足，本条补第二句。）

**决策 2：`code` 由状态码**兜底**，而不是"每条错误都手写"。**
202 处错误响应里手写码必然漂移——**现状就是漂移的证据**：36 处没有码、4 处 405 写着 `bad-request`。
兜底映射是一张**声明表**（`DEFAULT_ERROR_CODE`），一个地方定，所有 `json(400, …)` 自动一致；
要到更具体的码时才显式写（`busy` 之于 409）。这与本仓"分支必须是 Step 不是 if / 枚举要收敛到一处"
是同一条原则落在响应契约上。

**决策 3：推不出又没给 ⇒ **抛**；显式码不在词表 ⇒ **抛**（fail loud）。**
"少一个字段"是最难查的一类缺陷（客户端读到 `undefined` 才炸，离现场很远）。在**服务端**当场抛出，
配上结构门（判据节），就能把"新加了个 422 却忘了进映射表"变成**测试期**的红，而不是线上的静默。
抛出位置在 `json()` 里，落在派发的 `try` 内 ⇒ 最坏情况是一条 500（带 `code: 'internal'`），
而不会把响应变成空 body。

**决策 4：通用码与领域码**同一个词表**，不搞两层。**
产品最想要的用法是 `switch (code)` 能**穷尽**。分两层（"HTTP 码"+"业务码"）必然有人只查一层，
漏掉的那一层就变成默认分支里的一团 if。18 个码一次性穷尽，比"两层各 9 个"好审计。

**决策 5：`code` 是**机器读的**，`error` 是给人读的——两者都要。**
只给码会把"为什么"降级成查表；只给人话则产品无法分支。所以形状固定为 `{ error: string, code: ErrorCode }`，
`error` 的文案**不构成契约**（可以改），`code` 构成契约（改就是破坏性变更，要进本文件）。

**决策 6：成功响应不带 `code`。**
R3 是**错误**契约。给 200 也塞 `code: 'ok'` 是另一种契约（产品的信封才有"成功码"这个概念），
基座不替它决定；内建 UI 也不读它。**这条是有意的边界**，不是漏做。

**决策 7：`busy`（409）只是**提前告知**，并发防线落在「写入门」上（2026-11-14，issue #27）。**
「该会话正在跑 / 有别的写者」的判定由 `packages/server/src/writer-guard.ts` 的 `writerBusyReason`
一处给（本进程注册表 ∪ `runningLogs` ∪ 通道 ∪ 跨进程写者锁），原先 5 份手抄的短路顺序已收敛。
但**判定通过不等于可以写**：判完到落盘之间那一轮可能刚好起来（TOCTOU），所以凡读改写的端点都要
在**写入门**内（`withSessionLog`，闸键是规范化文件路径）再判一次。写进契约的是这两句：
`409 busy` 是给用户的**可预期错误**，不是对并发的保证；保证在闸里——两条并发请求的结局是「都成、
seq 连续」，而不是「一条被判 busy」。

**决策 8：已知领域状态**统一分类**，按类认、不按文案认（2026-11-16，issue #28 / #32）。**

这一片之前的状态：四类**用户可触发**的领域状态各自以不同方式变成 `500 { code: 'internal' }`——
写者忙（`/chat`）、日志损坏/截头（`/page`、`/sessions/anchors`、`/queue`、`/sessions/{archive,fork,rename}`、
`/goal`）、日志格式比本 build 新、用户输入大到单个事件超限（`/sessions/rename`、`/session-model`、`/goal`）。
`500 internal` 的语义是「服务端 bug」，于是客户端会对**一份坏日志**无限重试，监控会把正常的并发保护
记成服务端崩溃（真机证据在 issue 里，逐端点列了表）。

分类**只有一个地方**：`packages/server/src/error-classify.ts` 的 `classifyRouteError`（纯函数）+ 
`classifiedErrorResponse`（命中就给响应）。两个接缝：

- **派发兜底**（`server-handle.ts` 的 `catch`）：接住所有「路由不自己 catch」的端点；
- **路由自己的 500 分支**（`session-routes.ts` ×6 / `goal-routes.ts` ×2 / `input-routes.ts` / `provider-routes.ts`）：
  这些 catch 里 `return json(500, …)`，不 rethrow —— 只改兜底接不住它们，所以每处在 500 之前插一行
  `const 分类 = classifiedErrorResponse(error); if (分类 !== undefined) return 分类`。

映射表：

| core 的具名错误 | 状态 | 码 | 为什么是这个 |
|---|---|---|---|
| `WriterBusyError`（新增） | 409 | `busy` | 与 `/sessions/rename`、`/queue` 既有的「忙」同一个码；处置是「等这一轮结束」 |
| `CorruptLogError`（新增） | 409 | `corrupt-session` | 日志坏了，**重试永远不会成功**；要用户去修/弃档 |
| `SessionFormatUnsupportedError`（既有） | 409 | `unsupported-format` | 文件没坏，是比代码新——要升级，不是修文件（两者不许混成一个码） |
| `EventTooLargeError`（既有） | 413 | `payload-too-large` | 与请求体超限同一处置（缩小输入），复用既有码而非再开一个 |

未命中的错误**仍 500 `internal`**：真 bug 不该被包成领域错误。

**为什么按类不按文案**：文案是给人读的、会改（本仓改过多次），而 `startsWith('corrupt session log')`
这种判据正是 R3 要消灭的东西——我们不该自己先犯。为此在 core 里补了 `CorruptLogError`（`jsonl-lines.ts`，
`requireRecord` 与 10 处 `corrupt session log` 抛出点改用它）与 `WriterBusyError`（`writer-lock.ts`），
并把两处「格式版本过高」从匿名 `Error` 换成既有的 `SessionFormatUnsupportedError`（文案逐字未动——
CLI 的 `errors.ts` 按那句原文认这一档）。

**为什么 409 而不是 422**：与本仓既有的「资源状态与请求冲突」一致（`conflict`/`busy`/`disabled` 都在 409）；
422 会在 `DEFAULT_ERROR_CODE` 里新开一个状态码，且产品的 `switch (code)` 已经以 409 为一族。

## 破坏性变更（逐条，用户口径要求记录）
1. **36 处此前没有 `code` 的错误响应现在有了**（客户端此前读到 `undefined`，现在读到枚举值）。
2. **`too-large` → `payload-too-large`**（**4 处**：静态超限 `server.ts:988`、上传两处
   `server.ts:1368` / `:2893`、文件读面 `files.ts` 的 `FileApiError(413, …)`）：与 413 的缺省码统一。
   旧名字是历史遗留——同一个语义两个名字正是 R3 要消灭的东西。既有三条判据（`files.test.ts` /
   `static.test.ts` / `terminal.test.ts`）**跟着实现改**（闸要跟着实现走）。
3. **4 处 405 的 `code: 'bad-request'` → `method-not-allowed`**：码与状态码此前互相矛盾。
4. `ERROR_CODES` / `ErrorCode` / `DEFAULT_ERROR_CODE` / `isErrorCode` / `withErrorCode` 从
   `@daluo/server`（入口 `src/server.ts`）导出——产品据此**穷尽 switch**，不必抄字面量
   （对齐本仓"名称常量 + 结构门禁"的既有做法，如 `tools/names.ts` 与 tool-names 那道闸）。
5. **`FileApiError.code` 的类型从 `string` 收成 `ErrorCode`**：写错码由**编译器**拦（判据里那条 tsc 变异验过），
   运行时那句 `withErrorCode` 的抛只是第二道。
6. **四类领域状态不再返回 500**（决策 8）：写者忙 → `409 busy`、日志损坏/截头 → `409 corrupt-session`、
   格式过新 → `409 unsupported-format`、单事件超限 → `413 payload-too-large`。受影响端点逐条见 issue #28 / #32
   的表；客户端若此前按 500 做重试，现在会拿到「别重试」的信号。
7. **词表新增两个码**（`corrupt-session` / `unsupported-format`，均为 409 的显式码）——产品的穷尽 `switch`
   需要跟着加两个分支。

## Out of Scope（本片不做）

- **响应信封**（`{success,message,data,requestId}`）：产品的读模型，长在它自己的路由上（决策 1）。
- **成功响应的码表**：见决策 6。
- **R7 服务端会话与撤销 / R8 反代白名单**：各自单独一片。

## 判据与验证（全部实红过）

**`packages/server/test/error-classify.test.ts`，12 条**（决策 8 的判据）：

- **纯函数 5 条**：四类具名错误各自的状态/码（并断言 `busy` 的文案仍带 pid、坏日志与格式过新**不是**同一个码、
  413 的文案含 core 的原话「事件体积超限」）；未命中不硬猜（普通 `Error` / 字符串 / 长得像但不是的鸭子对象
  都返回 `undefined`）；`classifiedErrorResponse` 命中给响应且码在词表里、未命中给 `undefined`。
- **接线 1 条**：注入五条路由各抛一类，逐条断言状态/码（普通错误仍 500 `internal`）。
- **真会话 3 条**（`/page` = 兜底路径；`/sessions/anchors`、`/queue` = 路由自己 catch 的路径）：
  含 `null` 行的会话 → 409 `corrupt-session`；截头（首条 seq=5）→ 409 `corrupt-session`；
  `{"$daluoFormat":999}` → 409 `unsupported-format`。
- **超大输入 2 条**：1MB title → `/sessions/rename`、1MB objective → `/goal`，都是 413 `payload-too-large`
  **且** `error` 含「事件体积超限」。后半句是**防假绿的关键**：请求体适配器自己拦 1 MiB 时状态与码
  **完全相同**（都是 413 `payload-too-large`），只看状态码的话分类器整段没生效也照样绿。
- **写者忙 1 条**（issue #32 的真机复现）：慢 mock 下两个并发 `/chat`，第二个 409 `busy`、第一个 200、
  日志 seq 连续可 `restore`。**前置**：先轮询到 `*.jsonl.writer` 真的出现再发第二个——否则「第二个 409」
  可能只是撞上了别的错。

**变异 4 处，全部真红**（改完即还原，逐字节核对）：

1. 删掉派发兜底的分类 ⇒ 注入路由 + `/page` 损坏 + 格式过新 + 写者忙（4 条红）；
2. 删掉各路由里那 9 处 `classifiedErrorResponse` 判定 ⇒ 截头 / 1MB title / 1MB objective / `/queue`（4 条红）；
3. `claimWriterLockOrThrow` 退回 `throw new Error(writerBusyMessage(pid))` ⇒ 写者忙那条红（1 条红）；
4. 把判据里的输入放大到 2 MB（改由请求体适配器拦）⇒ 两条超大输入红在**「事件体积超限」**那句断言上
   （证明第 4 节的防假绿断言真的有效）。

**`packages/server/test/error-contract.test.ts`，9 条**：

- **纯函数 5 条**：九个状态码各自补对缺省码 + 2xx 原样；显式码优先（`busy` / `outside-workspace` /
  `no-screen` / `not-text`）；fail loud 三条（码不在词表 / 422 没进映射表 / 体不是对象）；
  词表自洽（去重、映射值都在词表里、映射键都是 4xx/5xx、`too-large` 已废）；
  **产品拿得到**（从包入口 `src/server.ts` 取的词表与内部那份**是同一个对象**，不只是"能编译"）。
- **真 HTTP 扫面 1 条**：11 个探针各命中一种错误（404 未知路径 / 401 无凭证 / 400 body 非 JSON /
  400 缺 prompt / 404 未知 run / 400 status 非法 / 400 meta 没等号 / **405 方法不对（并断言码是
  `method-not-allowed`）** / 413 体超限（2 MiB 真发）/ 500 注入路由抛错 / 403 注入路由角色不够），
  每个都断言 `code ∈ ERROR_CODES`。
- **结构门 3 条**（扫**整个 `packages/server/src/`**，剥块注释后取 `json(<三位数>, {` 的状态码、
  `code: '…'` 与 `new FileApiError(<n>, '…'` 的码）：①状态码都进映射表（扫描数下限 150）；
  ②码都在词表里（下限 100）；③**闸自证能红**——喂一段带野状态码（422）与两个野码的样本，
  两类都必须被逮到（同 `check-erasable` 的"自检"先例）。

**变异 11 处，全部真红**（`.scratch/r3/mutate-r3.mjs`；还原后逐字节一致、基线退出码 0）：
json() 不补码 / 只有 4xx 补 / 显式码不校验 / 状态码没缺省码时静默放过 / 2xx 也塞码 /
405 退回 `bad-request` / 适配器 413 绕开漏斗 / 词表删一项 / 映射表删一项 / files.ts 退回 `too-large` /
**类型门**（往 `files.ts` 塞词表外的码 → `tsc` 报 TS2345）。

### 本片自己踩的两个坑（都记下来，都是"闸"的教训）

1. **结构门第一版只扫 `server.ts`** ⇒ `files.ts` 里 `FileApiError` 拼出来的三个码逃过预览，
   四条端点当场从 404/415 变成 500。**全量跑逮到的**。修法两条：词表补三个码 + 扫描面扩到整个 `src/`，
   并把 `FileApiError.code` 收成 `ErrorCode`（能交给类型挡的就不靠自觉）。
2. **变异 ⑪ 第一版"没红"是判据写错**：tsc 打印的是**展开后的联合**（`not assignable to parameter of
   type '"disabled" | "bad-request" | …'`），**不含别名 `ErrorCode`**——我按别名去找，于是把一条
   真红的变异记成了"没红"。改成认「`files.ts(行,列): error TS…`」后真红。
   另一条同类：变异 ⑧ 第一版删了整行，留下悬空的 `（会话在跑）` ⇒ **语法错误**、报 "Tests no tests"
   （**红的理由不对**）；改成只删 `'busy',`（余下的 `// 注释` 仍是合法一行）才是那条断言真的红。

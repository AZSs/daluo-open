# 分层包 + 传输抽象：分帧双向字节流 + 传输中立客户端

> 状态：**accepted（本片）**。`G9-15`（来源 `H#27`；`C§1.7`）。
> 一句话：在「agent 内核」与「谁在驱动它」之间加一层**分帧的双向字节流**——
> 同一份路由上层，HTTP 与「帧管道」都能承载；客户端因此**不知道也不关心**底下是 HTTP 还是别的。

## Problem Statement

`spec/web-transport.md:15` 立项时就预言了这一件：「桌面端将来用自定义协议/**帧管道**，上层不该重写」；
同文 `:20` 把它落成 `Request → Response` 的**载体无关 seam**（`packages/server/src/server.ts:682`
的 `createDaluoFetch`，交出 `DaluoFetchHandle.fetch`）。**服务端半边因此已经在了**——
node:http（`server.ts:4069` 的 `createDaluoServer`）只是这个 seam 的**一个**适配器。

缺的是另外半边（本片立项前实测：全仓 `cbor` / `framing` / `transport-neutral` **三词全空**）：

1. **分帧**：现有两条线上格式都**靠「一行一 JSON」划界**——CLI 的 NDJSON
   （`packages/cli/src/output.ts:97` `ndjsonLine`）与 SSE（`packages/server/src/events.ts:9`
   「`data` 用单行 JSON（换行会被转义）⇒ 事件正文里的换行不可能截断帧」）。「行」这个边界只在
   **文本单向流**上成立：它要求载荷里不许有裸 `\n`（二进制只能 base64 / 转义），
   而且**没有「这一段有多长」的显式声明**。
2. **第二个载体**：seam 有了，但**只有 node:http 一个适配器** ⇒ 「载体可替换」这句话
   没有被任何判据钉住。
3. **客户端**：daluo 从来没有「远端客户端」这个件——要驱动一个跑着的 daluo，今天只能**手写**
   `fetch` + SSE 解析（`packages/server/test/*.test.ts` 里那套手工 cookie 活）。

**这不是重复造**：NDJSON 是**一次性、单向、行界**的输出档；SSE 是**单向、行界**的推送；
本片要的是**双向、字节界、长度前缀**的一条通道——三者只在「都传事件」上重合，
**划界机制与方向都不同**（对照表见「边界」）。

## 参考语义（逐条带出处）

**上游（pi）**

- `pi/packages/protocol/src/framing.ts`（151 行）：`encodeFrame` 给载荷加 **4 字节大端无符号长度**；
  `FrameDecoder` **增量**吃任意 chunk、吐出完整载荷；`DEFAULT_MAX_FRAME_LENGTH`（16 MiB）与
  `FrameError`（超限 / 截断 / 已关）。
- `pi/packages/client/src/transport.ts`（18 行）：`ByteTransport`（`send`/`close`）+
  `ByteTransportHandlers`（`onData`/`onClose`/`onError`）+ `ByteTransportFactory`——**客户端只认这三张脸**；
  连 `pi/packages/client/src/unix.ts`（299 行）都只是**其中一个**工厂。
- 本仓调研稿 `.scratch/agent-gap-research/H-pi-wave-spica-vega.md`（§3.F 机制 27）：
  「分层包 + 传输抽象，让同一 agent 内核同时服务 CLI / IDE / 桌面 / 服务端」。

**本仓（复用而不重造）**

- `packages/server/src/server.ts:682` `createDaluoFetch`；`:362-386` `DaluoFetchHandle`
  （`fetch` / `launchToken` / `routes` / `runs` / `close`）。
- `packages/server/src/server.ts:4069` `createDaluoServer`——node:http 适配器（`IncomingMessage → Request`）。
- `packages/server/src/events.ts:8-10` SSE 的三条不变量（路径门 / 帧安全 / 只读完整行）——
  本片**沿用其精神**（「半个帧不许当整帧发出去」），但**换掉划界机制**：
  长度前缀 ⇒ 载荷里的 `\n` 与二进制天然安全，不需要「靠转义」。
- `spec/web-transport.md:110`「**取消必须真的停**」（seam 的唯一取消方式是 `response.body.cancel()`）。

## Solution

新包 `@daluo/protocol`（**零依赖**，`packages/protocol/`），四个模块 + 一个载体适配器。

### 1. 分帧（`src/framing.ts`）

- `FRAME_HEADER_LENGTH = 4`；`DEFAULT_MAX_FRAME_LENGTH = 16 MiB`（与上游同值）。
- `encodeFrame(payload: Uint8Array): Uint8Array`——4 字节**大端**长度 + 载荷。
- `class FrameDecoder`——**增量**：`push(chunk) → Uint8Array[]`（一次 push 可吐 0..n 帧，
  一帧也可跨多次 push）、`end()`。三种终态 `open` / `ended` / `failed`；**失败要粘住**
  （`failed` 之后一切调用抛 `FrameError`，否则「解码器坏了」会被读成「对端没发东西」）。
- 规则：声明长度 > 上限 ⇒ **读到载荷之前**就抛（不等把 16 MiB 读进来）；
  `end()` 时半个帧 ⇒ 抛（「写方写到一半就没了」必须与「正常结束」可分）。

### 2. 传输 seam（`src/transport.ts`）

`ByteTransport`（`send(chunk): Promise<void>` / `close(): void`）、`ByteTransportHandlers`
（`onData` / `onClose` / `onError`）、`ByteTransportFactory`。**客户端与载体都只认这三张脸**——
换传输（unix socket / stdio / 自定义协议）不动上层。

### 3. 消息（`src/messages.ts`）

帧载荷 = **UTF-8 JSON**。客户端 → 服务端：

| 消息 | 形状 | 语义 |
|---|---|---|
| `hello` | `{type:'hello', version}` | 必须**第一帧** |
| `request` | `{type:'request', id, method, path, headers?, body?}` | `body` 是 base64 |
| `cancel` | `{type:'cancel', id}` | 取消在飞请求（**必须真的停**） |

服务端 → 客户端：`hello` / `hello_error` / `response_start {id,status,headers}` /
`chunk {id,data}` / `end {id}` / `fail {id,error}`。
**流式与非流式同一条路**（`response_start` → 0..n `chunk` → `end`）⇒ 客户端只有一份状态机。
坏 JSON / 未知 `type` ⇒ **抛**（不静默丢帧）。

**线格式只有一个组合点**：`encodeFramedMessage(消息) = encodeFrame(encodeMessage(消息))`。
这两步**分开调用会静默出错**——漏掉 `encodeFrame` 时，对端把载荷的前 4 个字节当长度
（`{"ty` = 2066380921 ⇒ 远超 16 MiB 上限 ⇒ **握手刚开口就被判坏帧断开**），而报错里只有
「帧长度超上限」，看不出是谁漏了哪一步。本片第一版正是这么写的（客户端三处 + 载体一处），
判据把它抓出来了。捆成一个名字后，「该往传输里灌什么字节」只剩一种写法；
收方向不需要对应物（`FrameDecoder` 划出载荷，再交给 `decodeMessage`）。

### 4. 客户端（`src/client.ts`）

`createClient({transport: ByteTransportFactory, version?})` →

- `ready(): Promise<void>`——等握手；版本不符 ⇒ reject（**fail loud**，不许「先跑起来再说」）。
- `fetch(method, path, opts): Promise<{status, headers, body: Uint8Array}>`——收全。
- `stream(method, path, opts): Promise<{status, headers, chunks: AsyncIterable<Uint8Array>, cancel(): void}>`。
- `close()`。

`request()`/`stream()` **自动等到 `ready()`**（调用方不必手写握手顺序）。

### 5. 载体适配器（`src/carrier.ts`）

`attachFramedCarrier(transportFactory, {fetch, authority, version?})`——双向字节流 ↔ 任意
`(request: Request) => Promise<Response>`。**两端形状对称**：客户端与载体都从 `ByteTransportFactory`
（`(handlers) => transport`）拿传输——「谁提供 handlers」不因端而异：

- `hello` → 回 `hello`（版本不符回 `hello_error`）；
- `request` → `new Request(\`http://${authority}${path}\`, {method, headers: {host: authority, ...headers}, body})`
  → `fetch` → `response_start` + `chunk`* + `end`（响应体的 `ReadableStream` **逐块**转出去）；
  `fetch` 抛 ⇒ `fail`（**不是静默断连**）；
- `cancel` / 传输断 ⇒ `AbortController.abort()` 并 `response.body.cancel()`——
  `spec/web-transport.md:110` 那条「取消必须真的停」在**这条载体上**同样成立。

## 边界

**与既有两条线上格式的分工（防「重复造」）**

| | NDJSON（`--output-format stream-json`） | SSE（`GET /events`） | 本片（分帧） |
|---|---|---|---|
| 方向 | 单向（进程 → stdout） | 单向（服务端 → 客户端） | **双向** |
| 划界 | 行（`\n`） | 行（`data:` + `\n\n`） | **4 字节长度前缀** |
| 载荷里的 `\n` | 必须转义 | 必须转义 | **无所谓** |
| 二进制 | 不可（要 base64） | 不可（要 base64） | **原样** |
| 生命周期 | 一次运行 | 一个订阅 | 一条通道，多请求 |

- **载荷用 JSON，不自造 CBOR**（本片与上游**有意不同**的一条）：编码与分帧**正交**——
  分帧只关心「这段字节有多长」。本仓已有唯一的序列化器（事件走 `serializeEvent`、CLI 走 `ndjsonLine`），
  再自造一个 CBOR 编解码器（上游 ~430 行）**今天没有任何消费方**，属**铺空壳**
  （`spec/agent-parity-roadmap.md:454`「不要把『功能名有了』当成『能力有了』」）。
  CBOR 作为**同一个 `ByteTransport` 上的另一种载荷编码**留在演进里。
- **不改 `@daluo/server` 的源码**：载体适配器住在协议包（它只需要 `(Request)=>Response`）；
  `@daluo/server` 的改动只有 `package.json` 加一条**测试用**依赖。`createDaluoFetch` / `createDaluoServer`
  **一字不动** ⇒ 全仓既有 `server.ts:<行号>` 引用零风险。
- **`authority` 由载体决定**，与 `spec/web-transport.md:43` 的约定一致（HTTP 适配器取 Host header；
  本载体把它做**显式配置**并写进 `host` header，让信任围栏照常工作）。
- **不做连接复用 / 多路复用**：一条 `ByteTransport` 就是一条通道；要并发就开多条。

## Testing Decisions

判据分两处：协议包内（纯件）+ `@daluo/server` 内（**真 seam 端到端**）。

`packages/protocol/test/`：

- ★ **分帧三种边界**：一帧**跨多次** push（header 也要跨）、**一 chunk 多帧**、**空载荷**（0 长度是合法帧）。
- ★ **截断**：`end()` 时半个帧 ⇒ `FrameError`；**正常结束不抛**（两条一起才有意义）。
- ★ **超上限**：声明长度 > 上限 ⇒ **读到载荷之前**就抛；`failed` 后再次 push **仍抛**（失败粘住）。
- ★ **帧安全**：载荷带 `\n`、带二进制（`0x00..0xff`）⇒ 原样进出（对照 `events.ts:9` 的「靠转义」老路）。
- **消息**：每种消息 round-trip；坏 JSON / 未知 `type` ⇒ 抛。
- **客户端状态机（对假服务端）**：握手顺序、版本不符 reject、`fail` 传成 reject、`stream` 的 `cancel()`。

`packages/server/test/framed-carrier.test.ts`（**真消费方**）：

- ★ **端到端跑真会话**：`createDaluoFetch`（脚本化 `LlmClient`）→ `attachFramedCarrier` → `createClient`；
  客户端 `POST /auth` 换 cookie → `POST /chat` 拿到真 `result`——**全程只有分帧字节**（不碰 `fetch`/HTTP）。
- ★ **流式**：客户端 `GET /events` ⇒ 连续拿到事件帧（与 `/chat` 是**同一条**通道）。
- ★ **取消真的停**：`stream(...).cancel()` ⇒ 载体侧中止、不再有 `chunk`。
- **坏帧不崩载体**：喂一段非法帧 ⇒ 载体关闭、进程不崩。

两条**因变异存活而补**的判据（**不是**先红那一批，如实记，见 `packages/protocol/test/`）：

- **空载荷消息要在样本里**（`body: ''` / `data: ''`）：`要文本`（允许空串、区别于 `要字符串`）的
  唯一理由就是「空体的 base64 是空串」；样本里没有空载荷 ⇒ 这条设计没有任何判据钉住，
  「把它退回 `要字符串`」的变异会**存活**。
- **版本不符时载体回的是 `hello_error`**：客户端自己的版本校验兜不住这一格——「载体回
  `hello_error`」与「载体回一个自己版本的 `hello`、由客户端发现不符」**都让 `ready()` reject**，
  所以只测「reject」会漏掉「明确拒绝」这条（把载体的版本判断整个删掉，那一格依然绿）。

## Out of Scope

- **CBOR 载荷编码**：见「边界」（编码与分帧正交，等有消费方）。
- **多路复用 / 连接管理**（上游 `connection.ts` 的 `serverId`/`attachmentId`）：一条传输一条通道。
- **`daluo serve --stdio` / unix-socket 适配器**：本片只交付「seam + 一个载体 + 客户端」；
  真适配器由**将来的消费方**按证据加（`ByteTransportFactory` 就是为它们留的口）。
- **鉴权模型**：沿用 seam 既有的 cookie / launch-token（客户端自己带 `cookie` header），
  不另立一套（`spec/web-transport.md` 的射程）。
- **`@daluo/cli` 的 `attach` 命令**：本片不碰 CLI（真消费方是**测试**与将来的 IDE / 桌面端）。

## 演进

- **2026-10-08（本片）**：`G9-15` 落地——新包 `packages/protocol`（`@daluo/protocol`：framing /
  transport / messages / client / carrier）；`packages/server/test/framed-carrier.test.ts` 端到端打真 seam；
  `spec/embedding-sdk.md:176` 的 Out of Scope 更正为**指路已落**。
- **顺带收紧的闸**：`scripts/check-docs-site.ts` 的「引用不在基准」按该文件头注释的**原口径**（同名的
  任一条候选成立即通过）重写，并补一条自测。翻版原因：新包一加 `src/index.ts` / `src/client.ts`，
  裸 basename 引用（页面写 `index.ts:17`）会把**行数最多**的同名文件当成被引用者，于是这两个新文件
  被挂到两个与它无关的页面名下（实见 3 条）。**不是**放宽闸：`引用不在基准 必报` 的原有自测仍在，
  另外两条自测的红各自由一个变异钉住（见交付记录）。

## 演进：冻结的线上契约 —— 只增不改（`G3-33`，2026-10-13）

`TODO.md` 的 `G3-33` 要三件事：**只放类型与常量** / **不 import 内部实现** / **只增不改**；
外加一句「全量 payload 不进通道、用 seq 回查」。前两件**早已成立**（协议包零依赖、`exports` 只公开根，
未公开的深导入由架构闸 P3 判违规），本片把三件事都**变成机械判据**，并对第四句给出**如实定论**。

### 决策 1：冻结面 = 「类型成员 + 常量值 + 值侧签名」，快照落 `packages/protocol/surface.json`

`scripts/protocol-surface.ts` 用 TS 编译器枚举 `src/index.ts` 的导出，逐条记：

- **类型**：成员表（`成员名 → 「?: 类型」`归一文本）；**联合类型记各成分**（`ClientMessage` = 三个成分）
  —— 于是「删字段 / 改字段类型」与「加一条新消息」是**可区分**的两件事；
- **常量**：字面量值，**含常量算术**（`DEFAULT_MAX_FRAME_LENGTH = 16 * 1024 * 1024` ⇒ 记 `16777216`）。
  只认字面量的话，把上限从 16 MiB 改成 8 MiB 在快照里**一个字都不变**（两边类型都是 `number`），
  而那是**真·线上破坏性变更**（对端按旧上限发帧会被拒）；
- **值**：归一后的签名（`createClient` 之类——签名变了对调用方也是破坏）。

### 决策 2：棘轮对着 **`HEAD` 那一版**比（不是对着工作区快照）

与 `check-source-budget` 的 P3、`check-architecture` 的 P5 同一手法：破坏性判定拿 **`HEAD` 的快照**与
**当前代码**比 —— 「改代码 + 顺手更新快照」**绕不过去**。判定分两档：

| 档 | 内容 | 后果 |
|---|---|---|
| **破坏性** | 删导出 / 改 kind / **成员消失或改签名** / **常量值变** / **值侧签名变** | 判据**红**，没有豁免通道 |
| **允许（可加）** | 新导出 / **新的「可选」成员**（含新消息类型） | 只进 `additive` 清单；快照要显式更新（工作区快照一致性判据盯着） |

⚠️ **「加**必填**字段」不算可加**：线上契约里加一个必填成员 = 对端不填就解析失败 ⇒ 判**破坏性**。
「只增不改」的「增」指的是**向后兼容地增**（新成员必须带 `?`）。

**要改契约怎么办**：加新字段（可选）/ 新消息类型 / 新常量，**别改旧的**；确需破坏 ⇒ 那是**新的协议版本**
（`PROTOCOL_VERSION` + 新类型并存），不是改这一个文件。

### 决策 3：「全量 payload 不进通道、用 seq 回查」——**如实定论：本仓有意不同**

上游那句针对「通道带不动大 payload / 想避免重复传输」的场景。本仓的取舍与之相反，且有据：

- **事件通道逐条带 payload**（`events.ts` 的 `id: <seq>` + `data: <该事件的单行 JSON>`）——因为它服务的
  是**要直接渲染**的 UI/客户端，「只发 seq 再逐个回查」会把逐条渲染退化成 **N 次往返**；
- **seq 的用途是「续读与回查」**，这条性质**早已落地且已有判据**：`events.ts:68` 的
  `id` 用事件自身 seq（浏览器重连带 `Last-Event-ID` 回来据此续发，不重不漏）、`since` 按**日志真值**过滤、
  `/page` 按 seq 分页；判据在 `packages/server/test/events.test.ts`：
  `id = 事件 seq`（`:72`）、**从 `since` 重放再跟随**（`:167`）、300 条不丢且 seq 连续（`:97`）。
  ⇒ 本片**不新增重复判据**，直接把既有三条指出来（重复造一条同义判据只会增加维护面）。

**边界（如实记）**：本片**不**把事件通道改成「只发 seq」——没有消费方需要它（本仓没有「通道带宽受限」
的场景），而它会实打实伤到逐条渲染。

### 判据与变异

判据落 `packages/protocol/test/surface.test.ts` 5 条：

1. ★ 工作区快照 ⇄ 当前代码一致（漂移必须是一次可评审 diff：`npm run protocol:surface`）；
2. ★ **只增不改**：相对 `HEAD` 快照没有破坏性变更（首次引入时 `HEAD` 还没有快照 ⇒ 跳过，如实写在判据里）；
3. ★ **闸自证**：删导出 / 改常量值 / 成员消失 / 值侧签名变 / **加必填成员** ⇒ **各命中**；加可选成员 ⇒ **不算破坏**（只 additive）；
4. ★ 快照真覆盖类型与常量（≥30 条、`PROTOCOL_VERSION=1`、`DEFAULT_MAX_FRAME_LENGTH=16777216`、
   `ClientRequest` 六个成员含可选性、`ClientMessage` 三个成分）；
5. ★ 协议包**不 import 内部实现**（源码扫描：无 `@daluo/*`、无跳出包的相对导入）+ `exports` 只有根 + `dependencies` 为空。

**变异（在**已提交**的树上跑，四条全红）**：**M1** 改一处快照成员值（漂移）⇒ 判据 1 红；
**M2** 从 `index.ts` 删一个导出 ⇒ 判据 2 红（**这正是棘轮存在的意义**：它是唯一能拦住「删字段」的判据）；
**M3** 把 `DEFAULT_MAX_FRAME_LENGTH` 改小 ⇒ 判据 2 红（常量值变了）；**M4** 给 `ClientRequest` 加一个**必填**字段
⇒ 判据 2 红（对端不填就解析失败——「加字段」只有**可选**才算 additive）。

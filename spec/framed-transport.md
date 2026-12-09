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
  → `fetch` → `response_start` + `chunk`* + `end`（`ReadableStream` 逐块转出）；
  `fetch` 抛或同 id 在途重复 ⇒ `fail`（code 分别 fetch/duplicate-id）；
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
  （`spec/agent-parity-roadmap-history.md:120`「不要把『功能名有了』当成『能力有了』」）。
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
- **客户端状态机**：握手顺序、版本不符 reject、`fail` 传成 reject、`stream.cancel()`、重复 id 的 `fail`。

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

## 今天的接入状态（2026-11-12 复核，**别当成缺口**）

本片的交付是「seam + 一个载体 + 客户端」，**生产代码零接入点**——这是设计如此，不是没做完。
实测读数（可复核）：

| 项 | 读数 |
|---|---|
| 实现 | `packages/protocol/src/` 五个模块（`framing` / `messages` / `client` / `carrier` / `transport`）齐全 |
| 契约 | 冻结快照 + 只增不改棘轮（`scripts/protocol-surface.ts`，`G3-33`） |
| 生产调用点 | **0**：`attachFramedCarrier` / `createClient` 只出现在 `packages/protocol/test/client.test.ts` 与 `packages/server/test/framed-carrier.test.ts` |
| `@daluo/server` 的耦合 | 只有 `package.json` 一条**测试用**依赖（源码一字未改） |
| 发布物 | **不进**（`release:pack` 只打 `cli` 与 `core`）⇒ 仓外拿不到这个包 |

**今天真正可用的在线通道只有 HTTP**：`POST /chat` 发一轮；`GET /live?session=`（实时广播）与
`GET /events?session=&since=`（从日志偏移跟读）两条 SSE 收流，两条都声明 `auth: 'any'` ⇒
`Authorization: Bearer` 直连、不必模拟浏览器 cookie。**这条通道已经够跨语言**——任何能发 HTTP
、能读 `text/event-stream` 的运行时都能驱动 daluo，这也是当前唯一的跨语言接入面。

所以「帧协议没接进 server」既不是遗漏也不是缺陷：它等的是**一个真载体适配器**（`--stdio`、
unix-socket、桌面自定义协议），由那个消费方按证据加（`ByteTransportFactory` 就是为它们留的口，
见 Out of Scope）。在那之前，跨语言接入走 HTTP+SSE；要让帧通道变成「能用」的，判据不是「包里有
实现」，而是「线上有一条通道跑着它」。

## Out of Scope

- **CBOR 载荷编码**：见「边界」（编码与分帧正交，等有消费方）。
- **多路复用 / 连接管理**（上游 `connection.ts` 的 `serverId`/`attachmentId`）：一条传输一条通道。
- **`daluo serve --stdio` / unix-socket 适配器**：本片只交付「seam + 一个载体 + 客户端」；
  真适配器由**将来的消费方**按证据加（`ByteTransportFactory` 就是为它们留的口）。
- **鉴权模型**：沿用 seam 既有的 cookie / launch-token（客户端自己带 `cookie` header），
  不另立一套（`spec/web-transport.md` 的射程）。
- **`@daluo/cli` 的 `attach` 命令**：本片不碰 CLI（真消费方是**测试**与将来的 IDE / 桌面端）。

## 演进

> 这一节已迁出（2026-11）：正文见 `framed-transport-history.md`（同名小节）。

## 演进：冻结的线上契约 —— 只增不改（`G3-33`，2026-10-13）

> 这一节已迁出（2026-11）：正文见 `framed-transport-history.md`（同名小节）。

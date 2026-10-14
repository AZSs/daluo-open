# MCP 客户端 v1（local stdio，roadmap C2）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio 子进程 5 用例全绿）**。引外部工具进 daluo 的主通道：MCP（Model Context Protocol）local stdio server。**演进（2026-09-09）：remote streamable-http + 产品多 server 装配已接**（见「演进」节）。
> 自研最小实现，不引重型 SDK——JSON-RPC 2.0 over stdio（newline-delimited JSON）+ 工具注册进 daluo Tool。
> 对照 compat-sirius G 面「MCP 客户端 C2」；sirius/claudecode 有完整 MCP 体系，daluo 取最小闭环：能连一个真实 stdio server 并调它的工具。

## Problem Statement

daluo 内置工具集外，需要接入外部工具（编译器/lint/db/内部服务…）。MCP 是标准通道。v1 范围 = **local stdio**（子进程 + stdin/stdout JSON-RPC），覆盖最常见的本地 server；remote http/OAuth、SSE、OAuth 留后续（触发场景再长）。

## Solution

### 领域语言
- **JSON-RPC 2.0 over stdio**：每请求 `{jsonrpc:'2.0',id,method,params}`，stdout 逐行（newline-delimited JSON）；stderr 供日志。
- **initialize**：启动握手（protocolVersion/capabilities/clientInfo）；随后发 `notifications/initialized`。
- **tools/list**：拉 server 声明工具（name/description/inputSchema）。
- **tools/call**：执行 {name, arguments} → `result.content`（text blocks）+ `isError`。
- **daluo Tool 包装**：每个 MCP tool → 一个 daluo `Tool`（parameters=inputSchema；run → callTool）。

### 关键决策
1. `McpStdioClient`：spawn 子进程、逐行解析 stdout、按 id 配对 pending 请求（Map）、单写口（顺序写 stdin）、请求超时（默认 15s）。
2. `connectMcpServer(config)`：open（握手）→ listTools → 返回 `{ tools: Tool[], close() }`。
3. **工具名 = server 声明的 name**（两 server 同名冲突由装配方避免/将来 namespace `mcp__<server>__<tool>`）。parameters 直接用 MCP `inputSchema`（我们 dispatch 的 parametersToZod 兼容 JSON-schema 子集）。
4. 错误语义对齐 daluo：协议错/子进程退出/超时 → 对应工具 `{kind:'error',message}` 回 LLM；连接失败 fail loud（装配期就应暴露）。
5. 生命周期：`open()` 一次复用（进程常驻）；会话结束 `close()` kill。未 open 自动 open（首次 call 前）。
6. 结果：`content` 取 `type:'text'` 拼接；**非文本块点名不静默**（image → 落盘 + 说明行，
   audio/resource/未知 → 点名类型与条数）；`isError:true` → error result。
   ~~（image/其它 → 忽略并注明）~~ —— **2026-09-18 改判并落地**：那句「忽略并注明」从 C2 起只是承诺，
   实现里只有 `filter(type==='text')`，**一个字节都不说地丢掉**；「只有图的调用」回给模型四个字
   `(无输出)`。这在 **computer use**（见下「演进：computer use」）这类「主要产出就是截图」的 server 上
   等于工具全瞎。现落在 `core/src/mcp/blocks.ts`（`describeBlocks` + 落盘），由装配方给
   `artifactDir`（`<cwd>/.daluo/tool-results/mcp-images`，在 cwd 内 ⇒ policy 路径门放行、`.daluo/` 已 gitignore）；
   上限「每次 4 张 / 合计 8MB」是**本仓的选择**（一次截图 0.3~3MB、一轮会连拍很多张，不设会把工作区写爆），
   超限**照样点名**并说清原因。**如实记边界**：模型这一版**看不到图**（图像分片未接，见演进节），
   说明行里如实写着「本版本不把图给模型看」——**不许写成「见截图」**（那是把没给的东西说成给了）。

## Testing Decisions
- **真 stdio 真跑**：测试里写一个内联 demo MCP server（`node` 子进程，处理 initialize/tools/list/tools/call：echo/add），spawn 真实进程验证——非 mock。
- **好测试**：① 握手 + listTools 返回声明（echo/add）；② callTool echo/add 返回正确文本；③ server 声明的 error 工具 → isError → error result；④ MCP tool 注册成 daluo Tool 后 run 可调（含 dispatch schema 校验兼容）；⑤ 连接/超时失败 → 清晰 error。
- **判据**：真实 stdio server 全链路（连接→列出→调用）跑通 + typecheck 0 + 全量绿。

## Out of Scope（演进后）

- OAuth/PKCE 流程（RFC8414 需真 IdP——config 静态 headers/Bearer 覆盖 v1，401 给清晰错不崩）。
- tools/list 的 schema 复杂类型完整映射（array/enum/嵌套 object 超集 v1 未映射——inputSchema 子集被 parametersToZod 宽松兼容）；server→client 主动 request；notifications（无 id POST）v1 不做；旧版 HTTP+SSE（GET /sse + POST /messages，已被 streamable-http 取代）。
- daluo Tool 的 `maxResultSizeChars`：MCP 大结果走 dispatch 结果预算默认（50k）落盘 stub，无需 server 声明。
- ~~远端 MCP 工具副作用不过 OS 沙箱 **也不经权限 ask/deny gate** …后续可做 per-server 信任档。~~
  **2026-09-18 补上了那个「后续」**：per-server **副作用档** `effects: none|local|world`（见演进节）。
  留着的边界：仍**不过 OS 沙箱**（MCP 的副作用发生在我们管不到的进程里，沙箱是 spawn 面的东西）。

## 演进：remote Streamable HTTP + 产品多 server 装配（2026-09-09）

> 目的：C2 local stdio 之外补 remote 通道 + 多 server 产品装配，外部工具接入补全。用户定案：传输 = MCP streamable-http（2025-03-26，单 POST endpoint，JSON 或 SSE 响应）；OAuth 出范围。

- **transport 抽象 seam**：`McpRpcClient` 接口（open/listTools/callTool/close）——`McpStdioClient` 与新的 `McpHttpClient`（`mcp/http.ts`）各自实现。`connectMcpServer(config)` 判别（`transport:'http'` 走 http；缺省 = stdio，向后兼容 C2）。`mcpTool(client: McpRpcClient, decl, serverName?)`。
- **工具名**：`name = serverName ? 'mcp__<serverName>__<tool>' : decl.name`——**命名空间只在显式 serverName 时生效**（单 server 直连保 raw，C2 兼容）；产品多 server 装配由 env 的 name 传 serverName（决策 3 更新）。
- **McpHttpClient**：POST url；headers Content-Type: application/json + Accept: application/json, text/event-stream + cfg.headers（Bearer 等）+（有则）Mcp-Session-Id（initialize 响应头捕获回显）。响应分发按 content-type：JSON → 单响应；text/event-stream → 扫 `data:` 行按 id 匹配（[DONE]/[heartbeat]/注释忽略）。**initialize 后发 notifications/initialized（best-effort）进入正常阶段**（严格状态机 server 依赖）；**SSE 匹配到即 cancel reader**（server 可保持流开放推 server→client 消息，防每次调用挂一条连接泄漏）。非 2xx → `MCP HTTP <status>: <body前200>`；202/空 body → 清晰错不静默成功；AbortController 超时（缺省 15s，盖含 SSE 流）；fetch 注入。initialize protocolVersion '2025-03-26'，server 返回版本接受不硬拒。
- **DALUO_MCP_SERVERS**（`mcp/env.ts parseMcpServersEnv`）：JSON 数组 stdio+http 混合；item {name 必填 ^[A-Za-z0-9_-]{1,32}$, transport? 缺省 stdio, stdio→command, http→url(http(s)), headers?, timeoutMs?}。**逐条跳过坏 entry + issues，不做整段放弃**——多 server 一条坏不杀全（与 lsp/env 单需求整段放弃有意识区分）；name 在**完整校验通过后才占位**（坏项不遮蔽同名好项）；env 缺省/坏 JSON/非数组 → undefined 特性关。
- **产品装配**（cli-shared `mcpAssemblyFromEnv`）：parse → 逐 server 并发 connect（Promise.all + 各条 try/catch warn 跳过，按原序归并保确定性）→ 成功 tools 扁平合并（`mcp__<server>__<tool>`）；零成功 → undefined。某 server down → chat/tui 仍起（warn + 只缺该 server 工具）。生命周期 chat/tui 会话级、run 单发。server 包零改动（tools 注入数组，宿主自组）。
- **判据**：真 demo remote HTTP MCP server（node:http 真 spawn，JSON + SSE 双变体）全链路（握手/listTools/callTool echo/add/isError/命名空间）；fetch mock 边界（401 结构化错/超时/202/空 body）；AgentRunner mock LLM 触发 `mcp__demo__echo` → tool/result 正确；env 逐条跳过；C2 老 5 用例语义保持。

## Further Notes
- 产品装配命名 `mcp__<server>__<tool>` 已落地（serverName 缺省保 raw）；`.env` 里 DALUO_MCP_SERVERS 需单行 JSON（loadDotEnv 逐行匹配）。
- 引用：MCP spec（stdio transport / streamable-http transport / initialize / tools）。

## 演进：computer use——上游的形状与我们缺的件（2026-09-18，取源复核）

> 起因：用户问「dsh 是不是支持了 computerUse，我们也支持一下吧」。**先复核再动手**：
> 手上的 `.scratch/dsh-latest` 快照（9-10）里**没有**这个功能（`computer_use`/`computer-use` 零命中），
> `git fetch --depth 1` 拉到 **9-17 的 0.1.6-alpha.2（`ddefc45f`）** 后命中 78 个文件——
> **功能是 9-10 到 9-17 之间加的**，快照旧了。以下是逐字读上游的结论（不是推演）。

**上游的形状：不自己实现桌面控制，只做「能力接缝 + 挂一个驱动」。**

- 能力包 `packages/computer-use/computer-use`：一个 `ctx.computerUse.register(name)` ——
  **只占一个提供方位**，重复注册（哪怕是同名）直接失败；它**没有任何桌面操作方法、没有公共动作类型、
  没有模型可切的 selector**。工具与指引**全归提供方**（决策记录
  `.agents/notes/implemented/architecture/2026-09-12-computer-use-provider-registration.md`）。
- 两个提供方（都 experimental、都不缺省开）：`cua-driver-mcp`（**已安装的 `cua-driver` 可执行文件**
  经 MCP 接，工具名 `mcp__cua-driver-mcp__*`）与 `cua-driver-native`（把 npm 上的
  `@trycua/cua-driver` **原生 SDK** 装进宿主进程内跑）。
- 截图门槛写得很直白：**「截图还需要附件存储 + 一条声明支持图像输入的模型路由」**；
  给不了的时候（模型不支持图 / 音频 / 内嵌资源）**回一条清楚的诊断，而不是什么都不说**。
- 他们的系统提示词里有**一段很实的 computer-use 指引**（先发现 app/window、动作前取新快照、
  `element_token` 会被新快照作废、优先后台投递、**拒绝不许自动改前台重试**、动作后必须用新状态核验结果、
  取消不保证回滚）。**这段指引是能力的一部分**（我们的插件层目前贡献不了指引，见下）。

**我们这侧的实测（`@trycua/cua-driver@0.28.2` 装到 `/tmp` 里真跑，只做发现）**：

- npm 上**只有原生 SDK**（`CuaDriver.create()` 进程内；`listToolsJson()` 给 JSON 工具目录，
  `callTool(name, argsJson)` 是泛化调用面，`getDesktopState`/`listWindows`/`click`/`hotkey` 等 39 个方法；
  另导出 `openMcpDriverChannel`、`currentMacOsPermissionStatus`、`requestMacOsPermissions`）。
  **没有 `bin`/CLI** ⇒ 上游那条「MCP 接已安装的可执行文件」在我们这儿要用户**另外装 Rust CLI**（不在 npm 上）；
  而原生路我们只差「把 `listToolsJson()` 包成 `Tool[]`」这一层。
- 本机权限探测（只读，**没有请求**）：`currentMacOsPermissionStatus()` = `{accessibility:false, screenRecording:false}`
  ⇒ **这台机器还没给这两个系统权限**。问权限会弹系统对话框、截图/输入会碰用户桌面，
  所以**这两件我一律停下等用户明确授权**（只做了「加载 SDK + 读权限状态」，没建会话、没截图、没输入）。

**我们缺的件（带指针）**：

| 缺什么 | 现状 | 影响 |
|---|---|---|
| 图像分片进模型 | `ChatMessage.content` 只有 string（`llm/client.ts:14`）、`ContentPart` 三型无 image（`session/event/schema.ts:61`）、工具结果一律 `JSON.stringify`（`agent/to-llm.ts:55`） | **模型看不到截图** ⇒ 本片只做到「图落盘 + 说明」，看不到真正的 computer use |
| 附件存储 | 只有文本溢出目录 `.daluo/tool-results/*.txt` | 图片只能落旁边（本片做法） |
| 权限门 | MCP 工具**不受** policy 档位约束（`spec/mcp-client.md` 自己写着「有意」——理由当时是「副作用在远端」） | computer use 的副作用**就在本机**，那条旧理由不成立 ⇒ **桌面控制现在是无闸的** |
| 指引通道 | 插件无法贡献新 capability 指引（`agent/tool.ts:44` 是封闭联合，`system-prompt.ts` 查表） | 上游那段「先取快照/后台投递/拒绝不许前台重试」的指引我们没地方放 |
| 唯一提供方 | 现有 `pluginTools`/`pluginUi` 是「多重名报错」，不是「能力位唯一」 | 两个 driver 同时挂会打架（上游正是为此立的接缝） |

**决定本片先做哪一件**：只做**「非文本块不静默」**（决策 6 的改判，已落地 + 判据 + 变异）——
它不依赖上面任何未决项、是所有路线的共同前置（无论走 MCP 还是原生 SDK、无论模型看不看得到图，
**丢了不说**都是错的）。其余四件按决策顺序留给用户拍板（见 `TODO.md` 同一片）。

## 演进：per-server 副作用档 `effects`——桌面控制的那扇门（2026-09-18）

> 起因：computer use 那一轮的取源里冒出一条安全事实——**MCP 工具此前完全不受 policy 档位约束**
> （上面那条 Out of Scope 的理由是「副作用发生在远端 server」）。而 computer use 的副作用
> **就在本机**（驱动桌面、点你的窗口），那条旧理由直接不成立。用户拍板「按建议做」的顺序里这是第一件。

- **声明面**：`DALUO_MCP_SERVERS` 的每条 server 可写 `effects`：
  - `none` = 纯查询 ⇒ 工具映射成 `readOnly: true`（受限档不被打扰）；
  - `local` = 只在本机改东西 ⇒ 与内建写类工具同待遇（**不过** `external` 门）；
  - `world` = 跨出这台机器，或**驱动本机桌面** ⇒ 工具映射成 `external: true` ⇒ **复用 policy 已有的
    那条 external 门**：受限档（read-only/workspace）**ask**、plan 模式 **deny**。
- **缺省 `world`（fail-closed）**：MCP 工具是**不透明能力**（参数面与行为都归 server），
  所以唯一可信来源是装配方的声明；**没声明就按「可能动世界」处理**。
  反过来（缺省不问）会让「配了一个桌面控制 server」在受限档里**悄悄全权可用**——正是这条门要防的。
  本仓缺省档是 `danger-full`，所以缺省行为对多数用法不变；**受限档会多出一次 ask**，那是要的。
- **非法 `effects` 值按坏项处置**（进 issues、跳过该 server），不静默当缺省——同其他字段的处置。
- **不新开判定**：只在 `mcpTool` 里把声明映射成 `readOnly`/`external` 两个**既有**字段，
  门本身还是 policy 那一条（判据里用真 `createPolicy` 走一遍三档 × plan 的组合）。
- **判据**（`env.test.ts` 2 条 + `mcp.test.ts` 3 条）：三种值透传 / 缺省不带字段 / 非法值进 issues；
  映射四例（缺省=world、world、local、none）；**真过 policy**：world 在 workspace/read-only ask、
  danger-full allow、plan deny，local/none 不受该门；**变异对照**（把 `external` 抹掉 ⇒ 受限档从
  ask 变 allow，即修复前那副样子）。
- **仍未做**（②，触发条件）：MCP 工具的**可见性**档（dsh/codex 都有「某档才挂某工具」的可见性门，
  我们只有 allow/ask/deny）；以及把桌面控制接上原生 provider（见 computer use 演进节）。

## 演进：computer use 的**原生提供方**（Cua Driver SDK，2026-09-18）

> 用户口径：「接」。这是四件里的 ④（原生 vs MCP）。取源事实：上游 dsh 的能力位只做
> 「**一个能力位、一个提供方**」的注册（`ctx.computerUse.register(name)`，重复注册即失败），
> 工具与指引全归提供方；npm 上只有**原生 SDK**（`@trycua/cua-driver`，无 CLI），MCP 那条要另装
> Rust CLI——所以原生是门槛最低的一条。

**落地的形状**（`core/src/computer-use/cua-driver.ts`）：

- **懒加载 + fail loud**：`loadCuaDriver()` 动态 `import()`（**必须动态 import**：这个包是 ESM-only，
  `createRequire` 会 `ERR_PACKAGE_PATH_NOT_EXPORTED`——判据当场抓到），拿不到就 null（同 `loadPty`）。
  开关 `DALUO_COMPUTER_USE=cua-driver`（**缺省 off**，对齐上游「都不缺省开」）；开关开了但依赖不可用
  ⇒ **装配期就抛清原因**（不是默默没有工具）；非法值 fail loud。
- **目录 → 工具**：`listToolsJson()`（真目录 55 个工具）→ `cua_driver__<name>`，`parameters` 直接用
  上游 `inputSchema`，`readOnly` 取上游 `annotations.readOnlyHint`（真目录里 18 个只读），
  描述里带上人话标记（只读/会改世界/破坏性/风险档）。
- **门**：**每个工具一律 `external: true`** ⇒ policy 那条**既有**的 external 门就是它的权限档：
  受限档 ask、plan deny、危险档 allow（判据里用真 `createPolicy` 走了三档 × plan，并有变异对照）。
  这是 ②（per-server 副作用档）之后**同一条门**的第二个消费者，没有再新开判定。
- **截图**：模型这一版看不到图（图像分片未接），所以图**落盘**（`<cwd>/.daluo/tool-results/cua-images`）
  + 说明行，**复用 MCP 那套 `describeBlocks`**（同一套语义与上限，不另写一份）；
  `isError`/`errorCode`/`degraded` 一律如实带出。
- **生命周期**：`assembleTools().close()` 里 `shutdown()` + `uniffiDestroy()`（同 LSP/MCP 的收尾位置）。

**判据 8 条 + 2 变异**（假 driver 注入：目录/结果/权限都可控，不依赖原生依赖也不需要桌面权限）：
声明与 meta 接线、真过 policy 三档 × plan、坏 JSON fail loud、图片落盘（md5 + PNG 魔数）、
isError/degraded/errorCode 不吞、泛化调用面（`callTool(name, argsJson)`）、缺省 off + 非法值 fail loud、
**真依赖那一条**（真挂上：提供方名、工具数 >10、每个都带 external）。

**活体（真 `daluo run`，只做只读探测）**：模型调 `cua_driver__check_permissions{prompt:false}` 与
`cua_driver__health_report` ⇒ 原话 `❌ Accessibility: NOT granted.` / `❌ Screen Recording: NOT granted.`
/ `⚠️ cua-driver 0.28.2 on darwin — degraded`。**如实记边界**：这台机器两个 TCC 权限都没给，
所以**真正的桌面操作（截图/输入）没被验证**；`cua-driver permissions grant` 会**改变系统权限状态**，
那一步归用户，我没有执行（模型自己也没执行，并在回答里说清了）。

## 演进：工具结果的图**进请求**（图像分片接通，2026-09-20）

> 用户口径：「开工」（上一批把这条列成 ④ 的 ①）。上游实读：dsh 的 LLM 适配器有图像内容块，且对
> **载不了图的角色直接拒**（chat-completions 的 tool role 载不了图）——工具结果的图它用一行
> `Attached image(s) from tool result:` 交代归属；图本身是**持久化 attachment**（内容寻址 + EXIF 归一化 +
> 编码阶梯 + `maxPixels` 预算，依赖原生 `sharp`）。

**借到哪一步、哪一步不借**：借「分片形态 + 归属说明 + 上限」；**不借**内容寻址附件库与编码阶梯
（不引原生依赖 ⇒ 不缩图），超限一律**如实跳过**。

- **事件**：`tool/result` 加**可选** `images`（`path`/`mediaType`/`bytes`）。只记「图在哪」——字节留在
  artifact 目录，日志不搬大对象（同 `present` 那条）。**与 `output` 并列**：`output` 会过结果预算
  （超限换 stub/省略），图引用不该被预算改写。老日志没有该字段照常解析。
- **工具侧**：`describeBlocks` 现在**同时**返回落盘引用（MCP 与 computer use 共用这层，两个消费者一起接上）；
  说明行只说「图存到哪」——**不再断言模型看不看得见**（那取决于这次请求附没附图）。
- **请求侧**：`planToolImages`（`agent/tool-images.ts`）按 fold 态算出要附哪些图 → `foldToLlmMessages`
  在**整轮工具消息之后**附一条 user 消息（`text` 片=归属说明，`image_url` 片=数据 URL）。
  **不能插在 tool 消息之间**：OpenAI 要求每条 tool 结果紧跟它的 tool_calls。
- **能力门 fail-closed**：`DALUO_LLM_VISION`（同 `DALUO_LLM_CONTEXT_WINDOW_TOKENS`——由客户声明，不猜默认）。
  没声明 ⇒ **一张都不读、都不发**，只留一行说明（含怎么开），别让模型以为自己看过图。
- **上限**：一次 ≤4 张 / 单张 ≤4MB / 累计 ≤8MB；超限或文件读不到 ⇒ 如实说「几张没附上 + 为什么」。
  `chatMessageChars` 给图像片一个**标称成本**（≈1000 token）：按 base64 长度算会把压缩阈值炸掉
  （4MB 图 ≈ 540 万「字符」⇒ 每轮都触发压缩）。
- **判据 7 条 + 3 变异**（`core/test/agent/tool-images.test.ts`、
  `.scratch/tool-images/mutate-tool-images.mjs`）：能力门、附图形态与 data URL 字节、**张数上限单独生效**、
  单张体积上限、真文件默认 reader、读不到如实说、env 门缺省 false；变异=拆能力门 / 拆张数上限 / 拆附图消息，
  三条各自红在**它该红的那条**判据上。**变异②第一次没红**：原用例第一张图是先被体积上限拦下的
  （张数上限根本没被走到），补了「两张都合规的小图」那条用例才真红——记在脚本注释里。
- **仍未做（如实记）**：① `message/user` 事件仍是 `content: z.string()` ⇒ **人**在界面上传图那条路没接
  （本片只接「工具结果带图」）；② 不缩图（要缩得引原生图像库）；③ 图按**路径**引用 artifact，
  文件被清掉时那次请求退回纯文本（日志→请求不再逐字节可复现）；④ 视觉声明是 **provider 级 env**，
  没有每模型粒度。

## 落地：视觉位在**模型目录**，env 退为兜底（2026-09-20）

用户口径：「不支持识别图片的模型，agent 不应该报错，应该自动降级，删除图片吧？」→ 逐家实读后的结论与三家立场。

**三家实读**（本次逐字读过源码）：

- **codex**（`Documents/myproject/codex`）：**事前按能力位省略 + 留一句占位文本**，根本没发出去、也就没有 4xx。
  `core-rs/core/src/mcp_tool_call.rs:912` 拿 `InputModality::Image` 判断，不支持就把图换成
  `"<image content omitted because you do not support image input>"`；同一族还有
  `core-rs/core/src/image_preparation.rs:28-31`（超尺寸 / detail 不支持 / 远程 URL）各有一句自己的占位文本。
  ⇒ **省略 + 说清原因**，所有「图给不进去」的原因共用这一套。
- **Tianshu**（`Documents/myproject/Tianshu-harness`）：**不删，改道描述**——`agent.visionModel` 做 bridge，
  README 原话「configure an `agent.visionModel` bridge to describe images **before the primary model sees them**」
  （`:642`），`visionAutoBridge` 缺省 **false**（`:918`），另有 `/vision` 向导与 `ask_image` 追问。
  三家唯一**不丢信息**的，代价是多一次模型调用 + 一套路由。
- **dsh**（`.scratch/dsh-latest`）：目录带能力位，**发之前拦**；真发到不支持的模型上则硬报错
  `UNSUPPORTED_CONTENT`（`llm-pi-ai/src/adapter.ts:360` 那条 `model "X" does not support image input`）。

**决议**：走 **codex 那一支**（用户问的就是这个形状），并且把能力位放**每模型**：

1. `ProviderModelEntry`（`core/src/session/user-config.ts:24`）加 `vision`——与 `contextWindowTokens` 同一格、
   同一套「模型级优先于提供方级」的取法（现成先例：`cli/src/user-config.ts:89` 的层级）。
2. 解析优先级：**会话当前模型** > 提供方条目 > `DALUO_LLM_VISION`（env 保留为兜底，不再当主机制）。
3. 行为沿用现在的 omit：没声明视觉 ⇒ 一张都不读、都不发，只留说明行（与 codex 的占位文本同形）。
4. **不做**「4xx 后重试删图」：那是事后补救且会把「声明写错」这件配置错误藏起来——上游 dsh 宁可报错也要暴露它；
   codex 也不需要它，因为它在**事前**就决定了。
5. Tianshu 的 bridge **记档不做**：唯一不丢信息的方案，但要另一次模型调用 + 路由配置（上游自己也缺省关）；
   真要做单列一片。

**落地状态（同日）**：`ProviderModelEntry.vision` / `ProviderEntry.vision`（归一化器是**白名单**——不显式搬一次
就会静默丢掉，判据当场抓到过）→ `cli/src/user-config.ts` 的 `resolveLlmEnv` 按「模型条目 > 提供方条目 >
env/.env」解析成 `DALUO_LLM_VISION`（**与窗口那条故意相反**：窗口是 env 最强，视觉这里 env 只当兜底，
因为「哪个模型能看图」是模型自己的属性）。判据 4 条（`packages/cli/test/user-config.test.ts`）：
模型条目打勾、谁都没声明就不写键、**模型条目说不能而全局 env 说能 ⇒ 模型条目赢**、提供方级兜底。

**落地状态（同日，第二批：解析点挪进 LlmClient）**：`resolveLlmEnv` 只编两层——兜底键
（`DALUO_LLM_VISION`，提供方/env）与**每模型表**（`DALUO_LLM_VISION_MODELS`=`模型=1|0,…`，由
`models[].vision` 生成；坏条目 **fail loud**）。解析在 `LlmClient.supportsVision` **现算**：
`visionByModel[当前模型] ?? vision 兜底` ⇒ **`withModel` 换模型（成员/议事会席位/会话内切换）时能力位
自动跟着换**——上一批记的「换模型不换能力位」那条边界**关掉了**。判据翻面成更严的
（`core/test/llm/vision-model.test.ts` + cli 侧 4 条翻新）：解析序四例（**表 false + 兜底 true ⇒ 模型赢**）、
withModel 真换一次跟变 + 换回还原、坏条目抛；变异 3 条（`.scratch/vision-model/`）各自证明一条接线
（getter 忽略表 / cli 不编表 / 宽容坏条目）。

## 演进：图预算**先给最近的图**（`G1-30` 的对偶，2026-10-14 第 107 批）

上游（dsh `compaction/compaction-image-offload/src/image-offload.ts:16`）的「旧图片卸载」是把**最早的**图
从消息里卸载成占位，作为**纯 message projection** 参与 fold。本仓**没有可卸载的东西**：事件里只记图
**路径**（`tool/result.images`，字节留在 artifact 目录），会话历史不随图增长；每次请求都由 `planToolImages`
**重算**一份「这次附哪几张」，共享预算 = 一次 ≤4 张 / 单张 ≤4MB / 累计 ≤8MB。

所以本仓的对偶不是「卸载」，而是**同一个取舍的另一面：共享预算先给谁**。此前是**最旧优先**（按
`toolCalls` 插入序摊）—— 含义是「一次跨工具结果读了 5 张图时，被挤掉的是**刚读的那张**，而第一轮的旧图
倒附上了」，与上游「先卸载最早的」正好**相反**（模型最可能问的就是「我刚看的那张」）。本片改成
**最新优先**（反序摊）：最旧的先被挤掉，且照旧**如实说**「几张没附上 + 为什么」（`skippedNote`）。

**判据**：`core/test/agent/tool-images.test.ts` 加一条「5 个工具结果各带 1 张图、预算 4 张 ⇒ 被挤掉的是
**最旧**那条，且说明里点的是**张数上限**」。**变异真红**：把反序改回正序 ⇒ 该条红。

---

## 演进：MCP 子进程**不再继承完整父环境**（`G6-62`，2026-10-14 第 120 批，**真改动**）

**缺口**：stdio server 的 spawn 此前是 `{ ...process.env, ...cfg.env }` —— 把**完整父环境**
（含 `DALUO_LLM_API_KEY`、`GH_TOKEN`、`*_SECRET`…）交给**每一个 MCP server**。MCP server 是**第三方代码**，
而这与 bash/后台命令那侧的纪律**不一致**（`spec/sandbox.md` 演进「子进程环境」，S-07：子进程只拿脱敏环境）。

**落法**：复用**同一份** `scrubbedParentEnv()`（不另写一套脱敏）作为基座：
`env: { ...scrubbedParentEnv(), ...this.cfg.env }` —— 敏感变量名（`*KEY*`/`*SECRET*`/`*TOKEN*`/`*PASSWORD*`）
摘掉，**server 条目自己声明的 `cfg.env` 照旧生效**（那是用户点名给这个 server 的，且覆盖脱敏结果）。

**判据 +1**（`core/test/mcp/mcp.test.ts`，真 spawn）：demo server 把自己的 `process.env` 落盘 ⇒
断言 `DALUO_LLM_API_KEY` 与 `*_TOKEN` **不在**子进程环境里、条目声明的 `MCP_ONLY` **在**、`PATH` 等基础
变量仍在（脱敏不是清空）。**变异真红**（换回 `{ ...process.env, ...cfg.env }`）。

**未做（如实记）**：`cfg.env` 是「用户显式声明的那几个变量」，**没有**做「按需要回敏感变量」的细粒度
（bash 那侧有 `DALUO_BASH_ENV_PASSTHROUGH` + 授权源；MCP 侧要真出现「某个 server 确实需要某个敏感变量」
的实例再加，且要连「谁能批」一起定）。

---

## 演进：MCP 面五条（`G6-64`/`65`/`66`/`67`/`68`，2026-10-14 第 121 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-64` MCP capability 策略（unknown/read/write/execute/network × 档位） | **形态不同（粗一档，够用）**：本仓 MCP 工具统一标 **`external: true`**（`spec/mcp-client.md` 的工具面）⇒ 受限档（read-only/workspace）**ask**、plan 档 **deny**；没有「按 capability 分类 × 档位」的矩阵。**为什么先不做**：capability 是**服务器自报**的元数据（它说自己只读，不代表真只读）⇒ 按它分档会给用户一个**假精度**；本仓的口径是「MCP 一律 external，靠 ask/沙箱/路径门兜」。**触发条件**：真出现「同一个 server 里只读工具被反复问、很烦」的实测 ⇒ 那时按**服务器声明 + 用户确认**给只读档，而不是信自动分类 |
| `G6-65` MCP 全流程 OAuth（本地回调服务器 + 自动注入 env 与 header） | **不做**：需要真 IdP 与本地回调服务器（监听端口、存 refresh token、处理过期）；本仓今天支持**静态 headers/env**（装配面写死）。**触发条件**：真接一个**只支持 OAuth** 的远端 MCP server 的实例 ⇒ 那时先定「token 存哪（用户级设置？系统钥匙串？）、过期怎么刷新、失败怎么让用户看见」 |
| `G6-66` MCP 连接级审批门 | **形态不同**：本仓是**每次调用**过 `external` 门（受限档 ask、plan deny），**没有**「连接建立时批一次，之后整个会话都放行」这一层。**触发条件**：真出现「同一个 server 调用太频繁、每次问很烦」的实测 ⇒ 那时加**连接级**授权（并明确它的撤销入口 —— 与 `sessionGrants` 同一账本） |
| `G6-67` MCP 失败五分类（`config`/`auth`/`network`/`protocol`/`tool_error`）+ 策略前置判定 | **半在**：错误是**结构化**的（spawn 失败 / 协议错 `MCP <code>` / 超时 / 工具 `isError`）且**都带原话**回灌模型，但**没有闭集分类**（因而也没有「按分类前置策略」）。**触发条件**：真出现「同类失败要按类处置（例如 auth 失败就别重试、config 失败指路去改配置）」的实测 ⇒ 那时把现有四种错误映射进闭集，**分类只做呈现与重试策略，不改判定** |
| `G6-68` 项目信任门（未授信剥离能力、不受信项目的 `AGENTS.md` 不注入） | **半在**：**信任账本已在**（`cli/src/trust.ts`：`trustedDirs` 记用户级、含父目录继承；**非 TTY 不弹窗不挂起**、拒绝则不放行），但它管的是「**要不要在这个目录里跑**」，**不**做「未授信 ⇒ 剥离能力 / 不注入项目规范」。**触发条件**：真出现「不可信仓库自带规范/能力把 agent 带偏」的实例（`spec/system-prompt.md` 决策 6 的「信任门候选」同源）⇒ 那时把信任位接到**两处**：项目文档注入、能力装配 |


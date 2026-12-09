# MCP 客户端 v1（local stdio，roadmap C2）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio 子进程 5 用例全绿）**。引外部工具进 daluo 的主通道：MCP（Model Context Protocol）local stdio server。**演进（2026-09-09）：remote streamable-http + 产品多 server 装配已接**（见「演进」节）。
> 自研最小实现，不引重型 SDK——JSON-RPC 2.0 over stdio（newline-delimited JSON）+ 工具注册进 daluo Tool。
> 对照 compat-sirius G 面「MCP 客户端 C2」；sirius/claudecode 有完整 MCP 体系，daluo 取最小闭环：能连一个真实 stdio server 并调它的工具。

## Problem Statement

daluo 内置工具集外，需要接入外部工具（编译器/lint/db/内部服务…）。MCP 是标准通道。v1 范围 = **stdio + streamable-http + legacy SSE + WebSocket**；OAuth、SDK 留后续（触发场景再长）。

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
- tools/list 的 schema 复杂类型完整映射（array/enum/嵌套 object 超集 v1 未映射——inputSchema 子集被 parametersToZod 宽松兼容）；server→client 主动 request；notifications（无 id POST）v1 不做；旧版 HTTP+SSE 见 `spec/mcp-sse.md`（GET /sse + POST /messages）。
- daluo Tool 的 `maxResultSizeChars`：MCP 大结果走 dispatch 结果预算默认（50k）落盘 stub，无需 server 声明。
- ~~远端 MCP 工具副作用不过 OS 沙箱 **也不经权限 ask/deny gate** …后续可做 per-server 信任档。~~
  **2026-09-18 补上了那个「后续」**：per-server **副作用档** `effects: none|local|world`（见演进节）。
  留着的边界：仍**不过 OS 沙箱**（MCP 的副作用发生在我们管不到的进程里，沙箱是 spawn 面的东西）。

## 演进：remote Streamable HTTP + 产品多 server 装配（2026-09-09）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## Further Notes
- 产品装配命名 `mcp__<server>__<tool>` 已落地（serverName 缺省保 raw）；`.env` 里 DALUO_MCP_SERVERS 需单行 JSON（loadDotEnv 逐行匹配）。
- 引用：MCP spec（stdio transport / streamable-http transport / initialize / tools）。

## 演进：computer use——上游的形状与我们缺的件（2026-09-18，取源复核）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：computer use 的行为指引接通（2026-10-19）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：应用级同意（2026-10-19）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：per-server 副作用档 `effects`——桌面控制的那扇门（2026-09-18）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：computer use 的**原生提供方**（Cua Driver SDK，2026-09-18）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：工具结果的图**进请求**（图像分片接通，2026-09-20）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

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

**后补（2026-12-06，决策 92）：模型条目的输入声明有了第二位写法。** 面板的「输入类型 ☑文本 ☑图片」
写的是 `models[].inputTypes: ('text'|'image')[]`（新位，规范序、至少一项），**`vision` 降为只读的旧位别名**
（老配置照读、页面只写新位）。查找序统一收在 `core/src/session/user-config.ts` 的
`inputTypesForModel`：**模型级 `inputTypes` > 模型级 `vision` > 提供方级 `vision` > undefined**，
`visionForModel` 只是它的 `image` 那一位；CLI 侧 `resolveLlmEnv` 两种写法都编进
`DALUO_LLM_VISION_MODELS`（`模型=1|0,…`），解析点仍是 `LlmClient.supportsVision` 现算——本节的
「事前拦 + omit」口径与上面 4 条落地状态全部不变，**换的只是那个位叫什么、在哪里写**。
`text` 单项是**如实声明**（大罗始终发文本），不构成发送闸；真正拦图的是 `image` 在不在。
详见 `spec/web-ui.md` 决策 92 与 `web-ui-history.md` 同名小节。

## 演进：图预算**先给最近的图**（`G1-30` 的对偶，2026-10-14 第 107 批）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：MCP 子进程**不再继承完整父环境**（`G6-62`，2026-10-14 第 120 批，**真改动**）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：MCP 面五条（`G6-64`/`65`/`66`/`67`/`68`，2026-10-14 第 121 批）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。


## 演进：等待自报走 `structuredContent`（2026-10-22，GitHub issue #1 的 MCP 半边）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：computer use 拆成能力包（2026-11-05，内核边界收敛第 2 刀）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：服务端吐合法 JSON 标量行不再崩命令（2026-11-16，issue #36）

> 这一节已迁出（2026-11）：正文见 `mcp-client-history.md`（同名小节）。

## 演进：MCP 客户端补三项——无状态 HTTP / runtime headers / per-tool annotations（`V-04`，2026-11-29）

**问题**：MCP 客户端此前只有「一条长连会话 + 静态 headers + 装配方 effects 档」这一种形态。
三类真实需求落不进来：① endpoint 不支持会话复用 / 多进程共享一个 endpoint 时要**无状态调用**；
② Bearer token 之类会过期、要轮换，只能在**后续请求**换 header（不能重连整条会话）；
③ server 在 `tools/list` 里自报 `annotations.readOnlyHint`，装配方想「我们自己的 server 可以采信」，
但缺省直接采信等于让第三方自报给自己放宽权限。

**做法**：

1. **无状态 HTTP**（`McpHttpConfig.stateless`，缺省 `false` = 现有长连路径，行为不变）：
   - `listTools` / `callTool` **每次调用各自新建一次会话**：`initialize` → `notifications/initialized` → 该请求。
   - 会话 id 只在本次调用内传播（显式参数传给 `exchange`/`notifyVoid`），**不写回实例**
     ——「不跨调用复用」是结构性的，不靠调用方自觉。`initialize` 也**不带**上一次的 `Mcp-Session-Id`。
   - `open()` 无状态 = no-op；`close()` 置 `closed` + abort 在途请求/通知。
   - **不发 DELETE 终止会话**：无状态语义下 server 通常会话为零或自有过期；本仓不为它多造一条协议面。
     会话清理是 server 侧职责（边界如实记）。
   - 判据（`packages/core/test/mcp/http.test.ts`）：两次 `callTool` ⇒ 2 次 `initialize`、两次 `tools/call`
     各用自己那次的 `Mcp-Session-Id`；`initialize` 不带上一会话 id；stateful 对照只 `initialize` 一次。

2. **runtime headers**（`McpRpcClient.setRuntimeHeaders?`，可选方法）：
   - `McpHttpClient` 实现：**整体替换**后续请求的运行时 header（`undefined`/空 = 回到静态 `cfg.headers`），
     叠加顺序 = 内置 `Content-Type`/`Accept` → `cfg.headers` → 运行时值 → `Mcp-Session-Id`
     （协议头最后，运行时值不能顶掉会话标识）。
   - **在途请求用发起时的快照**：`setRuntimeHeaders` 赋的是**新对象**，每次请求在发 fetch 前把当前引用
     展开进 headers ⇒ 在飞请求不受后续 set 影响。
   - **stdio 不实现**（`setRuntimeHeaders` 是接口上的可选方法）：stdio 没有 header 面，不为它造空方法。

3. **per-tool annotations（可选采信）**：
   - `McpToolDecl` 增 `annotations?: { readOnlyHint?: boolean } & Record<string, unknown>`（协议原样保留）。
   - `connectMcpServer(config, { trustAnnotations })`，**缺省 `false`**：不采信 server 自报。
   - `trustAnnotations === true` 且 `annotations.readOnlyHint === true`（**严格 true**）⇒ 该工具 `readOnly: true`。
     **只放宽到只读，不改 `external`**：`effects` 仍决定 external，两者并存时 policy 的 external 门更严
     （受限档照旧 ask、plan deny）——「更严的一方生效」。
   - 为什么缺省不信任：annotations 是**第三方 server 的自报**，而 `readOnly: true` 会让受限档不再 ask。
     信任边界必须由**装配方**声明（`effects` 已经是这个形状），不能由被信任方自己开。

**判据**（`packages/core/test/mcp/`）：
- [AC-1] stateless：两次 `callTool` ⇒ 2 次 `initialize`；stateful ⇒ 1 次；每次调用用自己的会话 id，不串。
- [AC-2] runtime headers：set 后下一次请求带新值（覆盖同名静态）；set(undefined) 回静态；
  在途请求用发起时快照（后续 set 不影响它）。
- [AC-3] annotations：trust=false ⇒ 声明 `readOnlyHint` 的工具仍不是 readOnly（readOnly/external 由 effects 定）；
  trust=true ⇒ readOnly；`external` 仍由 effects 决定；`"true"`/`false`/缺失一律不采信。
- [AC-4] 默认路径零回归：不设 `stateless`/`trustAnnotations` 时，现有 `http.test.ts` / `mcp.test.ts` 全绿。

**对抗审查修复（2026-11-29，V-04 二审）**：
- **`notifications/initialized` 也要有超时**（P1）：无状态路径会 `await` 这条通知；server 收下却不回
  （反代不 flush / 挂住）时，没有 AbortController 会把整次 `callTool` 挂死。现在通知复用请求的
  `timeoutMs` + AbortController，**超时/失败只记日志、继续**——通知是 best-effort，不因它杀掉业务调用
  （stateful 那条本来就是 `void` 发后不管，同一语义）。
- **全局信任开关 `DALUO_MCP_TRUST_ANNOTATIONS`**（P2）：annotations 采信此前只有 `connectMcpServer`
  的编程选项，产品入口不可达。现在由 `agent/assembly.ts` 读该 env 算出 `trustAnnotations` 并透传：
  **缺省关**（不采信）、写 `1` 开、坏值 fail loud。开它 = **显式选择信任所有配进来的 MCP server 的自报**
  ——这是装配方的信任决定，风险是「第三方自报只读 ⇒ 受限档不再 ask」（`external` 门仍更严，照旧生效）。
- **runtime headers 从装配面可达**（P2）：`McpServerHandle.setRuntimeHeaders?`（stdio 不实现）与
  `McpAssemblyHandle.setRuntimeHeaders(serverName, headers?)`——按 server 名路由；**未知 server 明确报错**
  （拼错名字不该静默 no-op），stdio 无 header 面 ⇒ no-op 不炸。

**边界（如实记）**：
- **无状态模式不发 DELETE 终止会话**：server 侧会话（若存在）由 server 的过期策略清理，清理归 server；
  本仓只为「不跨调用复用」负责，不为它多造一条协议面（与 TODO 的「调用完关闭」按此口径对齐）。
- `list_changed` **不做**：与「工具面会话初冻结」（`G1-01` 缓存四约束）方向相反——会话中换工具面会让
  请求前缀从工具定义处失效。触发条件 = 真出现「会话内必须接入新 MCP server」的现场，且要先解缓存四约束。
- `progress` **不做**：本仓 `Tool` 契约没有进度通道，要做需同时扩 Tool 运行选项 + 事件 + TUI/Web 三处，
  单独立项排在 V 批之后。触发条件 = TUI/Web 真需要长调用进度条。
- `stateless` 目前只落在 `McpHttpConfig`（编程装配面）；`DALUO_MCP_SERVERS` 的 JSON 解析**暂不透传**它，
  等产品入口真要用再加字段（env 解析加字段要同步 `env.test.ts` 的 schema 判据）。
- annotations 只采信 `readOnlyHint`；其它 hint（`destructiveHint`/`idempotentHint`/`title` 等）**不参与**
  policy 判定（没有对应的门；只保留字段供调用方读）。

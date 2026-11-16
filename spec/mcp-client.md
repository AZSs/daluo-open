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

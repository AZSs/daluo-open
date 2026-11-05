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
| 指引通道 | ~~插件无法贡献新 capability 指引（`agent/tool.ts:44` 是封闭联合，`system-prompt.ts` 查表）~~ **已补（2026-10-19，见下方演进节）** | 已能注入；上游那段「先取快照/后台投递/拒绝不许前台重试」的纪律已进 `COMPUTER_USE_PROMPT` |
| 唯一提供方 | 现有 `pluginTools`/`pluginUi` 是「多重名报错」，不是「能力位唯一」 | 两个 driver 同时挂会打架（上游正是为此立的接缝） |

**决定本片先做哪一件**：只做**「非文本块不静默」**（决策 6 的改判，已落地 + 判据 + 变异）——
它不依赖上面任何未决项、是所有路线的共同前置（无论走 MCP 还是原生 SDK、无论模型看不看得到图，
**丢了不说**都是错的）。其余四件按决策顺序留给用户拍板（见 `TODO.md` 同一片）。

## 演进：computer use 的行为指引接通（2026-10-19）

- `Tool.capability` 联合加 `'computer-use'`（`agent/tool.ts`）；`cuaTools` 产出的每个工具都带它
  （工具名常量同时收口到 `agent/tools/names.ts` 的 `CUA_TOOL_PREFIX`，不在两处硬编码）。
- `system-prompt.ts` 新增 `COMPUTER_USE_PROMPT`：**正文逐字照抄**上游
  `packages/experimental/cua-macos/src/guidance.ts` 的 `GUIDANCE`（0.2.1-rc.2；2026-10-19 用户裁定
  「提示词可以照抄，代码按本仓结构重写」）。只在开头加一行映射说明：本仓把驱动操作暴露成
  `cua_driver__<method>`，不是上游 PTC 的 object API；文中 `cua.getState` / `app.getScreenshot` /
  `run_code` 等写法描述上游呈现方式，以工具目录里的实际名字为准。
- **映射限制（2026-10-19）**：raw 工具没有 `relative:true` / `hover` / `app.*` 对象 API；
  坐标用 `get_window_state` 的截图像素（或 `from_zoom`），窗口用 `pid` / `window_id`。
  指引正文保留上游原文，但映射头明确这些写法**不可直接照用**（`click` 的 schema 会拒绝未知参数）。
- `request-step.ts` 按 `capability === 'computer-use'` 注入（与 memory/subagent/workflow 同一条判别路径）。
- **`structuredJson` / `action` / `verification` 不再丢**（`outcomeOfResult`）：raw getState 的
  `snapshotId`、窗口操作的 `windowId`、动作的 `effect/route/delivery/evidence`、验证状态都带回结果文本
  （超限交给统一结果预算）。**上游类型里 `structuredJson` 是已序列化的字符串**——字符串原样透传，
  只有对象形态才序列化（否则二次编码，模型看到的是转义过的 JSON）。**`action` / `verification`
  含 `bigint`**（`VerifyStateOutput.elapsedMs` / `samples`、`PredicateOutcome.index`）——
  裸 `JSON.stringify` 会抛 `TypeError: Do not know how to serialize a BigInt`，把整次工具调用
  变成 error；统一走 `jsonSafe`（bigint → 十进制字符串，不丢精度）。此前整块丢弃，
  模型拿不到后续动作要用的寻址依据，也分不清「已派发」与「已验证完成」。
- 工具描述同步当前图像管道：截图落盘 + 交出引用；**声明了视觉的模型会看到图**，
  不再写「本版本不给模型看」那种会过期的断言。
- 判据：`packages/computer-use/test/computer-use-guidance.test.ts`——工具带 capability；
  真请求的 system 含指引（含上游的 `STALE_SNAPSHOT` / `SCREENSHOT_REQUIRED` 等标记）；
  工具面不含时不出现（正反两向）。`cua-driver.test.ts` 另钉 `structuredJson` 字符串/对象两形态、
  `action`/`verification` 透传，以及**含 bigint 的真实 `VerifyStateOutput` 不炸**（整次 `run()` 仍 success）。
- 边界：指引正文照抄上游，但**执行面仍是 raw driver 工具**；上游 0.2.1 的共享 CUA 执行层
  （对象 API / 坐标映射 / 应用同意 / 图片 admission）仍未移植。

## 演进：应用级同意（2026-10-19）

**背景**：上游 0.2.1 用 `ApplicationAccess` + `getApp` 做「原生观测/输入前先获得应用同意」。
daluo 的工具面是 raw `cua_driver__*`（没有 appHandle 对象），所以用等价的最小接缝：

- 新工具 `cua_get_app`（`packages/computer-use/src/cua-driver.ts`）：`{selector, launch?}` 解析
  `list_apps` 的**正在运行**应用（名称 / bundle id / 绝对路径 / pid，必须唯一），检查允许列表后
  把它记进本次装配的已授权集合。**真实驱动的 `list_apps` 是 snake_case（`bundle_id` / `launch_path`）
  且会带 `running:false / pid:0` 的未运行项**——解析时两种拼写都兼容，且只收 `running:true && pid>0`；
  否则会把「未运行」授权成 pid 0（验证者用真实驱动抓到的反例）。
  找不到正在运行的应用时，`launch:true` 会先按名称 / bundle id 对允许列表 gate，再调 `launch_app`，
  然后**有界轮询**（10 次，约 2s）等它出现在 `list_apps` 里；路径与 pid 不能用于启动。
- 允许列表：`DALUO_COMPUTER_USE_ALLOWED_APPS`（逗号分隔；**缺省空 ⇒ 不授权任何应用**，fail-closed）。
- pid 门：`get_window_state` / `click` / `type_text` / `press_key` / `set_value` / `drag` / `scroll` /
  `verify_state` / `kill_app` / `bring_to_front` / `set_window_frame` / `invoke_menu` 等未授权 pid 一律拒；
  **没有 pid 的 app 操作也拒**（桌面级操作暂不支持）。
- `launch_app` 按 `bundle_id` / `name` 对允许列表 gate；启动后仍需 `cua_get_app` 选新 pid。
- 发现类工具（`list_apps` / `list_windows` / `check_permissions` / `health_report` / `get_config` /
  `get_screen_size` / `get_cursor_position` / `get_desktop_state` / `get_accessibility_tree`）不在此门内
  （它们不针对单个应用；仍受 policy 的 external 档位约束）。
- **交互式首次同意（2026-10-19）**：有问答通道的入口（CLI chat、TUI 面板）把通道接给
  `CuaConsent.setAsk`（`setupSession` 的 `cuaAsk` / TUI 的 `s.assembly.cuaConsent.setAsk(提问.ask)`）；
  `cua_get_app` 在允许列表外时问「本次任务允许 / 拒绝」。允许 ⇒ 本次装配授权；拒绝 ⇒ 按
  bundle id / 路径 / 名称记入 denied，同一应用不再追问；通道抛错 ⇒ 如实报不可用（不静默授权）。
  **默认焦点是产品决策（2026-10-19）**：首次同意走 `question` 语义，默认第 1 项「本次任务允许」
  （Enter），拒绝 `Esc`。它与 permission 的默认拒绝**不同，是有意的**：这是任务级、可撤销、
  应用名明确的授权，不是一次不可逆的执行；问题文案写明「本次任务中观察、截图并输入」。
- **持久化授权账本（2026-10-19）**：`<cwd>/.daluo/cua-apps.json`，
  `{ apps: [{ name, bundleId?, launchPath?, signature? }] }`。`createComputerUseAssembly` 读它
  （缺失 ⇒ 空；坏 JSON / **任一条目形状不对** ⇒ **fail loud**）；问答里的「总是允许（写入项目配置）」会经
  **进程内串行 + 原子写**追加/更新（同 name / bundle id / 路径不重复）。持久化条目的匹配规则：
  **保存时记录了的字段必须一致**，没记录的不要求（跨重启时 `list_apps` 可能少给 `launchPath`）；
  写入失败 ⇒ 不授权（fail-closed）。**跨进程并发写不保证**：后写可能覆盖先写（项目配置是显式用户动作，
  概率低；共享 file-lock 在无法读进程信息的环境会把活锁误判为陈旧，故不采用）。
- **签名身份 digest（2026-10-19）**：macOS 用只读探针 `codesign -dv --verbose=4 <launchPath>`，
  取 `Identifier` / `TeamIdentifier` / `CDHash` 做 sha256（`parseCodesignOutput`，5s 超时，不缓存）。
  **只有拿到非空 digest 的应用才提供「总是允许」**；未签名 / 非 macOS / 探针失败 ⇒ 只允许本次任务。
  已保存条目带 `signature` 时必须一致——签名变了（二进制被换）会重新询问；同一装配内保存新签名会
  **替换同身份旧条目**（不留旧签名），会话内已授权的 pid 短路也把签名纳入 `sameApp` 比较。
  仍**没有**上游那种「可执行文件 + 签名要求」的原生身份，本仓 digest 是 `codesign` 三字段的派生值。
- 边界：交互式同意只在有通道的入口有（server / run / headless 仍只认允许列表，fail-closed）；
  持久化是**项目级文件**（`.daluo/cua-apps.json`），不是用户级全局账本；签名身份是 macOS `codesign`
  三字段的 sha256（非 macOS / 未签名 ⇒ 无 digest，只能本次任务）；
  未运行的应用只能靠 `launch:true`（名称 / bundle id；路径 / pid 不行）；桌面级/无 pid 操作暂不支持。**pid 复用是已知边界**：`cua_get_app` 的短路按
  pid + app identity 双校验（身份**逐字段**比较 bundle id / 路径 / 名称，存在性与值都一致；同 bundle id
  但路径/名称不同也会重新询问），但已经授权的 pid 门本身仍按 pid 键控——原应用退出、pid 被另一应用复用时，
  在该窗口内其他工具的门可能放行（驱动没有 appHandle；重新 `cua_get_app` 会重新询问）。
- 判据：`packages/computer-use/test/cua-driver.test.ts` 的「应用级同意」组——允许列表内授权后可执行、
  未先 `get_app` 被拒、列表外拒且不产生授权、无 pid 拒、`launch_app` 按 selector gate、
  `launch:true` 启动未运行应用并在轮询命中后授权、启动被拒时不调 `launch_app`、允许列表解析、
  通道允许 ⇒ 本次任务授权、通道拒绝 ⇒ 同应用不再追问、通道抛错 ⇒ 不可用、
  已授权应用再次 `get_app` 不追问、pid 被另一应用复用 ⇒ 必须重新授权、
  同 pid / 同 bundle id 但 name/path 不同 ⇒ 仍重新授权（隔离用例，防单键优先级回退）、
  账本读取（缺失/合法/坏 JSON fail loud/无效条目 fail loud）、账本写入（追加/更新去重、保留其它条目）、
  进程内 12 并发写入不丢条目、codesign 输出解析（含 TeamIdentifier=not set / 缺 CDHash）、
  未签名应用不提供「总是允许」、签名变化 ⇒ 已保存条目重新询问、
  同一装配内保存新签名替换旧条目（旧签名不再被内存放行）、
  持久化条目直接放行、「总是允许」写入后同一装配不再问、写入失败不授权。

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

**落地的形状**（`packages/computer-use/src/cua-driver.ts`）：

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

**真机 smoke（2026-10-19，只读）**：`check_permissions` 仍为 Accessibility / Screen Recording 均未授予；
`health_report` 自报 degraded，且 **`bundle_identity` 失败**（plain Node 无 `CFBundleIdentifier`），
驱动原话建议「Run the binary inside CuaDriver.app so TCC grants attribute correctly」。结论：
- 未授予时 `get_window_state` / 截图 / 输入不可用；
- 即使授予，TCC 归属也要求**宿主 app**（终端 / daluo 壳 / CuaDriver.app）申请，plain Node 自身拿不到 bundle 身份；
- 本轮**没有请求权限、没有读 AX、没有截图、没有输入**，只跑了 `check_permissions` / `health_report`。
- **当前会话还在 seatbelt 沙箱里**（`/bin/ps: Operation not permitted`）：即使宿主 app 授权，
  AX / 截图也可能被沙箱挡；真机 smoke 必须在**非沙箱宿主**里跑（或把 daluo 放进带 `CFBundleIdentifier` 的 app 内）。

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


## 演进：等待自报走 `structuredContent`（2026-10-22，GitHub issue #1 的 MCP 半边）

**Problem**：`spec/repeat-reminder.md` 决策 10 让工具用 `unchanged` 自报「世界没变，我在等」，
好让重复门豁免合法的轮询。但 MCP server 的正文是**它自己写的散文**——宿主若靠「文本里有某个词」
去判，等于让 server 的措辞决定宿主行为（换个说法就静默失效），与本仓「别猜文案」是同一类错误。

**Decision**：认 MCP 协议的结构化结果 **`structuredContent.unchanged === true`**。

| 项 | 口径 | 理由 |
|---|---|---|
| 载体 | `structuredContent`（不是正文） | 协议自带的机检位；正文是给人/模型读的散文 |
| 严格性 | **严格等于 `true`**（`"true"` / `1` / `{}` 一律不算） | server 的 schema 写错时，宁可不豁免（退回普通重复判定），也不能因一次宽松比较放走真实打转 |
| 错误结果 | `isError: true` 时**不认** | 失败不可能「世界没变」；认了会让下一个同参调用被错误豁免（把真实失败当等待） |
| 失败模式 | 没 `structuredContent` / 形状不对 → **静默当没自报** | 不豁免是安全侧；为此报错会惩罚还没升级的 server |
| 透传路径 | `mcpTextOfResult`（stdio 与 http **共用同一个纯函数**）→ `McpToolText.unchanged` → `mcpTool().run` 的 `ToolOutcome.success.unchanged` | 一处实现，两条传输不可能漂 |

**契约影响**：`McpToolText` 多个可选字段；`ToolOutcome` 的 `unchanged` 与 `spec/repeat-reminder.md` 决策 10 同一字段。
可选 ⇒ 未升级的 server 零影响。

**Testing 判据**（`test/mcp/mcp.test.ts`，真子进程 server）：
`structuredContent: { unchanged: true }` ⇒ outcome 带 `unchanged: true` 且正文照旧；
`{ unchanged: 'true' }` ⇒ **不**带（严格性）；`isError: true` + `unchanged: true` ⇒ 结果仍是 error、**不**带。

## 演进：computer use 拆成能力包（2026-11-05，内核边界收敛第 2 刀）

CUA 适配器从 `packages/core/src/computer-use/` 拆出为独立能力包 `@daluo/computer-use`
（层序 `core < computer-use < server < cli`，见 `scripts/architecture-policy.json`）。

- **判据**：「删掉它，agent 还能不能跑完一轮」——CUA 删了照跑（缺省 off 的可选能力，
  外部原生 SDK 的适配器），不该长在 core 的依赖面里。
- **行为不变**：env 门（`DALUO_COMPUTER_USE=cua-driver`）、目录约定（截图
  `<cwd>/.daluo/tool-results/cua-images`、授权账本 `<cwd>/.daluo/cua-apps.json`）、
  `@trycua/cua-driver` 的 optionalDependencies 瘦安装语义，全部随包迁移逐字保留。
- **接线从一处变三处**（这是有意的代价）：core 的 `assembleTools` 不再装配 CUA——
  CLI（`cli-shared.ts` 的 `setupSession`，TUI 的 `cuaConsent.setAsk` 消费不变）、
  server（`server.ts` 的 `buildTools`，promise 缓存 + 按根失效 + 服务关闭三处同款）、
  MCP（`cli/src/mcp.ts`，**暴露面同源**不变式要求它跟上）各自装配。
  路径约定收口在能力包的 `createComputerUseForWorkspace`，防三处各算一份漂移。
- core 的 `internal.ts` 显具名补两个运行时件（`原子写文件`/`串行写`、`describeBlocks`/
  `McpContentBlock`）——能力包经 `@daluo/core/internal` 引用；`McpContentBlock` 用显名
  遮蔽 `mcp/client.ts` 的星号再导出，避免二义名。

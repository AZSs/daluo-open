# 插件包内 agents 与 MCP（声明式组件）

> 状态：**本轮新增**。范围：把插件包里的 `agents/**/*.md` 接进大罗 agent 档，把 `.mcp.json` /
> manifest `mcpServers` 接进现有 MCP 装配。**不执行插件代码**：agents 是 Markdown 数据，MCP 是
> server 配置；加载期只读 JSON/文件，连接发生在会话装配时。

## 用户故事

- 作为**写 Wave/CC 插件的作者**，我要把 `agents/` 与 `.mcp.json` 随插件分发，以便安装插件的人不用手工
  复制 agent 文件或把 MCP 配置抄进 `DALUO_MCP_SERVERS`。
- 作为**大罗维护者**，我要插件组件与项目/用户级组件有确定的优先级与安全门，以便「装插件」不会静默顶掉
  我写的 agent、也不会让插件里的单个坏 server 拖垮整个插件。

## 来源与优先级

| 面 | 来源 | 优先级 |
|---|---|---|
| agents | `<pkg>/agents/**/*.md`（递归，深度 ≤8，最多 200 个；plugins/ 最多 100 包） | user/project 用 plain 名；插件 agent 用 `<plugin>:<path>` 命名空间，**不与前者撞名**；插件之间按 manifest.name 码点序；重复 manifest.name **跳过后者并告警** |
| MCP | 插件根 `.mcp.json`（包裹/扁平）+ manifest `mcpServers`（对象） | 显式 `DALUO_MCP_SERVERS` **永远最高**；插件之间按 manifest.name 码点序；同名先者胜并点名；plugins/ 最多 100 包 |
| MCP（同一插件内） | 见下表 | 按 manifest 形状分流，**不猜** |

### MCP 同名优先级（按 manifest 形状）

| manifest | 同插件内同名 |
|---|---|
| `.claude-plugin/plugin.json`（CC） | manifest `mcpServers` > `.mcp.json`（CC 行为） |
| `.wave-plugin/plugin.json`（Wave） | `.mcp.json` > manifest `mcpServers`（Wave A-023） |
| 根 `plugin.json`（大罗） | manifest `mcpServers` > `.mcp.json`（与 CC 一致） |

## agents：映射与安全子集

- 文件命名：`<manifest.name>:<相对 agents 的路径去 .md，冒号连接>`。例：`p/review/bug.md` → `p:review:bug`；
  扁平 `p/helper.md` → `p:helper`。这样 CC 的递归命名与 Wave 的扁平命名都覆盖。
- 支持的 frontmatter：`description`、`model`、`tools`、`skills`、`subagents`、`disallowedTools`（减法）、`mcp`（选择）；正文进 prompt。
  `model: inherit` → 跟随会话（undefined）；`tools: "*"` → 不收窄；CC 工具名（Read/Grep/Bash/...）映射为大罗名。
  `subagents` 只允许同插件 `<plugin>:...`；跨 scope 在 `/chat` 选中时 400、零 LLM。`skills` 保持跨 scope（CC 同款）。
- **忽略并 warn**（大罗无对应能力，或按 CC 安全口径故意不解析）：`permissionMode`、`hooks`、`mcpServers`、
  `color`、`background`、`memory`、`isolation`、`effort`、`maxTurns`、`name` 以及未知键。
  忽略不让整个 agent 失败。
- `${CLAUDE_PLUGIN_ROOT}` / `${WAVE_PLUGIN_ROOT}` 在 prompt 中替换为插件包根 realpath。
- 安全：包内 realpath、普通文件、≤64KB、`nlink=1`、不跟随目录软链；越界/坏文件点名跳过，不拖垮其它 agent。
- 入口：**server `/chat` 的 `agentProfile`** 可按命名空间名选中；CLI/run/tui 的 `--agent` 已接（`spec/cli-agent.md`），
  两入口共用同一套档解析/收窄。

## MCP：映射与安全

- 支持 stdio：`command`、`args`、`env`、`cwd`、`timeoutMs`、`effects`；http：`url`、`headers`、
  `timeoutMs`、`effects`（`type`/`transport` 为 `http`，或给了 `url`）。
- `effects` 缺省 `world`（fail-closed）；**插件来源不采信第三方自报的 `effects`**，合法值也强制 world（受限档仍 ask），非法值逐条 issue。
  连接在 MCP 装配时发生，加载期不 spawn。
- manifest `mcpServers` 只收 **对象**；string/array/MCPB 明确报不支持（Wave 同口径）。
- `sse`/`sse-ide` 支持（映射为 legacy HTTP+SSE，见 `spec/mcp-sse.md`）；`ws` 支持（见 `spec/mcp-ws.md`）；`sdk` 不支持：单条 issue + 跳过，不猜成 http。
- http/sse 的 `headers` 在解析期校验（key 须 token、value 拒 CR/LF/控制字符）；不合法该 server 进 issue。
- 单个 server 坏（缺 command/url、非法 name、连接失败）只影响该 server；插件其余组件照常。
- 开关：`DALUO_PLUGIN_MCP` 缺省开；`0/false/off/no` 关；坏值 fail loud。关闭时不读插件 MCP 声明。
- 显式 `DALUO_MCP_SERVERS` 与插件同名 ⇒ 显式胜出并 warn；插件同名之间先者胜并 warn。

## 明确不做（差异表）

| 面 | Claude Code | Wave | DSH | 大罗本轮 |
|---|---|---|---|---|
| 插件 agents | `agents/**/*.md` 递归，`plugin:subdir:name` | `agents/*.md` 扁平，`plugin:name` | Cordis agent preset，非文件目录 | 递归 + 命名空间（CC 超集，覆盖 Wave 扁平） |
| agent 危险声明 | `permissionMode/hooks/mcpServers` 故意忽略 | 解析 agent 文件，插件 agent 只读 | 由 composition 决定 | 同样忽略并 warn（安全口径） |
| MCP 来源 | `.mcp.json` + manifest；manifest 优先 | `.mcp.json` + manifest；`.mcp.json` 优先 | config-only bundle + Cordis patch | 两者都认，按 manifest 形状分流 |
| MCP 形态 | string/array/object/MCPB | 仅 object（manifest） | Cordis patch | 仅 object；string/array/MCPB 不支持 |
| transport | stdio/sse/http/ws/sdk | stdio/sse/http | stdio/sse/http | stdio/sse/http/ws；sdk 不支持 |
| 入口 | 有 plugin agent | 有 plugin agent | composition | agents 仅 server `/chat`；MCP 全入口 |

## 验收场景

- AC-1：假设插件包有 `agents/helper.md` 与 `agents/review/bug.md`，frontmatter 含 `description/model/tools/skills` 及 CC 的 `color/disallowedTools`，当加载 agent 档，则名字分别为 `<pkg>:helper` / `<pkg>:review:bug`，支持的字段映射正确，忽略键进 warnings 且不让档失败。
- AC-2：假设 user/project 各有一个 plain 名 agent，插件包也有一个同名 agent，当 `agentProfileRoots` 加载，则 plain 名仍取 user/project 的档，插件档以 `<plugin>:<name>` 命名空间并存；插件之间按 manifest.name 码点序；`listAgentProfileNames` 能看到命名空间名。
- AC-3：假设插件 agent 是越界软链/硬链、超过 64KB、或 agents 目录是软链，当加载，则跳过并点名，其它 agent 与插件不受影响；加载期不执行插件代码。
- AC-4：假设插件根 `.mcp.json` 是包裹或扁平形态、manifest 有内联 `mcpServers`，当读取，则 stdio 的 `command/args/env/cwd` 与 http 的 `url/headers` 被映射成 `McpEnvServer`；`effects` 缺省 world。
- AC-5：假设同一插件同时声明 `.mcp.json` 与 manifest `mcpServers` 的同名 server，则 CC manifest 包的 manifest 胜、Wave 包的 `.mcp.json` 胜、大罗根 manifest 的 manifest 胜；显式 `DALUO_MCP_SERVERS` 高于所有插件。
- AC-6：假设 manifest `mcpServers` 是 string/array、server 用 sdk、或某个 server 缺 command/url，当读取，则逐条 issue 并只跳过该 server；sse/sse-ide/ws 正常映射；其它 server 与插件其它能力照常。
- AC-7：假设 `DALUO_PLUGIN_MCP` 未设/`0`/`off`/`1`/`abc`，当装配，则分别默认开/关/关/开/装配期抛；关闭时不读插件 MCP 声明；加载期不 spawn server。
- AC-8：假设 CLI 用 `assembleProductTools({ configHome })`、server 用 `buildTools()`，当插件声明 MCP，则工具面出现 `mcp__<server>__<tool>`；server `/chat` 的 `agentProfile` 能选中插件 agent，且 `mcp: []` 会把插件 MCP 工具一起收掉、`mcp:[插件server]` 不 400；CLI 的 `--agent` 已接（见 `spec/cli-agent.md`）。
- AC-9：假设临时 XDG 装一个同时带插件 agent 与 stdio MCP echo 的插件，当 server `/chat` 选中该 agent、CLI 会话调用 echo，则 agent 的 scope=plugin、echo 回执来自插件 MCP；显式 env 同名 server 覆盖插件版本。CLI 的 `--agent` 已接（见 `spec/cli-agent.md`）。
- AC-10：假设没有插件 agents/MCP 声明，当装配，则 agent 列表与 MCP 配置与大改前逐字一致（不扫描、不新增工具）。
- AC-11：假设插件目录名、agent 文件名、MCP server 名或 `.mcp.json` 错误文本含 ESC/换行等控制字符，当产生 loader 日志、skill/MCP warning、插件 agent warnings 或 `/chat` 400，则输出经 `诊断单行` 净化（C0/C1/DEL、折叠、截断、不切代理对），正常文案逐字不变。
- AC-12：假设插件 agent 的 `subagents` 引用了 user/project 档（非 `<plugin>:...`），当 server `/chat` 选中该 agent，则 400、零 LLM 调用并点名；引用同插件 `<plugin>:<name>` 则正常加载。

## 插件 MCP 生命周期：不做热重载（决策，2026-12-03）

**决策：插件 MCP 声明只在进程内装配一次；增删改 `.mcp.json` / manifest `mcpServers` 后，同一进程的工具面不变，**只有重启进程**才生效。切根（`invalidate`）也不重建插件 MCP（`configDir` 不随 activeRoot 变，且 `插件McpCache` 不在 invalidate 的清理范围）。本轮不做文件监听/热重载。**

- 代码事实：`createToolAssembly` 里 `toolsAssembly` 按根缓存；`pluginMcpServers` 结果另有一份 `插件McpCache`（`packages/server/src/tool-assembly.ts`），**`invalidate()` 只弃 tools/cua/decision 三份，不清 `插件McpCache`**。CLI 每次 `setupSession` 装配一次（`assembleProductTools`），即新进程才重扫。
- 为什么不做：MCP 不是纯声明——每条 server 对应一个长驻子进程/连接与 close 收口。按请求重扫会反复 spawn/握手；做热重载则要处理「旧连接还在跑工具时被替换」、失败回滚、跨进程失效，风险远高于收益。
- 与 agents 的差异（如实记，不当 bug）：
  - agents：每次 `/chat` 点名 agent 时重扫；插件增删/改名**下一轮生效**。
  - MCP：进程内装配缓存；插件增删/改名**重启进程生效**（切根不重扫，见上）。
- 验收方式（手工/真机）：同一进程改 `.mcp.json` 后工具面不变；重启后新 server 出现/旧 server 消失。**不为这条写自动热重载测试**（本轮没有热重载实现）。

## 生命周期与已知边界

- agents 在每次 `/chat` 点名 agent 时重扫（插件增删/改名下一轮生效）；没有 `agentProfile` 的请求不扫。
- 插件 MCP 随 `buildTools` 的进程内缓存生效；新增/删除 `.mcp.json` **需要重启进程**（切根不重扫），agent 与 MCP 的生效时机不同。
- `subagents` **已收窄到同插件**（按 `scope+plugin` 身份校验，不只是名字前缀）；`skills` 仍可引用 user/project 档（CC 同款）。
- **诊断净化**：所有插件来源 warning/issue 在出口经 `诊断单行`（剥 C0/C1/DEL、折叠空白、截断、不切代理对）；
  覆盖 mods loader/manager stderr、skill provider、MCP issue/连接失败、插件 agent 名与 `/chat` 400。

## 真机证据（2026-12-03）

临时 XDG 插件 `demo-agent`：`agents/helper.md`（`PLUGIN_AGENT_MARKER`、`tools: [read_file]`）+
`.mcp.json` 的 stdio echo server。

**CLI**（真实会话，`--output-format stream-json`）：模型调用 `mcp__demo__echo {"text":"hello"}`，
工具结果含 `PLUGIN_MCP_ECHO:hello`；证据 `.scratch/plugin-components-evidence/cli-mcp.session.ndjson`。

**Server**（`daluo web` + `POST /chat`）：请求 `agentProfile:"demo-agent:helper"`，响应
`{"reply":"好",...,"agentProfile":{"name":"demo-agent:helper","scope":"plugin"}}`；
证据 `.scratch/plugin-components-evidence/chat-agent.json`。

CLI 的 `--agent` 已接（见 `spec/cli-agent.md`）；本证据的 CLI 只验插件 MCP，插件 agent 由 server `/chat` 真机与 CLI `--agent` e2e 覆盖。

# ACP（Agent Client Protocol）入口 —— IDE 嵌入第一刀（P1-74）

> **需求**：`P1-74 IDE/SDK 嵌入`——编辑器/IDE 要能嵌入大罗当 agent；本仓已有 `packages/protocol`
> 的传输抽象但**生产零接入**，ACP 完全缺席。本片先给一个**编辑部可用**的最小 ACP agent。

## 契约

`daluo acp`：**JSON-RPC 2.0，一行一个 JSON**，stdin 读、stdout 写；诊断只走 stderr（stdout 被协议独占）。

| 方法 | 方向 | 形状 |
|---|---|---|
| `initialize` | 请求 | 回 `{protocolVersion: 1, agentCapabilities:{promptCapabilities:{image:false, embeddedContext:false}, loadSession:false}, authMethods:[]}` |
| `session/new` | 请求 | 参数 `{cwd?, mcpServers}`；**cwd 必须等于服务进程根**（否则 -32602）；在根下建新会话日志，回 `{sessionId:'<会话文件名>.jsonl'}`（**id = 日志文件名**，便于 `session/load`） |
| `session/load` | 请求 | 参数 `{sessionId, mcpServers}`；按文件名从 `<cwd>/.daluo/sessions/` 恢复会话，**回放最近 400 条事件里的文本**（`user_message_chunk`/`agent_message_chunk`），回 `{}`；载入后可继续 `session/prompt`（同一份日志续写） |
| `session/prompt` | 请求 | 参数 `{sessionId, prompt:[{type:'text',text} | {type:'image',mimeType,data(base64)}]}`；跑一轮 `AgentRunner`（流式），正文增量经 `session/update`（`agent_message_chunk`）外发；回 `{stopReason:'end'|'cancelled'}`。**图片块**解码落盘成 `UserImage`（日志只记位置），`promptCapabilities.image: true` |
| `session/cancel` | 通知 | 参数 `{sessionId}`；中止该会话在跑的那一轮（`AbortController`） |
| `session/request_permission` | **agent → client 请求** | 需要用户确认时由 agent 发起：带 `{sessionId, toolCall:{toolCallId,title,kind,status}, options:[{optionId,name,kind}]}`；客户端回 `{outcome:{outcome:'selected',optionId}}` 或 `{outcome:'cancelled'}`。`askPermission` 与 `askUser` 两条通道都走它 |

错误码：坏 JSON `-32700`；未知方法 `-32601`；未知 `sessionId` / 非法 cwd / 空文本 `-32602`；
一轮执行抛错 `-32603`（进程不死，编辑器可继续开新会话）。

## 本版不做（如实表）

- `session/list`（会话枚举）；`session/load` 的回放**只回文本**（工具卡/推理没有对应分块类型），
  且只回最近 400 条事件
- `fs/read_text_file` / `fs/write_text_file`、`terminal/*`（客户端能力面）
- `embedded context`（资源块）；文本与 **image 块**已支持（见下）
- 权限映射的**两个缺口**（如实记）：`modify`（改后批准）**不映射**（ACP 应答只回 optionId，没有
  "带回改写输入"的通道）；`allow-persist`（写设置）按 `allow_always` 呈现——**只在会话内记住，不写设置**
- 多工作区：`session/new` 的 cwd 覆盖不支持（工具/决策点按进程根装配）

## 信任面

与 `daluo chat`/`serve` 同一套：`daluo acp` 以**本机用户身份**跑，读的是本进程装配的
policy/profile（`DALUO_PROFILE`、settings 等）；审批通道缺失时是**更严**而不是更松。
「把 daluo 装进 IDE」不改变信任决定——真正的决定仍是有没有让它在某个目录里跑。

## 验证

- `packages/cli/test/acp.test.ts` 7 例：initialize→session/new→session/prompt（流式增量）、边界
  （-32601/-32602/-32700）、权限选项/应答映射（modify 不映射/取消不猜成授权）、
  `acpPermissionBridge`（两通道都发 `session/request_permission`）、出站请求应答回路
  （`{id,result}` 解开 / `{id,error}` reject）、图片块解码落盘。：`initialize` → `session/new` → `session/prompt`
  （SSE mock 流式回两块 ⇒ `session/update` 增量拼接 = 正文、`stopReason:'end'`）；
  边界（未知方法 -32601 / 未知 sessionId -32602 / 坏 JSON -32700）。
- 人工：任何支持 ACP 的编辑器把 agent 命令配成 `daluo acp`、cwd 配成要工作的目录即可。

## 演进（2026-11-20 同日后半）

- **请求权限往返已接**：runner 的 `askPermission`/`askUser` → `session/request_permission`（出站请求，
  `AcpServer` 记 `待答` 表、客户端 `{id,result|error}` 解开）；取消/未知 optionId 一律 deny。
- **图片块已接**：base64 → `.daluo/tool-results/user-images/`（与 web 上传/CLI 贴图同一路径纪律），
  传 `RunInput.images`。
- **`session/load` 已接**：会话 id = 日志文件名（跨进程可恢复）；加载时回放最近 400 条文本事件，
  之后可继续 prompt（同一日志续写）。
- 下一步：`fs/*`/`terminal/*` 客户端能力、`embedded context`、`session/list`。

## 演进

- 下一步（未做）：`session/load` 与 `fs/*`/`terminal/*` 客户端能力；`session/request_permission`
  （把现有 `askUser`/`askPermission` 通道映射成 ACP 的权限往返）——那一步之后 headless 的
  「需要确认就拒」才会变成「问编辑器」。
- SDK 契约层（`build:sdk` 已有产物）与 ACP 是两条独立面：ACP 给编辑器，SDK 给嵌入程序；
  本片只做前者。

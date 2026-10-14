# LSP 代码理解 v1（roadmap C3）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio demo LSP server 全绿）**。对照核实：claudecode 默认关 LSP（IDE diagnostics 为主）；sirius 有成熟 9 操作。daluo 取最小可对齐：单 `lsp` 工具 + 4 操作 + Content-Length 分帧自研客户端 + 自带 didOpen 状态（server 无需磁盘监听）。不引重型 SDK、不做 IDE bridge / callHierarchy / workspaceSymbol / server 安装器（防铺壳）。演进（2026-09-09）：**write/edit 后置 diagnostics 注入**并入 tool/result（决策真相可重放）——见「演进」节；lsp 系新增 ~30 用例。

## 决策

1. `lsp/client.ts` LspStdioClient：镜像 mcp/client.ts（spawn + 按 id 配对 + 单写口 + 超时 + close kill），但**分帧 = Content-Length 头 + 定长正文**（LSP，不同于 MCP newline-delimited）。initialize/initialized 握手；通知处理 `textDocument/publishDiagnostics` → onDiagnostics 回调。
2. `lsp/tools.ts` `lsp` 工具（演进2 后为 `createLspToolFromManager(manager)`）：单 `lsp` 工具、operation 判别联合、position 入参（path/line/character 1 基 → LSP 0 基）。v1 四操作：
   documentSymbol / goToDefinition / findReferences / hover。**调用前 syncText（读全量文件喂 didOpen/didChange）**——复刻 claudecode LSPTool openFile，server 无需磁盘监听。
3. server 生命周期：按 (路径扩展名匹配的 config) 懒 spawn 一次、会话内复用 handle；无匹配/未配置 → 清晰 error（对齐参考「No LSP server available for file type」）。一次会话每 (语言, config) 一进程。
4. 文本结果格式化（location → `path:line:col`、symbol → 名+行、hover → 内容）。
5. diagnostics 消费能力 v1 就绪（client onDiagnostics）；**write/edit 后置 diagnostics 注入**已做（演进，见下节）——并入 tool/result.output，不是附件注入（更合原则①：诊断=决策真相可重放）。

## 演进：write/edit 后置 diagnostics 注入（2026-09-09）

### 握手补全：工作区根 + server→client 请求应答（2026-10-14，`G2-68`）

### 诊断的版本水位（2026-10-14，`G2-69`）

**缺陷**：等待语义是「注册在前、FIFO、一次 push 解一个 waiter」，**不带文档版本** ⇒ 去抖型 server
（clangd 一类：只在内容真变时才重推）会把**上一条 didChange 的**诊断推过来，而它会被记到本次头上
—— 错诊断进 `tool/result`、随 fold 进下一轮上下文，**这条错是可重放的**（比 UI 抖动贵得多）。

**修法**：`waitForDiagnostics(path, timeoutMs, { version })` 带上「等的是哪一版」（manager 传它刚发出去的
那个 version）；`publishDiagnostics` 到达时，**带了版本**的推送只解「等这一版」的 waiter，版本对不上的**丢弃**、
waiter 继续等；**推送没带版本**（老/简易 server）⇒ 不按版本过滤（不能因为对方不发就永远等下去）。
`LspDiagnostics` 也带上 `version`（下游要能看出「这条推的是哪一版」）。

**判据 1 条**（`packages/core/test/lsp/wait-diagnostics.test.ts`）：探针 server 收 didChange(v) 先推 **v-1**、
30ms 后再推 v ⇒ 必须解到 `FRESH-v2`。**变异 1/1 真红**（去掉版本过滤 ⇒ 解到 `STALE-v1`）。
**边界（如实记）**：本轮只做**版本水位**（丢弃错版），**没做 pull 模型**（LSP 3.17 `textDocument/diagnostic`）；
本仓 9 个 LSP 操作面全部按 push 型 server 设计，pull 型要等真遇到只支持 pull 的 server 再说。

**缺陷（实测）**：`initialize` 只发 `{processId, rootUri: null, capabilities: {}}` ⇒ **服务端没有工作区概念**（推不出 tsconfig / 项目根 / 相对路径口径），而「改完自动看诊断」早已产品化 —— 能力建在半截握手上。**第二处（更硬）**：`handleBody` 把「带 id **且**带 method」的 **server→client 请求**当成「未知响应」静默丢弃 ⇒ 服务端一直等回复（真 server 上就是挂住）；而 JSON-RPC 要求**不知道的方法也必须回错误**，不能沉默。

**修法**：① `initialize` 带真实 `rootUri`（`cfg.cwd` 的 `file://` —— spawn 的工作目录就是服务端唯一能拿到的项目根线索）+ `workspaceFolders`；能力只声明**我们会应答 / 会消费**的两项（`workspace.workspaceFolders` 与 `textDocument.publishDiagnostics.relatedInformation`）—— 每多声明一项，就是给服务端多开一个「等回复」的口子。② 新增 `answerServerRequest`：`workspace/workspaceFolders` 回文件夹列表（无 `cwd` 则 `null`），其余一律回 `-32601 未实现的方法`；写失败只吞不抛（与「连接已断时不炸调用方」同口径）。

**判据 1 条，用行为而非日志**（`packages/core/test/lsp/handshake.test.ts`）：探针 server 在应答 `initialize` 之后**立刻**发 `workspace/workspaceFolders` 请求，并把 hover **挂起**，直到收到那一问的应答才回（回包里带 initialize 入参回声）—— 客户端不答 ⇒ 探针 400ms 后回 `NO-REPLY` ⇒ 判据真红。**变异 2/2 真红**：M1 去掉 server 请求分支 ⇒ 红；M2 `rootUri` 退回 `null` ⇒ 红。

> 目的：C3 之前 agent 改完代码得不到编译/类型错误反馈（只能靠跑测试才暴露）。本演进把「write/edit 成功 → 自动查 LSP 诊断」接进 dispatch 文件工具链，形成 read→edit→诊断 反馈循环（对齐 claudecode read→edit→IDE diagnostics 语义；daluo 无 IDE，用自己的 LSP server 查）。

- **机制（用户定案：并入 tool/result，非动态附件注入）**：dispatch `executeCall` 在 write_file/edit 成功后调用注入的 `afterEditDiag(path)` probe——匹配扩展名的 config LSP server 喂全文（didOpen/didChange）→ 等一次该文件 publishDiagnostics（有界超时）→ 有 error/warning 则格式化为文本块并入该次 `tool/result.output`。output = 事件日志决策真相，**随 fold→to-llm 自动以 tool role 透传下轮 request**（下轮 LLM 必看到），且「agent 为何二次 edit」的诊断依据可重放。**不新增 SessionEvent、不改 schema.ts/fold.ts**（契约红线零改动——诊断是已有 output 的演进内容，非新事件类型）。
- **shared 基建**（演进2 已进一步收敛为**实例级共享**：单 manager 两消费者）：新 `lsp/manager.ts` `LspServerManager`/`LspServer`——原 `createLspTool` 内嵌懒 spawn 句柄抽出**类级共享**（`lsp` 工具与 probe 同一 config→client 映射逻辑，防双 spawn）；`ensure()` 并发安全（dedupe opening promise，修原并发首开双 spawn 竞态）；didOpen `languageId` 从固定 `plaintext` 升级为 ext→languageId 映射（`.ts/.tsx→typescript` 等——真 server 对 plaintext 不给 TS 诊断）。`createLspTool` 重构消费 manager，公共语义不变。**共享语义边界**（自审记档）：`createLspTool` 与 `createDiagnosticsProbe` 各自 `new LspServerManager`（实例级未共享）——当前产品未接 lsp 工具故不触发双进程；lsp 工具接入产品时收敛为单 manager 实例。运行期 server 进程崩溃 = 尽力而为降级（ensure 只复位首开失败；不自动重启，无触发场景，接受 '' 兜底）。
- **等待 API**：`client.waitForDiagnostics(path, timeoutMs)`——注册在前、didChange 帧在后（同步紧邻，服务端 push 只在后续事件循环到达 → 配对成立）；FIFO（一次 push 解一个 waiter）；**永不 reject**（超时/close/子进程 error/exit 均 resolve null）；close/failAll 都清空未决 waiter 防悬挂（自审修正：failAll 原只清 pending request，补齐清 diag waiter，有 exit-during-wait 用例）。
- **probe 语义（尽力而为，绝不 fail edit）**：`createDiagnosticsProbe(configs, opts)`（configs 空 → undefined；**演进2 已改名 `createDiagnosticsProbeFromManager(manager, opts)`，configs 空门移到 `createLspAssembly`**）。`pickStrict` 仅 extensions 命中（无匹配不兜底 spawn）；有 error/warning 才返回非空块；空 push/超时/无匹配/spawn 失败 → `''`（dispatch 不加塞、output 不变）。
- **块格式与过滤**：`formatDiagnosticsBlock` 纯函数。severity 1=error 2=warning 显示，3/4（info/hint）滤除，**缺省 severity 按 error**（各 server 不一，宁可多报不静默漏）；range 缺省行/列显 `:1:1`；缺省 maxDiagnostics=20 / maxChars≈1500，超限尾注省略/截断。
  ```
  <lsp-diagnostics path="/abs/file.ts">
  /abs/file.ts:3:1 error: demo syntax broken
  /abs/file.ts:5:9 warning: foo is unused
  </lsp-diagnostics>
  ```
- **激活**：`DALUO_LSP_SERVERS` 环境变量（JSON 数组 `[{command,args?,extensions?}]`，镜像 DALUO_LLM_* env 模式），`parseLspServersEnv` **宽松解析**（与 loadLlmConfig fail-loud 相反——LSP 可选能力，缺省/坏值/任一 item 非法 → undefined 特性关，零回归）。产品 run/chat/tui 装配（chat/tui 会话级共享 server 进程、run 单发随进程）；server 仅注入接缝（库不读 env）。后置诊断经 `tools/post-execute` 决策点挂载（`applyPostExecuteDiag(decision, probe)`，tool-registry.md 批E）——**替代早期 RunInput.afterEditDiag 注入**；**subagent 内层不传播**（子代理产物已作主代理 tool 输出回流，避免并行共享同一 client）。
- **测试判据**：真 demo LSP server（didChange 也推诊断，模拟清除语义）——write BROKEN 文件 → tool/result 带 `error: demo syntax broken` 块；edit 修复后 → server 推空 → 块消失（空→'' 语义）；fake probe 单测（成功并入/空不加塞/失败不调/不注入零回归/同批并发各并入）。schema/fold/schema.test/fold.test 无 diff = 契约护栏。

### 演进2：`lsp` 工具接产品 + 单 manager 收敛（2026-09-10）

> C3 遗留两处：① `lsp` 工具本体已实现但**产品零装配**（只接了后置诊断 probe）；② `createLspTool(configs)` 与 `createDiagnosticsProbe(configs)` **各 new 一个 LspServerManager**——同 config 双 spawn。

- **单 manager 两消费者**：新增 `createLspAssembly(configs, opts?) → { tool, probe, close } | undefined`（manager.ts）——一个 `LspServerManager` 同时喂 `lsp` 工具与后置诊断 probe。`lsp/tools.ts` 改 `createLspToolFromManager(manager) → Tool`；`lsp/diagnostics.ts` 改 `createDiagnosticsProbeFromManager(manager, opts?) → DiagnosticsProbeFn`（probe 变为纯函数，close 归 manager 持有方）。**删除** `createLspTool(configs)` / `createDiagnosticsProbe(configs)`——消除双 spawn 路径。configs 空 → `createLspAssembly` 返回 undefined（特性关）。
- **产品装配收口**（`assembleTools`）：cli-shared 新增 `assembleTools({cwd, env, memory}) → { tools, probe?, close }`——daluoTools + LSP 工具 + MCP 工具 + 记忆工具一处拼装（替代此前四处重复），吸收 `lspProbeFromEnv`/`mcpAssemblyFromEnv`。run/chat/tui 改消费；server 保留 `options.tools`/`afterEditDiag` 注入接缝（宿主可自用 assembleTools 组）。
- **policy**：`lsp` 并入路径门（cwd 白名单；越界 deny）——只读工具也受工作目录约束，不参与 read-first 门。
- **判据**：`manager.test` 单 spawn 断言（demo server 记录 spawn 次数：工具 + probe 共用一个进程）；`cli/lsp-assembly.test`（配 env → lsp 工具进工具集 + probe 可用 + 真调；未配/坏 JSON → 零回归不挂）。

## Testing / 真用判据

- **真 stdio demo LSP server**（Content-Length 分帧、didOpen 存文、含 BROKEN 推送 publishDiagnostics、符号/hover/definition 返回）真 spawn 验证：分帧握手、didOpen→publishDiagnostics 通知、四操作工具可调、未配置清晰 error。3 用例全绿。
- **真 typescript-language-server 冒烟**：需外部依赖（typescript + typescript-language-server），spec 记为可选（skipIf env）——C3 最小以 demo server 真进程 + 协议忠实为准，产品接真实 server 时以 config 给命令即可跑通（config 结构即 command/extensions）。

## Out of Scope（防铺壳）

- IDE bridge diagnostics（claudecode 默认源，daluo 无 IDE）；callHierarchy/workspaceSymbol；全文符号索引；server 自动安装（sirius gopls auto 属产品负担）；server 每请求 spawn 自动激活（server 库不读 env，宿主自接 assembly）；多 server 常驻预热（read 预热后续）。write/edit 后置诊断 + `lsp` 工具接产品 + 单 manager 本演进已做（见上两节）。

## 演进：配置字段**真的生效** + 诊断**超时/失败要如实标注**（2026-10-14，`G2-60` + `G2-58`）

**两条真缺口，同一片收**：

**`G2-60`（配置字段可达）**：`LspServerConfig` 一直声明着 `cwd` / `env` / `timeoutMs`，client 也一直用它
（spawn 的 cwd/env、单请求超时缺省），**但解析器不认** —— zod 的缺省行为是丢掉未知键，于是用户写进
`DALUO_LSP_SERVERS` 的这三个字段被**静默丢弃**（配置写着不生效，是最难查的那类）。修法：schema 认下它们
（类型不对仍走既有 fail-soft：整段放弃，不半配一个 server）。判据是「**真的到了子进程**」：
`cwd` ⇒ 用**相对路径**的 spawn log 钉（文件落在配置的工作目录里才算数）；`timeoutMs` ⇒ 用**不回 initialize**
的 server 钉（配 300ms 就该 300ms 左右回来，而不是缺省的 15s）。

**`G2-58`（超时/失败如实标注）**：`waitForDiagnostics` 以前超时/连接断都 resolve `null`，`probeDiagnostics`
把它与「读文件失败 / spawn 失败」一起吞成 `null`，`probe` 再渲染成**空串** —— 于是模型看到的
「**无诊断**」把三件完全不同的事混成一件：①等到了、明确**无问题**；②**超时**；③**LSP 根本没答**（不可用）。
修法：把结果改成**带标记的联合**（`诊断 | 超时 | 未连接 | 失败{原因} | 未配置`），probe 分档渲染：

| 情况 | 渲染 |
|---|---|
| 拿到诊断（非空） | 现有 `<lsp-diagnostics>` 块 |
| 拿到诊断（空数组） | **空串**（明确的「无问题」，不该打扰） |
| 超时 | `（LSP 诊断超时 Nms：**这次没拿到**诊断 —— 别把它当成「无问题」）` |
| 未连接 | `（LSP 诊断不可用：连接不在（server 未启动或已退出）—— 别把它当成「无问题」）` |
| 失败 | `（LSP 诊断不可用：<原因> —— 别把它当成「无问题」）` |
| 未配置（扩展名没有对应 server） | **空串**（这条路没开，不是失败 ⇒ 不打扰） |

**判据**：LSP 一族 36 条（本片新增/改写 8 条：配置字段解析 2 + 可达性 2 + 超时/失败标注 2 + 既有超时/关闭断言改标记）。
**变异 5/5 真红**（解析器又不认字段 / 超时伪装成「无问题」/ 超时静默 / 「没配」说成失败 / 失败不带原因）。

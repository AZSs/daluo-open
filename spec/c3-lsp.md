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

---

# 演进（2026-10-14 第 88 批）：自动探测 + 健康三态 + 会话内重启（`G2-59`）

**缺口（三件，同一片收）**：①**须手配** —— 想知道「这个仓能不能用 LSP」只有一条路：用户自己写
`DALUO_LSP_SERVERS` 的 JSON，而**该配哪个 server 不是用户该知道的事**；配错一个命令名的表现是
「LSP 工具永远报错」或「改完没有诊断」，非常难查。②**没有健康检查** —— 语言服务器崩掉之后
（OOM / 项目太大 / 作者写崩），`ensure()` 还会把那个**死句柄**一直交出来：写进去抛错，
或者干脆等到 15s 超时，于是「进程没了」被读成「这个查询太慢」。③**没有会话内重启** ——
崩一次之后这一整轮就废了，用户只能重开会话。

### 1. 自动探测（`lsp/detect.ts`）：**探测不是猜**

只看两件事：①工作区根有**哪个标记文件**（`tsconfig.json` / `jsconfig.json` / `go.mod` /
`Cargo.toml` / `pyproject.toml` / `requirements.txt`），②对应二进制**真的在 PATH 上**
（还要过**可执行位**：一个 644 的同名文件不是能跑的 server）。两条都成立才登记 ——
猜出来但没装的 server 会变成「配了却永远注不上线」，那比没配更坏。

- **不向上找**：标记文件只在工作区根看一眼。向上找会把上级目录里与这个项目无关的 `go.mod`
  算进来（monorepo 父目录尤其容易），错配的代价远大于漏配。
- **登记出来的配置带 `cwd` = 工作区根**（服务端据此拿到项目根 —— `G2-68` 那条教训）。
- **显式优先**：显式配置排前面（`pick` 取首匹配 ⇒ 重叠的扩展名归显式）；探测项在「还有没被
  覆盖的扩展名」时才加，**全被覆盖的整条丢掉**（两份都留 = 用谁看顺序 = 随机行为）。
- **开关**：`DALUO_LSP_DETECT=0` 关掉探测（回到「只认显式配置」那条老路，行为与加这条之前逐字相同）。
  缺省**开** —— 这条功能的意义就是「不手配也能用」；探测本身够保守，开着的代价只是
  「装了 tsserver 的仓里，改一次 `.ts` 会起一次它」，而那正是后置诊断要的东西。

### 2. 健康三态（`未起` / `就绪` / `死了`）：**不折成一个布尔**

`LspStdioClient.健康` 与 `LspServer.健康()` 都回三态。为什么必须三态：`未起` 是**懒起的常态**，
不是故障 —— 折成布尔的话「没起过」会被当成「死了」反复重启（每次白起一个进程）。
`死了` 带**原因**（`子进程退出 code=…`），这句是给用户看的。

配套：`ensure()` **不再把死句柄当连接**（死了就丢掉重开，且**同步状态一起清**）。

### 3. 会话内重启：`LspServer.重启()` + 工具侧「死过一次就重启一次再试」

- `重启()` = 关掉旧的 + **清 `opened`/`versions`** + 重新起。清同步状态是**关键**而不是细节：
  新进程里一份文档都没开过，不清的话后续只发 `didChange`，而真 server 对没开过的文档
  **没有内容**（`didChange` 对未打开文档是协议违规）⇒ 表现成「重启之后查什么都是空的」，
  比重启前更坏。判据就钉这一点（把 demo server 改成「只对开过的文档认 didChange」= 真 server 的形态）。
- `lsp` 工具把**整段**（同步 + 查询 + 渲染）包在「死过一次就重启一次再试」里，**只重启一次**：
  重启治的是「进程没了」，不是「这个查询本来就不支持」；连着两次同一形态的失败说明不是这一类。
  失败消息分两句：**重试过仍失败** ⇒ 「已重启并重试过一次」；**重启本身就失败**
  （新进程起不来）⇒ 「重启也失败」（不说成「重试过」，那是假话）。

### 4. 消费方

- **`daluo doctor`** 第七项 `lsp`：显式配了什么 + 探测到了什么 + 每个命令在不在 PATH 上
  （找不到就是那条「LSP 永远报错」的真凶）。**不 spawn**：医生不该为了看一眼就替用户起
  别人的语言服务器；运行期的死活由会话内的 `健康()` 回答。一条都没有 ⇒ **不 warn**
  （可选能力，这台机器上没装不是故障）。
- **工具装配**（`assembleTools`）：显式 + 探测合并后建装配 —— 于是「不手配」这条缺口在**产品层**
  真的关闭了（判据就是「没写 `DALUO_LSP_SERVERS`、只有 tsconfig + PATH 上的 server ⇒ lsp 工具
  自己进来并真答得出符号」）。

### 判据与变异

| 面 | 文件 | 钉什么 |
|---|---|---|
| 探测（纯） | `packages/core/test/lsp/detect.test.ts` | 可执行位才算装好 / 绝对路径命令直查 / 标记+二进制两条都要 / 同命令合并扩展名 / 显式优先且全重合的丢掉 / 开关缺省开 |
| 健康与重启 | `packages/core/test/lsp/restart.test.ts` | 未起→就绪→死了（带原因）→重启→就绪；**重启后查询仍有结果**（= 同步状态清了）；崩在握手上 ⇒ 工具自动重启后照样答出来（spawn log 两条）；每次都崩 ⇒ 只重启一次且说「重启也失败」 |
| 装配 | `packages/cli/test/lsp-assembly.test.ts` | 不写 env、只靠 tsconfig + PATH ⇒ lsp 工具自己进来并真答出符号；`DALUO_LSP_DETECT=0` ⇒ 退回老路 |
| doctor | `packages/cli/test/doctor.test.ts` | 探测到的 server 点得出名字 / 命令不在 PATH 上 ⇒ warn 且点名 / 开关关掉就不出现 |

**变异 8/8 真红**：探测不看二进制 / 不看可执行位 / 合并时探测排前面 / 不丢全重合的探测项 /
开关恒开 / 重启不清同步状态 / 崩了不重启 / 装配不接探测。

**一处如实记的失败尝试**：本想「等 stdout 走完再给在飞的请求收尸」（一个「答完就
`process.exit`」的 server，exit 事件可能排在最后那段 stdout 之前），但**判据钉不住它**——
真进程里那个次序本来就不确定，只能写出会飘的判据 ⇒ **不落这段等待逻辑**，改成在代码里写明
「答完就 `process.exit` 会丢应答是**它那边**的毛病，本仓不替它兜」。

---

# 演进（2026-10-14 第 89 批）：按需诊断（`G2-62`）+「编辑后自动 typecheck」的裁定（`G2-61`）

**`G2-62`（LSP 作为模型工具面：跳转 / 引用 / 诊断）**：三条里**跳转与引用早已是工具面**
（`goToDefinition` / `findReferences`），缺的是**诊断**——在此之前模型只在「自己刚写完一个文件」时
被后置注入一次（`applyPostExecuteDiag`），它**没法主动问**「这个文件现在有没有问题」（读别人的
代码、或几轮之后回来复查时最典型）。本片补上第五个操作 `diagnostics`：

- 它**不走** pick + 请求那一路 —— 诊断是 server **推**出来的（`publishDiagnostics`），不是我们问
  出来的；于是复用后置注入那条**同源**的 `probeDiagnostics`（同一个 manager、同一个
  `formatDiagnosticsBlock`），不造第二套渲染。
- 四档各说各的（判据逐档钉）：有诊断 ⇒ 块；**干净 ⇒ `(无 error/warning)`**（不是空串 —— 模型要
  能分清「没有」与「没查」）；**超时 ⇒ 明说「这次没拿到，别当成无问题」**；没配这个扩展名 ⇒
  error **并指路**（配 `DALUO_LSP_SERVERS`，或让它对上自动探测的标记文件）。
- **变异 3/3 真红**（不看诊断一律说干净 / 超时说成没问题 / 没配就说成空）。

**`G2-61`（编辑/写后自动 typecheck 注入）—— 收口裁定（只读核对）**：本仓这条的**宿主是语言服务器**，
不是另起一套 `tsc`：

1. 「写/改之后自动查一次」**早已落地**（`applyPostExecuteDiag` 挂 `tools/post-execute`，只对
   `write`/`edit`、只在该文件有匹配 server 时问一次，**绝不 fail 编辑**）；`G2-58` 之后它还会把
   「超时 / 不可用」与「无问题」**分开**说（此前混成一个空串）。
2. 「typecheck」本身由语言服务器提供 —— 本仓**不**在 dispatch 里跑第二次全项目编译：那是另一个
   量级的代价（整个项目重编），产物（一堆与本次改动无关的错误）还会把工具结果灌满。
   **触发条件**：真出现「改完这个文件、本地 LSP 看不到项目级类型错」的现场时再排（那时先看是不是
   要换 server / 加一个**显式的** `tsc --noEmit` 工具，而不是把它塞进编辑路径）。
3. `G2-59` 的自动探测把这条路的覆盖面从「手配才有」变成「装了就有」——`tsconfig.json` + PATH 上的
   `typescript-language-server` ⇒ 不写任何配置也能在写完 `.ts` 之后拿到诊断。

---

# 演进（2026-10-14 第 90 批）：操作面扩展 + 分帧按字节（`G2-57`）

**加了两个操作，并说清为什么只加这两个**（`lsp` 工具从 5 个到 7 个）：

| 操作 | 形态 | 为什么值 |
|---|---|---|
| `callHierarchy`（`direction: callers`/`callees`） | 两步协议（`prepareCallHierarchy` → `incomingCalls`/`outgoingCalls`） | **与 `findReferences` 不是一回事**：那条给的是「这个名字被提到的所有地方」（类型引用、注释、同名属性都算），而「**谁真的调用了它**」是改签名之前最该知道的那件事 |
| `codeAction` | `textDocument/codeAction` + 空 `context.diagnostics` | 服务端认为「这里能怎么修」。**只读**：应用 action 会返回 WorkspaceEdit（多文件写），那是**写路径**的事（要过 policy/沙箱/多文件写入那套门）——所以输出里**明说**「这些是建议，改不改由你决定」 |

**明确不做的三件（各有各的理由，不是漏了）**：

1. `completion`：字符级补全的消费方是**编辑器**，不是文本模型 —— 模型自己写代码，不需要
   服务端给它列 200 个候选。
2. `semanticTokens`：它是**颜色**（给高亮器用的），文本模型看不到颜色；而且主流 server 常常
   不实现（能力协商里说没有）。**触发条件**：真出现「只有语义着色才表达得出的信息」时才谈。
3. `rename`：它返回 **WorkspaceEdit**，应用它 = **多文件写** —— 那要过 policy/沙箱/写入纪律
   （`G2-37/38/39` 那一套）并且要处理冲突。它该是**写路径**的一片，不能塞进这个只读工具。
   **触发条件**：真出现「用 `edit` 一个个改太慢」的现场时，按写路径那套门单独排。

**顺带修掉一个真 bug（分帧按字节）**：`Content-Length` 是**字节数**，而客户端此前把收流缓冲
攒成**字符串**、再用那个数字 `slice`/比长度 —— 只要某条应答的正文里有非 ASCII（中文诊断、中文
符号名都算），①长度判定永远够不着 ⇒ 那条应答**永远等到超时**（这次就是这么暴露的：`codeAction`
的「demo 快速修复」当场 15s 超时）；②若后一帧已在缓冲里，切片还会**多咬掉**它的开头 ⇒
`JSON.parse` 失败、被当「坏消息」**静默丢掉**。修法：缓冲按**字节**攒（`Buffer`），只在切出正文
之后才 `toString('utf8')` —— 顺带解掉「一个 UTF-8 字符跨两个 chunk」。

**判据**（4 条新增 + 2 条分帧）：`callHierarchy` 两个方向各一条（真换请求，不是同一份结果换标题）、
`codeAction` 一条（建议 + kind + 首选 + **只读**那句话）、`codeAction` 空结果一条（如实说空）；
分帧两条 —— ①**两条帧在同一次写里**（按字符数字节长的实现会咬掉第二条 ⇒ 那条诊断收不到）、
②**按 3 字节一块写**（一个中文被切开；按字符判长度的实现会永远等不到 ⇒ 超时）。
**变异 5/5 真红**：方向参数不生效 / codeAction 不说只读 / 空结果回空串 / 正文按字符切 /
长度按字符判。

---

# 演进（2026-10-14 第 92 批）：编辑后诊断的噪声边界（`G2-55`，只读收口）

条目问的是「只报本次编辑相关的诊断，避免全仓噪声」。**核对的结论：本仓的形态本来就不会产生全仓噪声**，
理由逐条落在代码里（`agent/tools/../lsp/diagnostics.ts` 的 `applyPostExecuteDiag`）：

1. **只对刚被改的那个文件问**：probe 拿的是 `result.input.path`（就是这次 `write`/`edit` 的目标），
   而且只在 `meta.fileAccess.op` 是 `write`/`edit` 时才触发 —— 别的工具的产物一个都不查。
2. **只报 error / warning**：`formatDiagnosticsBlock` 把 severity 3/4（info/hint）滤掉，
   缺省按 error 处理（宁可多报不静默漏）。
3. **两层有界**：最多 20 条 + 最多 1500 字符（超限**注记**，不静默砍）。
4. **拿不到分得开**（`G2-58`）：超时/不可用/失败各带标记，不折成「无诊断」那个空串。

**没有做、也不打算做的**：把同一文件里**与本次改动无关**的历史诊断也滤掉 —— 要判「这条诊断是不是
本次编辑引起的」得做基线对比（编辑前后各查一次并做差集），代价是**每次编辑多等一次诊断**（两倍
等待 + 两倍噪声窗口）；而收益只是少几条**本来就该看到**的报错。**触发条件**：真出现「文件里历史
诊断太多、把本次改动的那条淹了」的现场时再排（那时先量：编辑前后各一次诊断的条数差）。

---

# 演进（2026-10-14 第 97 批）：pull 模型（LSP 3.17）—— 今天不做（`G2-69` 后半，只读裁定）

条目是「版本水位 + **pull 模型**（`textDocument/diagnostic`）」。**前半已落**（同一批：waiter 带
`{path, version}`、版本对不上的 push 直接丢弃，判据在 `wait-diagnostics.test.ts` 与 `G2-58` 那组里），
本片只裁定后半：

- **pull（LSP 3.17 `textDocument/diagnostic`）**：客户端**主动问**「这份文档现在的诊断是什么」
  （带 `previousResultId` 做增量）。与 push 的分工是**server 的能力**：支持 pull 的 server 可以不推
  `publishDiagnostics`；只推的 server 永远答不了 pull。
- **本仓为什么不做**：我们面向的 server（`typescript-language-server` / `pyright` / `gopls` / `rust-analyzer`）
  **都推 push**，而且**正确性那一半（版本水位）已经落**—— 今天做 pull 只多一条路径，没有真消费方。
- **触发条件**：遇到**只提供 pull 的 server**（能力协商里 `diagnosticProvider` 有、`publishDiagnostics`
  从不推）时再排。那时形态是「**先 pull 一次，拿不到再等 push**」（而不是二选一）—— 因为
  「等 push」在某些 server 上就是永远等不到，而「只 pull」又拿不到没变过的那份。

# 演进（2026-10-31）：单帧 `Content-Length` 上限 16MiB（P2 小加固，上游 Tianshu `1b6d4760`）

**缺陷**：分帧按服务端**声明的** `Content-Length` 攒 Buffer——声明 `999999999` 就无限攒（坏服务端/
被污染的协议流能把进程内存吃光），而客户端此前没有任何上限。

**落法**：`MAX_FRAME_BYTES = 16MiB`（导出，对齐上游）。超上限（或非法/负数）⇒ 走**既有坏帧通道**
（`log('[坏帧] …')`）+ 记 `退出原因` + 清空收流缓冲 + `child.kill()`：长度本身是脏的、正文边界已不可信，
「跳过这一帧」只会让后续解析越啃越偏；断开后健康变「死了」（上层据此重启），在飞请求随子进程退出
一起失败——**有界且不静默**。

**判据**（`core/test/lsp/lsp.test.ts` 新增 1 条，真 spawn 一个「回超大帧头」的 stdio server）：
请求 reject、`健康.kind === '死了'`、日志含 `坏帧.*上限`。改动前该条超时红（3s 等不到任何响应）；
变异（删掉上限判断）⇒ 1 红后还原。

# 演进（2026-11-05）：引擎拆出 core —— 内核边界收敛第 6 刀

**判据**：「删掉它，agent 还能不能跑完一轮」——LSP 删了照跑（没配 env 就是不挂，编辑照常），诊断/符号
是能力增强不是正确性。**形态是能力包 `@daluo/lsp` 而非 plugin**（用户拍板）：

- **plugin 通道装不下**：`ctx.pluginTools` 只有「注册工具」一条通道。而 LSP 有三个**宿主面消费点**——
  ①probe 要透出（`ToolAssembly.probe` → `decisionEntries.afterEditDiag`）；②manager close 的生命周期
  归 `ToolAssembly.close()`（run finally / chat 会话级 / server 退出，三载体拍子不同，塞进 plugin
  就绑到 fiber dispose——TUI 的 unmount 已知绕过 dispose）；③doctor 直连配置解析 + 探测 + PATH 查找。
- **参考项目佐证**（myproject 9 仓实测）：claudecode LSP 在 `services/lsp/`（宿主内核，插件只供
  `.lsp.json` 配置）；wave-agent `lspManager` 是 SDK 内核（插件只供 lspConfig）；opencode 把 LSP
  client 整个删了；sirius 在主包内。**没有一家把 client 做成 plugin**——plugin 化的只是配置
  （对应本仓的 `DALUO_LSP_SERVERS` + 探测表，那本来就是数据不是代码）。
- **opencode 警示**：LSP client 维护成本高（server 兼容坑多），它 2026-07 整包删除。拆成能力包后
  不配 env 零成本——不想要这个能力的载体不背它（留内核则每个载体都背着）。

## 拆分线（留内核的三样，各有理由）

1. **`DiagnosticsProbeFn` + `applyPostExecuteDiag` + `formatDiagnosticsBlock`**（新文件
   `core/src/plugin/post-edit-diag.ts`）：决策点接线与 probe 契约随 **plugin 面**走——它们的全部
   职责是「把 probe 挂上 `tools/post-execute`」，一样 LSP 的东西都没有（probe 从哪来是装配方的事：
   LSP、未来的 linter 都能喂）。core 的 plugin/builtins、agent/assembly、server 都要这个类型。
2. **`assembleTools` 注入面 `LspAssemblyInput`**：内核管「怎么合并」（tool 进 tools、probe 透出、
   close 收口），引擎管「怎么起」（env 解析 + 探测 + 单 manager）——同第 5 刀的接缝反转。
3. **`ToolAssembly.probe` 字段**：宿主面契约（cli-shared/server 喂 decisionEntries），类型引用
   plugin 面的 `DiagnosticsProbeFn`。

## 落法

- `packages/lsp/`：client/manager/tools/diagnostics/env/detect 六文件（1227 行）+ 12 测试随包走
  （git mv 保历史）；`diagnostics.ts` 瘦身为「用 manager 造 probe」，类型与接线件 re-export 自
  core plugin 面。包 exports 另开 `./test/demo-server.ts` 一条显式通道（core 侧 E2E 需要 demo server）。
- `createLspAssemblyForEnv(cwd, env)`（包内 `assembly-env.ts`）：原 core assembleTools 的 LSP 段
  **整体搬来，行为逐字一致**（坏 env 同一句 warn、探测不 spawn、`DALUO_LSP_DETECT=0` 关探测）。
- **产品装配收口**：cli-shared 新增 `assembleProductTools`（= 内核 `assembleTools` + LSP 注入），
  `daluo mcp` / `daluo tools` 与判据共用——修掉搬家暴露的真缺口：MCP 暴露面曾漏 LSP 工具
  （`mcp.ts` 裸调 core 版不注入，反向违背它自己注释里的「暴露面同源」）。chat/tui 走 setupSession
  （内部同款接线）。server 在 buildTools 内直注（`toolsAssembly` 同缓存同失效，切根随 close 走）。
- `enableLsp` 老开关随引擎走（不注入 = 不挂，语义与「env 没配 ⇒ 不挂」一致——仓库内无消费者）。
- doctor 改 import `@daluo/lsp`（配置解析 + 探测 + `命令在路径` 三件与引擎同包）。

## 契约跟搬（同③⑤口径）

core 公开面 4 个 LSP 符号（`LspServerConfig`/`parseLspServersEnv`/`createLspAssembly`/`LspAssembly`）
整体迁 `@daluo/lsp`，不留垫片——api-surface.json 358→355（−4 跟搬 +1 新注入面类型
`LspAssemblyInput`）。SDK 消费者升级口径：从 `@daluo/lsp` import。

## 闸的同步（每条都红过）

- **P0 层序闸**：layerOrder 插 `lsp`（core 之上）——红证：摘条目 ⇒ 12 条红（来源包/目标包各若干）。
- **模块卫生**：cli 补 devDeps、server 补 deps、lsp 包摘僵尸 cordis 依赖（诊断 probe 构造不用 cordis）。
- **build union**：`externalDeps()` 清单加 `lsp`（漏 ⇒ 写回洗掉 optionalDependencies 语义）。
- **docs 站闸**：RENAMES 补 `packages/core/src/lsp/ → packages/lsp/src/` 等两条——红证：摘登记
  ⇒ 13 条红（引用不在基准/越界/摘录不符）。
- **预算**：server.ts 4663→4668（+5 注入面接线入账，治本触发=第三件能力包时抽装配清单 helper）；
  check-docs-site.ts 805→807（RENAMES 两条入账，治本=docs 重出基准时删表）。

## 判据

引擎行为不因搬家改变（12 个测试随包走全绿）；core 侧接线判据（lsp-edit-loop / tool-dispatch-diag）
改从 `@daluo/lsp` 拿引擎件、从 core plugin 面拿接线件；产品装配判据（lsp-assembly.test 五条）钉
「配了挂/没配不挂/坏 env warn/探测兜底/探测开关」——搬家后**多验了一层**：MCP 暴露面与 agent 面
同源（这是第 2-6 刀「一处接线」纪律的实证收益：搬家逼出 MCP 漏装 LSP 的存量缺口并当场修掉）。

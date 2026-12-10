# LSP 代码理解 v1（roadmap C3）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio demo LSP server 全绿）**。对照核实：claudecode 默认关 LSP（IDE diagnostics 为主）；sirius 有成熟 9 操作。daluo 取最小可对齐：单 `lsp` 工具 + 4 操作 + Content-Length 分帧自研客户端 + 自带 didOpen 状态（server 无需磁盘监听）。不引重型 SDK、不做 IDE bridge / callHierarchy / workspaceSymbol / server 安装器（防铺壳）。演进（2026-09-09）：**write/edit 后置 diagnostics 注入**并入 tool/result（决策真相可重放）——见「演进」节；lsp 系新增 ~30 用例。

## 决策

1. `lsp/client.ts` LspStdioClient：镜像 mcp/client.ts（spawn + 按 id 配对 + 单写口 + 超时 + close kill），但**分帧 = Content-Length 头 + 定长正文**（LSP，不同于 MCP newline-delimited）。initialize/initialized 握手；通知处理 `textDocument/publishDiagnostics` → onDiagnostics；未结束前缀/超长头也受 `MAX_FRAME_BYTES` 断开（#135）；manager 代次防 late open 发布（#133）。
2. `lsp/tools.ts` `lsp` 工具（演进2 后为 `createLspToolFromManager(manager)`）：单 `lsp` 工具、operation 判别联合、position 入参（path/line/character 1 基 → LSP 0 基）。v1 四操作：
   documentSymbol / goToDefinition / findReferences / hover。**调用前 syncText（读全量文件喂 didOpen/didChange）**——复刻 claudecode LSPTool openFile，server 无需磁盘监听。
3. server 生命周期：按 (路径扩展名匹配的 config) 懒 spawn 一次、会话内复用 handle；无匹配/未配置 → 清晰 error（对齐参考「No LSP server available for file type」）。一次会话每 (语言, config) 一进程。
4. 文本结果格式化（location → `path:line:col`、symbol → 名+行、hover → 内容）。
5. diagnostics 消费能力 v1 就绪（client onDiagnostics）；**write/edit 后置 diagnostics 注入**已做（演进，见下节）——并入 tool/result.output，不是附件注入（更合原则①：诊断=决策真相可重放）。

## 演进：write/edit 后置 diagnostics 注入（2026-09-09）

> 迁出见 `c3-lsp-history.md`。

## Testing / 真用判据

- **真 stdio demo LSP server**（Content-Length 分帧、didOpen 存文、含 BROKEN 推送 publishDiagnostics、符号/hover/definition 返回）真 spawn 验证：分帧握手、didOpen→publishDiagnostics 通知、四操作工具可调、未配置清晰 error。3 用例全绿。
- **真 typescript-language-server 冒烟**：需外部依赖（typescript + typescript-language-server），spec 记为可选（skipIf env）——C3 最小以 demo server 真进程 + 协议忠实为准，产品接真实 server 时以 config 给命令即可跑通（config 结构即 command/extensions）。

## Out of Scope（防铺壳）

- IDE bridge diagnostics（claudecode 默认源，daluo 无 IDE）；callHierarchy/workspaceSymbol；全文符号索引；server 自动安装（sirius gopls auto 属产品负担）；server 每请求 spawn 自动激活（server 库不读 env，宿主自接 assembly）；多 server 常驻预热（read 预热后续）。write/edit 后置诊断 + `lsp` 工具接产品 + 单 manager 本演进已做（见上两节）。

## 演进：配置字段**真的生效** + 诊断**超时/失败要如实标注**（2026-10-14，`G2-60` + `G2-58`）

> 迁出见 `c3-lsp-history.md`。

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

## 演进：正文为合法 JSON 标量的帧不再崩整个 run（2026-11-16，issue #39）

> 迁出见 `c3-lsp-history.md`。

## 演进：旧 child 延迟 exit 不污染重开（#136）

child 的 stdout/stderr/error/exit 回调先校验 `this.child === child`，旧事件忽略；open 清缓冲。

# LSP 代码理解 v1（roadmap C3）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio demo LSP server 3 用例全绿）**。对照核实：claudecode 默认关 LSP（IDE diagnostics 为主）；sirius 有成熟 9 操作。daluo 取最小可对齐：单 `lsp` 工具 + 4 操作 + Content-Length 分帧自研客户端 + 自带 didOpen 状态（server 无需磁盘监听）。不引重型 SDK、不做 IDE bridge / callHierarchy / workspaceSymbol / server 安装器（防铺壳）。

## 决策

1. `lsp/client.ts` LspStdioClient：镜像 mcp/client.ts（spawn + 按 id 配对 + 单写口 + 超时 + close kill），但**分帧 = Content-Length 头 + 定长正文**（LSP，不同于 MCP newline-delimited）。initialize/initialized 握手；通知处理 `textDocument/publishDiagnostics` → onDiagnostics 回调。
2. `lsp/tools.ts` createLspTool(configs)：单 `lsp` 工具、operation 判别联合、position 入参（path/line/character 1 基 → LSP 0 基）。v1 四操作：
   documentSymbol / goToDefinition / findReferences / hover。**调用前 syncText（读全量文件喂 didOpen/didChange）**——复刻 claudecode LSPTool openFile，server 无需磁盘监听。
3. server 生命周期：按 (路径扩展名匹配的 config) 懒 spawn 一次、会话内复用 handle；无匹配/未配置 → 清晰 error（对齐参考「No LSP server available for file type」）。一次会话每 (语言, config) 一进程。
4. 文本结果格式化（location → `path:line:col`、symbol → 名+行、hover → 内容）。
5. diagnostics 消费能力已就绪（client onDiagnostics）；**write/edit 后置 diagnostics 注入**留后续（需接 dispatch 文件工具 + 附件注入，独立小项）。

## Testing / 真用判据

- **真 stdio demo LSP server**（Content-Length 分帧、didOpen 存文、含 BROKEN 推送 publishDiagnostics、符号/hover/definition 返回）真 spawn 验证：分帧握手、didOpen→publishDiagnostics 通知、四操作工具可调、未配置清晰 error。3 用例全绿。
- **真 typescript-language-server 冒烟**：需外部依赖（typescript + typescript-language-server），spec 记为可选（skipIf env）——C3 最小以 demo server 真进程 + 协议忠实为准，产品接真实 server 时以 config 给命令即可跑通（config 结构即 command/extensions）。

## Out of Scope（防铺壳）

- IDE bridge diagnostics（claudecode 默认源，daluo 无 IDE）；callHierarchy/workspaceSymbol；全文符号索引；server 自动安装（sirius gopls auto 属产品负担）；write/edit 后置 diagnostics 附件注入（后续项）；多 server 常驻预热（read 预热后续）。

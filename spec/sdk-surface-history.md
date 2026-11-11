# sdk-surface.md 的演进记录（2026-11 从 `spec/sdk-surface.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：流程资产进策展面（2026-11-10）


**新增 5 个符号**（`api-surface.json` 356 → 361）：`createWorkflowRegistry`、`WorkflowRegistry`、
`WorkflowDefinition`、`WORKFLOW_DEF_MAX`、`WORKFLOW_DEF_NAME_MAX`。

判据①「嵌入 daluo 绕不开的」的补票：项目级流程注册表（`spec/workflow.md` 演进「流程注册表」）
此前只对**模型**可见（`workflow` 工具按 cwd 自动装配），宿主想自己管理流程资产没有编程入口——
只剩「靠模型调工具」「自己拼 `.daluo/workflows.jsonl`（第二份口径、绕过全部校验）」「fork CLI」
三条烂路。SDK 的用途是省掉复杂编程，把确定性编排能力留给模型碰运气说不通。

**形状选择**：只摊 `createWorkflowRegistry({ cwd })` 一个工厂，不摊
`defineWorkflow(file, …)` 那三个裸函数——它们的 `file` 参数是本仓路径约定，摊出去等于让宿主
自己算路径，改一次路径就是 breaking。路径仍是实现细节（`WorkflowRegistry.file` 只读暴露用于排查）。

**执行不进来**：`run()` 会连带背上子代理装配与事件记账，那是产品装配（同本文件
Out of Scope 的「batteries-included 工厂」）。宿主跑流程走会话里的模型或
`daluo run --workflow`。缺口与 cwd 口径的裂缝记在 `spec/workflow.md` 的对应演进节。

**连带改动**：`internal.ts` 里该模块从「只导 `readWorkflowDefinitions`」改成 `export *`
（结构门第③条要求策展面 ⊆ 内部面）；`packages/core/README.md` 补一节用法。

## 演进：因果树进策展面（2026-11-10）


**新增 6 个符号**（`api-surface.json` 361 → 367）：`buildTraceTree`、`TraceTree`、`TraceSpan`、
`TraceSpanKind`、`TraceStatus`、`TraceEvidence`。

起因是一处**发布物裂缝**：`buildTraceTree` 此前只在 `internal.ts`（`export *`），而 `internal`
不进发布物——`scripts/build-sdk.ts` 的 `entryPoints` 只有 `src/index.ts`，dist 里 236 个 `.d.ts`
+ **1 个** `index.js`，`internal` 的运行时代码被 tree-shake 掉；生成的 `dist/package.json`
`exports` 也只登记了 `.` 与 `./package.json`。⇒ `import { buildTraceTree } from '@daluo/core/internal'`
在 npm 包里报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。仓内 monorepo 走源码（cli 就这么用），所以这个问题
在本仓看不见。

**判据①「嵌入 daluo 绕不开的」**：`loadEvents` / `foldSession` / `SessionEvent` 已在策展面，
宿主读事件流做根因分析与会话可视化是明摆的需求（cli `daluo log --tree` 是现成消费者），
缺这一层的话嵌入方只能自己重写上游追踪——第二份口径，且会与 cli 的树分叉。

**为什么不干脆发布 `./internal`**：那等于把整片内部面（367 → 500+ 符号）挂成外部可依赖，
与本文件「internal 无兼容承诺」的定义直接冲突，也废掉收窄的意义。按符号提上来是加法，
发布 internal 是把已有的收窄倒回去。`internal` 保持「本仓各包与测试的实现面」定位不变。

**判据形态**：`packages/core/test/session/trace-tree.test.ts` 加一条**引用相等**断言
（`(await import('../../src/index.ts')).buildTraceTree === buildTraceTree`）——若策展面另起一份
实现或拷贝，这条红。变异：删掉 `index.ts` 里那行 `export { buildTraceTree }` ⇒
`expected undefined to be [Function buildTraceTree]`。

**没进策展面的**：`createWorkflowTool`（workflow 工具工厂）仍只在 `AgentRunner` 内装配。
它的入参是 `subagentTools` + `runSubagent` + `annotate` 三件装配依赖，宿主自建循环拿到工厂也拼不出
可用实例；要用 workflow 就走 `createAgentSession` / `daluo run --workflow`。与「内建工具工厂不公开」
同一条口径（本文件「明确不进策展面的」一节）。

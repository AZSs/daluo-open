# decision-points.md 的演进记录（2026-11 从 `spec/decision-points.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：工具执行生命周期三阶段（2026-09-10，spec/tool-registry.md 批E）


`before/tool` 升级为三阶段 cordis waterfall（对齐 dsh tools/pre-execute·execute·post-execute）：

- **`tools/pre-execute`**（同步）：policy 挂这，返回 `PreExecuteOutcome`——`{allow,input}`（放行可改 input）/`{deny,reason}`/`{ask,question,input?}`（允许后 input 含 cwd/sandbox 注入）/`{complete,output}`（短路带结果，如文件门 dedupe stub）。**替代 `__policyDenied/__policyAsk` 哨兵**（哨兵契约删除）。
- **`tools/execute`**（async around）：innermost = schema 校验 + tool.run；listener 可 around 拦截。
- **`tools/post-execute`**（async around）：innermost = accept 原 output；后置诊断（LSP diag）挂这，检查 `meta.fileAccess.op ∈ {write,edit}` 追加诊断块。**替代 ctx.afterEditDiag 注入**。

`before/request`、`on/error` 不变。waterfall 改值靠 return（非 next 传参），next() 是继续链/短路哨兵。

### 3. 与观察面的二分（2026-10-08，`spec/extension-surface.md`）

本文件管的是扩展面的**执行半边**（可改）；另外半边是**事件的只读观察**（`EventLog.snapshot()` /
`onAppend` / `AgentSession.subscribe` / SSE）—— 两者**是两个不相交的面**，且观察面不得改变任何行为
（总契约见 `spec/extension-surface.md`，`G9-16`）。本文件的所有决策点仍然是**唯一可变缝**：要改执行只能经
`ctx.waterfall`。

# embedding-sdk.md 的演进记录（2026-11 从 `spec/embedding-sdk.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-08（本片）**：`log-ref`（3 符号）+ `EventLog.createInMemory` / `adoptInMemoryLog` +
  `createAgentSession` / `AgentSession.subscribe` 落地；`agent/runner.ts` **零改动**。
  策展面新增 7 个符号（`createAgentSession`、`AgentSession`、`CreateAgentSessionOptions`、
  `SessionRunOptions`、`MEMORY_LOG_PREFIX`、`isMemoryLogRef`、`memoryLogRef`），
  `packages/core/api-surface.json` 快照随之更新。

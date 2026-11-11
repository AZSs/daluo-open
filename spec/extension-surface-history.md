# extension-surface.md 的演进记录（2026-11 从 `spec/extension-surface.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-08（本片）**：`G9-16` 落地 —— 新增 `spec/extension-surface.md`（本文件）；
  `session/event-log.ts` 三处行内改动 + 末尾私有 `deepFreeze`；新判据
  `packages/core/test/session/extension-surface.test.ts`。**策展面 / `api-surface.json` 不变**（无新导出）。
  `spec/embedding-sdk.md` 的 Out of Scope 更正：`G9-16`（以及上一片已落的 `G9-17`）从「不做」改为**指路已落**。

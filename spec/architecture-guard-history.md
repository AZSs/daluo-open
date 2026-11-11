# architecture-guard.md 的演进记录（2026-11 从 `spec/architecture-guard.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-12（本片）**：`G10-04` + `G10-12` 合成一片落地 —— `scripts/architecture-policy.json`
  （层序 + 禁用依赖 + 松动流水）+ `scripts/check-architecture.ts`（P0–P5 + 退出码 0/1/2 + 内建自检
  + 扫描面下限 + 对照 `HEAD` 的棘轮），接进 `npm run check` 的 `check:architecture`。
  **跨包依赖方向**这件事第一次有闸（此前 `spec/no-second-truth.md:166` 明确把它排除在外）。
  **零源码改动**：只新增文件 + `package.json` 一行。判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。

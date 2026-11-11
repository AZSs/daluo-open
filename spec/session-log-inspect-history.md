# session-log-inspect.md 的演进记录（2026-11 从 `spec/session-log-inspect.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-08 ~ 09（本片，落地 `7537e34`）**：`G3-10` + 同源 `P0-28` 落地 —— 反向扫描原语 `readTailEvents`
  （`jsonl.ts`，追加在文件末尾，既有 `file:line` 引用零位移）+ 真消费方 `daluo log`
  （`packages/cli/src/log.ts`，无凭证、`--lines` fail loud）。判据与变异记录见 `TODO-archive/2026-09.md`
  的对应节。

# event-size-limit.md 的演进记录（2026-11 从 `spec/event-size-limit.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-09（本片）**：首落。`G3-34` + 同源 `P0-29` 合并收口 —— `jsonl.ts` 末尾追加
  `DEFAULT_EVENT_MAX_BYTES` / `PAYLOAD_EVENT_MAX_BYTES` / `EVENT_MAX_BYTES_BY_TYPE` / `eventMaxBytes` /
  `EventTooLargeError` / `assertEventSize`（**零位移**：既有 `file:line` 引用全部不动）；
  两个入队面各 **1 行换 1 行**接上（`event-log.ts:127`、`jsonl.ts:139`）；`index.ts:63` **行内加名**导出。
  判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。

# repair-observability.md 的演进记录（2026-11 从 `spec/repair-observability.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-09（本片）**：首落。会话日志的修复动作**第一次留下可查的账**。
  `jsonl.ts` 末尾追加 `RepairNote` / `repairLedgerPathOf` / `recordRepair` / `readRepairs` /
  `repairTornTailRecorded`（**零位移**：`event-log.ts` 只做 2 处**1 行换 1 行**——import 行加名 +
  调用点 `repairTornTail(file)` → `repairTornTailRecorded(file, truncated)`；`jsonl.ts:139/:295/:401`、
  `event-log.ts:79/:92/:151/:169/:179/:194` 全部原样）；`event-log.ts` 的修复调用点**唯一**，
  故 43 处 `EventLog.restore`（含 server 17 处 + `cli/src/usage.ts:39` + `cli/src/ls.ts:69`
  那些 `() => undefined`）**一处修、全局有账**。消费方：`daluo log --repairs` + server 会话列表
  `repaired: true`。判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。
- **2026-10-09（本片，账本上调）**：本片给 `server.ts` 加了 3 行（会话列表的 `repaired` 标志）⇒
  `packages/server/src/server.ts` 撞上 `G10-05` 的巨石 ceiling（4121）。**走闸的正路**：
  `scripts/source-budget.json` 里把该 ceiling 显式上调到 **4124**，并留一条 `notes` 条目说明理由
  （不是静默上调 —— P3 判定当场验过：只把 note 的 `to` 写错就会报 `silent-raise` 并退出码 1）。
  **这是本仓第一次执行「棘轮的合法上调」这条路径**，可作为后续同类改动的样例。

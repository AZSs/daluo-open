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

## 演进：带结尾换行的非法末行也要截断（2026-11-16，issue #33）

`repairTornTail` 旧口径把「文件以换行结尾」当成「没有残行」（`lastNewline === size - 1 ⇒ return`）。
但残行有两副面孔——**不带结尾换行**（典型崩溃残行）与**带结尾换行**（编辑器 / 同步脚本 / 手工
`echo >>` 写出的非法行）。后者此前既不截断、也不写账：该行留在文件里，下一次 append 追在它后面就
变成**中间损坏行**，下一次 `restore` / `daluo ls` / `daluo log` 直接判 `[corrupt]`——会话永久不可读。
真机读数（`daluo run --resume`，同一份种子只差残行结尾）：无换行那条第一次 run 后就修好（9 行 +
`.repairs` 一条账，第二次 run exit 0）；带换行那条第一次 run 也说「已忽略该残行继续」，实际 10 行、
非法行仍在第 4 行，第二次 run exit 4。

- 判据改成「截到那个**不完整事件行的起始字节**」：`loadEventsDetailed` 把残行行号（1-based，含版本头）
  交给 `repairTornTail(file, 残行行号)`，两种残行走同一条修复路径。`残行起始` 在截断前**复核**那一行
  确实非空且 JSON 解析失败——`repairTornTail` 是公开的低层原语，调用方传错行号时不能凭一个数字
  删掉一行合法事件。
- 于是 `repairTornTailRecorded` 的 `droppedBytes > 0` 在这条路上也成立，修复账照写（两种残行都留账）。
- 判据：`event-log-repair.test.ts` 的「末行非法 JSON 但带结尾换行 ⇒ 同样截断 + 留账，后续 append 后
  仍可读」。变异（把 `截到` 退回 `lastNewline + 1`）→ 恰好红这一条，另 4 条照绿。

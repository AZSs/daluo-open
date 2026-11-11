# side-channel-fail-safe.md 的演进记录（2026-11 从 `spec/side-channel-fail-safe.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-11-05（eval harness 搬家，摘一条）**：eval harness 从 `packages/core/src/eval/` 搬到 `scripts/eval/`
  （内核边界收敛：仓级工具）⇒ WRITE_SITES 摘除其 `user-file` 条目。依据：检测器扫描面 = 第一方包 src
  （决策与本片「扫第一方包全部 .ts」的口径一致），搬进 scripts/ 后与其它仓级脚本（如
  record-session-fixture.ts，从未入面）同分类；其「铺不进文件 ⇒ 用例失败」的 fail-loud 由 harness
  判据自己钉（`spec/eval-harness.md`）。防塌陷下限（写盘文件 ≥ 8、四种 role 都出现）不受影响。

- **2026-10-10（本片）**：首落。「旁路写失败该怎样」从**三种写法并存（且两种是错的）**变成
  「**一条 seam + 一张分类表 + 每次 `npm test` 都跑的守卫**」。
  变异验证 10 条全部真红（`.scratch/g3-32-2026-10-10/mutation-run.txt` + kill matrix）。
  **其中 M3（把 `SIDE_CHANNEL_WARN_MARK` 换成 `'[sidechannel]'`）首版存活** —— 因为 seam 那两条判据
  用**导入的常量**断言，常量一改判据跟着变（**自指**）。按纪律补了**缺的那一格**（判据 5：钉**字面量**），
  重跑即红，**没有改判据去迁就变异**。这条是「把口径写成常量」类判据的通用陷阱。
  修掉两处真问题：
  ① `recordRepair` 的抛会打崩 `EventLog.restore`（旁路害主流程）；② `tool-result-budget` 的
  两处落盘 + 一处 mkdir 降级**静默**（兜底对了，但使用者不知道）。基线 **11 调用点 / 9 文件**。
  同源三条一并收口：`G3-32` + `G8-24` **勾选**（各自 +1 ⇒ 已完成 +2）、`P0-27`（合集第③条）
  **只加注记、不勾选**（口径不变）。判断记录见 `TODO-archive/2026-09.md` 对应节。

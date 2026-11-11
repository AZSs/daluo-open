# doctor.md 的演进记录（2026-11 从 `spec/doctor.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- 加**新检查项**：往 `collectChecks` 里加一行、并在本文件决策 2 表里表态；`fail` 语义要能被
  「违规样本 ⇒ 变红」证明（同片 kill matrix 的 M5/M6/M10/M12 是范例）。
- **2026-10-23 第 ⑧ 项 `optional-deps`（GitHub issue #10 第一步）**：`node-pty` /
  `@trycua/cua-driver` 改成 `optionalDependencies` 之后，「它们不在」成了**正常形态而不是故障**，
  于是 `doctor` 必须能把它说出来（否则用户只知道 PTY 面板变丑了，不知道是自己瘦安装的结果）。
  三条口径：
  ①**名字从 manifest 的 `optionalDependencies` 读**，不另立清单——判据要证明的正是「清单来源接对了」
  （`检查可选依赖({ 探: () => true })` 这一条真读清单、只假探测）；与
  `scripts/check-module-hygiene.ts` 的 P5 同源（那边管「必须在 optional」，这边问「这台机器在不在」）。
  ②**探测两条通道**：`require.resolve` + `import.meta.resolve`——`@trycua/cua-driver` 的 `exports`
  没有 `require` 条件，只走第一条会**假红**（第一次跑就是这么报错的）。
  ③**不许假绿**：读不到包清单（`名: null`）时说「无从判断」而不是「都在」；空清单时如实说
  「没有可选依赖」。判据三条各自变异验过（抹掉任一分支 ⇒ 对应用例红）。
- 加**新真相日志**：`JSONL_LOGS` 注册表加条目 ⇒ 决策 3 的覆盖守卫会**当场要求** `doctor` 补落点行。
- 若将来 `server` 要一个只读状态端点：把 `collectChecks` / `collectLogLocations` 的**数据层**抠成纯函数复用，
  **别再写第二份检查逻辑**（本仓「同一语义只有一张表」）。

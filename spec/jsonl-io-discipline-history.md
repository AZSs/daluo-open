# jsonl-io-discipline.md 的演进记录（2026-11 从 `spec/jsonl-io-discipline.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-11-01（Windows：回滚从「静默失败」变「必定落地」）**：`handle.truncate` 在 win32 上对**以追加模式
  （`'a'` / `'a+'`）打开的句柄**报 `EPERM`（探针实测：`a handle → EPERM`、`a+ handle → EPERM`、
  `a path → equal true`），而决策 5 的「回滚失败不吞原始写错误」让这个失败**被吞掉** ⇒ 写失败后残留半行，
  下次读日志会被当 torn tail 隔离。修法：回滚抽成 `session/storage/rollback.ts` 的
  `truncateForRollback(file, size, handle)` —— 先试句柄 `truncate`，失败退回**按路径** `truncate`
  （Windows 上实测可成，POSIX 行为不变），两条都失败才放弃；`jsonl.ts` 与 `log-io.ts` 同走这一处。
  **边界**：`repairTornTail`（`'r+'`）在 win32 上句柄 truncate 可用，未改。

- **2026-10-14（新建文件的权限位：同一种数据两条口径）**：`openForAppend` 用 `open(file,'a+')` ⇒ 新建时按
  `0o666 & ~umask`（通常 **0644**）落盘，而**同一个仓**里 `storage/atomic-file.ts:73` 与
  `session/writer-lock.ts:32` 早就是 `0o600` —— 于是**会话日志（真相）与旁路账本 `.repairs` 可被同机其它用户读**，
  一起落盘的原子文件却不行。修法：`openForAppend` 两处都带 `0o600`（`const FILE_MODE = 0o600`），
  一处覆盖所有走它的写入（会话日志 / 修复账本 / 旁路）。**边界（如实记）**：mode **只在建文件那一刻生效**
  —— 修复前写成 0644 的老日志**不追溯 chmod**（不静默改用户已有文件）。判据 +1（新建即 0600，**先红**）。

- **2026-10-12（本片，`G3-30` 余两件 + `G3-09`）**：`spec/jsonl-io-discipline.md`（新）。
  修 `log-io.ts` 的两次 write（决策 1）+ 版本头收成单一来源（决策 2）+ 失败必 close（决策 3）+
  落 `JSONL_LOGS` 注册表与双向穷尽守卫（决策 4）；`G3-09` 的「回滚」「容忍边界」由新增判据钉住（决策 5）。
  **先红读数**：`EXIT=1` / `Test Files 2 failed (2)` / `Tests 9 failed | 15 passed (24)` ——
  其中 **4 条**是本片真缺口（记忆侧 2 次 write ×2 + 句柄漏关 ×2），另 **5 条**来自尚为空的 `JSONL_LOGS` 桩
  （双向穷尽 / 逐条表态 / 防塌陷自证 / 条目保真 / 检测器负例）；**决策 5 的三条性质本就成立、无先红，
  红由变异证**（`G9-10` 先例：交付说明里必须点明）。判据实测 **24 条**（文件 1 17 + 文件 2 7）、
  变异 **10/10 真红**（kill matrix：每条至少打红一条判据、零存活）。

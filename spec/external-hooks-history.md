# external-hooks.md 的演进记录（2026-11 从 `spec/external-hooks.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-11-01（Windows：`/bin/sh` 是 POSIX 常量，不是可移植路径）**：`spawn('/bin/sh', ['-c', 命令])` 在
  Windows 上必然 `ENOENT`（探针：`error spawn /bin/sh ENOENT`、`close -4058`）⇒ hook 配置**永远不生效**。
  修：`packages/core/src/hooks/external.ts` 的 `hookShell()`——win32 走 PATH 上的 `sh`（Git for Windows / MSYS
  提供），POSIX 恒 `/bin/sh`（逐字不变）；超时杀进程时 win32 走 `taskkill /T /F` 杀掉整棵子树（POSIX 仍
  `SIGKILL`），否则孤儿 `sleep` 占着管道、「到点返回」落不了地。**边界（如实记）**：只有 WSL、没有
  MSYS/Git Bash 的机器仍跑不了——那不是本仓能补的，记在 `spec/test-blind-spots.md` 的「POSIX 终端与 PTY」盲区。

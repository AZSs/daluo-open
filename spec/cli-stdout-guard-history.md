# cli-stdout-guard.md 的演进记录（2026-11 从 `spec/cli-stdout-guard.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


### 2026-10-08：`G9-06` 非交互 NDJSON 输出卫生守卫

**问题**：`G9-02` 之后 stdout 的「只有 JSON」是**约定**而非**性质**——它依赖"这个进程里没有别的代码写
stdout"，而这不受 `run.ts` 控制。实测：自家写入点只有两处且都是 JSON、`core`/`server` 里 `console.log`
**0 命中** ⇒ 脏行**只可能来自外部**（依赖库 / 插件 / 未来的遗漏）。

**做法**：新增 `packages/cli/src/stdout-guard.ts`（纯面 + 安装面）：① `installStdoutGuard({stdout, stderr})`
把 `process.stdout.write` 换成「按 `\n` 缓冲 → 逐行判定 → JSON 对象透传 / 其余转 stderr 并打 `[stdout-guard]`」，
返回 `{ flush, uninstall }`；② `run.ts` 在 `structured` 档安装（`isStructuredFormat` 判定处）、`finally` 卸载。
判据分两层：单测打真实现（真流），e2e 用真子进程 + `NODE_OPTIONS` 预载的噪声 fixture 打"真的改了 stdout 的路由"，
并配 `text` 档**阴性对照**。

**不动的东西**：`text` 档逐字不变；stderr 不碰；`G9-02` 的「流 ≡ 日志」不变式照旧（JSON 行走透传分支，
**逐字**，含 `$sha256`）——e2e 里那条 `toEqual` 断言继续守着它。

**边界如实记**：见 §边界 8 条。其中两条是"知道有代价但选择接受"：`trust`/凭证引导那一小段不在射程（§边界 3）、
`Buffer` 切裂多字节时可能误判（§边界 2）。

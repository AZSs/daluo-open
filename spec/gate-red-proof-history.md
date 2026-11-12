# gate-red-proof.md 的演进记录（2026-11 从 `spec/gate-red-proof.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进（倒序：新的在上）


> 本节的「注册表 N → M 条 / 下限同步 N → M」**不是全量流水**——中间还有若干次同步只在各自批次的
> `spec/agent-parity-roadmap.md` 里留痕。**当前条数与下限一律以 `scripts/gate-registry.ts` /
> `check-gates.ts:MIN_注册表` 为准**（2026-10-21 时：注册表 14 条、下限 14）。本节此前有两个同名
> `## 演进` 标题、且新旧顺序颠倒，已合并为一个倒序节。

- **2026-11-11：注册表 13 → 14 条**（`check:web-endpoints` 退役后回到 13，本次再抬到 14；新增
  `scripts/check-spec-symbols.ts`，`check:spec-symbols`，治「spec 文档与代码漂移」）。判据：
  `spec/*.md` 与 `CLAUDE.md` 里，**同一行既点了本仓真实存在的源码文件、又点了某个形状独特的
  符号**时，该符号必须在代码里真的存在（词表含 `packages/*/src`、`packages/*/test`、`scripts`、
  仓根配置文件）。夹具 = `MIN_受检行` 行合法点名（`inspectVerification` 真在
  `packages/core/src/index.ts`）；注入违规 = 一行改了名的符号。**注册表下限同步 13 → 14**。
  > 受检面是**实测调出来的**，不是拍的：全库符号存在性 619 条误报、近似匹配 10 条、段落级 83 条，
  > 行级（行内必须有真路径）598 受检行 1 条而最终 0 条 ⇒ 只取行级（合进 master 后实测 695 行、0 违规）。
  > 局限如实记在脚本头注释：判不了「符号存在但描述与实现不符」，也判不了「这一行没点文件路径」的漂。
  > 同批次还改了写作规约（`CLAUDE.md`「枚举/清单不复述」）：扩展名表、验证命令模式表这类常量
  > spec 只点符号名（`DOC_EXTENSIONS` / `DEFAULT_VERIFY_PATTERNS`），清单以代码为准——那半边是
  > **清单型漂移**，本闸管不了，只能靠规约。

- **2026-10-21：注册表 13 → 14 条**（新增 `scripts/check-tool-definitions.ts`，`check:tool-defs`，
  `spec/tool-registry.md` 的「工具定义的字节稳定」演进节）。**工具定义静态闸**：`description`
  （工具级与参数级）里一旦掺进 `process.cwd()` / `Date.now()` / `os.homedir()` 之类环境量，
  每个新会话的第一次请求都会带着不同的工具定义 ⇒ 前缀缓存从第一个 token 起就废。
  夹具 = 工具目录里 `MIN_描述节点` 个合法 `description`（只插模块常量）；注入违规 = 多一条
  `` `当前目录 ${process.cwd()}` ``。`check-gates.ts` 的**注册表下限同步 13 → 14**。
  > 这条闸是从一次**自我否决**里长出来的：起初写成判据（装配两次比对定义），而 `daluoTools` 是
  > **模块级单例** ⇒ 指纹恒等、判据结构上永远绿（实测：把描述改成 `process.cwd() + …` 照样过）。
  > 动态量只可能在**加载期**产生，所以只能静态判。

- **2026-10-21：注册表 12 → 13 条**（新增 `scripts/check-entry-commands.ts`，`check:entries`，
  `spec/tech-stack.md` 的 `G2-56` 演进节）。**入口命令闸**：`tsc` 的唯一入口是
  `npm run typecheck`（→ `scripts/typecheck.ts`：共享 buildinfo + 跨进程锁），而 `CLAUDE.md`
  这个**第一读物**写的却是 `npx tsc --noEmit`（照着敲就绕过锁，且不带增量 ⇒ 每次全量）。
  夹具 = 一份合法 `CLAUDE.md`（命令片段撑过下限）+ `package.json` 接线 + 合法入口脚本；
  注入违规 = 文档里写回 `npx tsc --noEmit`。`check-gates.ts` 的**注册表下限同步 12 → 13**。
  > 该闸第一版**自己假绿过一次**：`查接线` 用 `脚本源.includes('带锁运行')`，变异「把调用点
  > 改掉、注释里留着这个词」照样绿。现改为认语法（真 `CallExpression` + 真 `StringLiteral`），
  > 并把「只出现在注释里」写成永久判据（`entry-commands-gate.test.ts`）。

- **2026-10-14（第三批）：注册表 8 → 9 条**（新增 `scripts/check-module-hygiene.ts`，`spec/module-hygiene.md`）。
  模块卫生闸（`G10-09` 的**自写半边**）按同一规矩入册：夹具 = 6 个假包（每个 `exports` 指过去的
  `src/index.ts` + 34 个 test 填充件，撑过 `6 包 / 200 文件` 的下限；**合法侧必须零违规**——
  它是「零误报是能进 check 的前提」那条的现场证明），注入违规 = `packages/a/src/index.ts` 里
  `import '幽灵包'`（幽灵依赖 ⇒ P1）。`check-gates.ts` 的**注册表下限同步 8 → 9**。
  > 该闸夹具**上线当天就抓到两处真问题**（cli 的 `@daluo/server` 未声明、core 的 `@daluo/cosmokit` 是僵尸），
  > 见 `spec/module-hygiene.md`。
- 加新闸：在 `scripts/` 加文件、在 `check` 链加一条 `check:<x>`、在注册表加一条**带能真红的 `造夹具`**
  ⇒ 三向穷尽当场逼齐，G2 当场真跑一遍。**漏任一步都过不去。**
- 若将来某个闸的受检面变成「无法在临时目录里铺出来」（例如依赖真实 git 历史），
  正解是在注册表里为它**单独声明**一个可跑的构造器（比如先 `git init` + 造两个 commit），
  而**不是**给守卫加一个「跳过它」的口子。

### 更早两批（第二批 / 第一批）

- **2026-10-13（第二批）：注册表 7 → 8 条**（新增 `scripts/check-blind-spots.ts`，`spec/test-blind-spots.md`）。
  测试盲区闸（`G10-19` / `G10-20`）按同一规矩入册：自带**夹具构造器**（撑满 `200` 测试文件下限 +
  把登记表认领的**每种条件跳过形态**铺进真源码、每种铺两遍以过 `20` 个跳过点的下限 + 每条登记的落点文件；
  注入违规 = 多写一个**没登记**的跳过形态 `!hasDocker()`），并已被 **G2** 覆盖
  （违规样本 ⇒ `1`、合法样本 ⇒ `0`）。`check-gates.ts` 的**注册表下限同步 7 → 8**。
- **2026-10-13：注册表 6 → 7 条**（新增 `scripts/check-config.ts`，`spec/config-guard.md`）。
  配置合法性闸按本文的规矩入册：自带**夹具构造器**（撑满 200 源文件下限 + 铺 40 个旋钮的读取点 + 每个旋钮的落点文件；
  注入违规 = 多写一个**没登记**的旋钮），并已被 `check:gates` 的 **G2「逐闸真跑红」**覆盖
  （违规样本 ⇒ `1`、合法样本 ⇒ `0`）。`check-gates.ts` 的**注册表下限同步 6 → 7**。
  > 本文上半部分「6 个闸」是**当时那一版的事实**，不改写；当前条数以 `scripts/gate-registry.ts` 为准。

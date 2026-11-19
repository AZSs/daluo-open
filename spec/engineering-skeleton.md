# 大罗工程基座（engineering skeleton）

> 决定 daluo 从空仓到「能写核心」的工程组织。source：wayfinder 地图 `.scratch/daluo-skeleton/` 的 ticket 01–05（sirius / sirius-base 只读对照研究见 `research/01-predecessor-skeleton-compare.md`）。

## 决策

1. **npm workspaces monorepo，全收 `packages/*`**。
   - cordis/cosmokit fork 移入 `packages/cordis/`、`packages/cosmokit/`，改名 `@daluo/cordis` / `@daluo/cosmokit`；核心为 `packages/core`（`@daluo/core`）。
   - 根 `package.json` = 私有协调壳（`@daluo/daluo`，`workspaces: ["packages/*"]`），scripts 委托。
   - 依赖解析：fork 之间用版本号匹配（npm 不解析 `workspace:*` 写法）→ `@daluo/cosmokit: 0.1.0`；cordis 删除不 fork 的 `cordis-plugin-include` / `cordis-plugin-loader` peerDeps；`@standard-schema/spec` 为唯一 npm 真包依赖。
   - 源码直跑：`exports` 指向 `./src/index.ts`，不预构建 lib（tech-stack 定案）。
   - 依据：sirius-base（单包 + spec 纪律，本仓最贴参考）与 sirius（bun+14 包，被技术栈否定）的组织教训；「fork 独立成包」无前代先例，取 monorepo 一管到底的最小复杂度。

2. **tsconfig：单一严格 base + vendor 逐文件 `@ts-nocheck`**（sirius 路线）。
   - 根 `tsconfig.base.json`：`strict + noUncheckedIndexedAccess + verbatimModuleSyntax + moduleResolution: bundler + allowImportingTsExtensions + noEmit`。
   - fork 源码 15 文件（cordis 9 + cosmokit 6）顶部 `// @ts-nocheck`，仍留在根 include 集内。
   - 类型契约：用方（core）以 `declare module '@daluo/cordis' { interface Events {...} }` augmentation 补事件/ctx 类型——研究确认这是 cordis DI 骨架绕不开的接缝。
   - 依据：sirius 逐文件 @ts-nocheck + smoke 兜底已验证；sirius-base 的 npm include 隔离路在此不适用（fork 已独立成源码包）。`npx tsc --noEmit` 0 错误适用范围 = 全仓。

3. **纪律 hook：husky pre-commit**（只拦 commit，防前代「声明无强制」）。
   - pre-commit 内容 = 根 `npm run check` = `tsc --noEmit && vitest run`，全绿才放行。
   - check 最小化：**不写 completeness 子串扫描**——研究铁训：朴素 marker（stub/TODO）误报会退化成人人绕过（sirius-base HEAD 即 FAIL 照提）。
   - 依据：sirius 只有 pre-push 且 CI 全 `if:false` 禁用、sirius-base 无任何 hook——两代都缺 commit 级强制；CLAUDE.md 明令 pre-commit 强制。

4. **spec 同步纪律（skeleton 阶段）**：改架构先落 `spec/` + 同 commit 同步；TODO.md 每完成一项更新。机器校验后置到能力 spec（SessionEvent 阶段用「契约 zod 被代码引用」做天然同步，不靠行数标注——研究铁证：complete-gap 手工估算全面失真）。

## 遗留（不在本 spec 范围）

- 事件契约 `SessionEvent`、fold、steps 调度器、JSONL 持久化 → 下一张 map / spec+tdd 阶段。
- lint/format（oxlint / biome）入骨架 → 未定，待能力开发前再定。

---

## `G10-16` 发布工程化（release / changelog / version / publish 脚本）——**裁定：延迟到首次发布**（2026-10-14 第 124 批）

今天的 `package.json` 有 `build` / `verify:install` / `build:sdk` / `verify:sdk` / `api:surface`，
**没有** `release` / `changelog` / `version` / `publish` 这一组。**为什么不现在补**：发布脚本的价值在
**真发布的那一刻**才成立（它要绑 tag、跑一次干净安装、生成 changelog、上传包），而本仓**还没有首次发布**
—— 先写一套没人跑的发布流水线，正是本仓反复拒绝的「空壳」。**触发条件**：首次发布（npm 包 / 安装包 /
镜像任一）⇒ 那时按「**先跑通一次手工发布，再把那次步骤固化成脚本**」的顺序做（并把 `.gitignore`/`files`
白名单、版本号来源、发布前必跑 `npm run check` 三条一起定）。



## 演进：装包验收的 `--smoke`（若存对比吸收 `P0-9`，2026-11-19）

`verify-install.ts` 此前只证明「包能装、bin 能 `ls`」；它证明不了**装出来的东西能跑完一轮会话**。
若存把「测已安装的 wheel」做成默认（`RuoCun docs/development.md:23-30`）；本仓对应物补在验收链上：

- `scripts/verify-install.ts --smoke` 在真装之后加三件：① `--version` 与 tarball manifest 版本一致
  （防「装的是别的版本」）；② `doctor` 在**隔离 HOME** 下退出 0（只读、无需凭证）；③ 一条**脚本化会话**
  ——真 CLI + `packages/cli/test/fixtures/mock-llm.mjs`（独立进程，`execFileSync` 会阻塞本进程事件循环）
  + 真落盘：断言回复非空、会话日志含 `message/user` / `message/assistant`。
- `npm run verify:install` 传 `--smoke`，`release:verify` 已串它 ⇒ **发布前必跑**。
- 为什么**不**进 `npm run check`：冒烟要联网 `npm pack` + 装依赖（几十秒，且依赖 registry 可用性）。
  「链还在」用 `packages/core/test/scripts/release-verify-chain.test.ts` 每次提交判（`verify:install` 含
  `--smoke`、三件冒烟没被删）；「真能跑」由 `release:verify` 判。两层分工，与「真实冒烟与提交分离」同口径。

## 演进：工程命令的用户配置隔离（**合成 HOME**，`P1-m`，2026-11-19）

**缺陷对象**：工程命令（装包验收、真模型评测）会启动**真正的产品**，而产品会往用户的配置目录写东西
（`daluo run --trust` 追加 `trustedDirs`、全局记忆、设置……）。在开发者机器上跑一次验收就改动
`~/.config/daluo` 是不可接受的副作用：`run-evals --real` 此前还会去读真实 `~/.config/daluo/config.json`
（评测的输入面混进了本机状态），本机实测 `trustedDirs` 攒到 200+ 条全是跑完就删的临时目录。
若存的做法：每条工程命令都在**合成 HOME**（含 `USERPROFILE`/`APPDATA`/`TEMP`）里跑。

**做法**：
- `scripts/npm-run.ts` 增 `engineeringEnv({home?})`：在 `cleanEnv()`（净化 `NODE_OPTIONS`/`NODE_PATH` 等）
  之上，把 `HOME` / `USERPROFILE` / `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` /
  `XDG_STATE_HOME` / `TMPDIR`·`TEMP`·`TMP` **全部指向新建临时根**（TMP 目录真的建出来）；
  **不改 `process.env`**，返回一份新对象由调用方显式传给子进程。
- `verify-install.ts` 的装包冒烟用它（`engineeringEnv({home})`），与「先删宿主所有 `DALUO_*`」叠加。
- 评测本地执行器的 `隔离用户配置` 从「只设 `XDG_CONFIG_HOME`」升级为**完整合成 HOME**：`daluo run`
  写 HOME 下其它面（TMP/local/state）也落不到真实用户目录；凭证仍**只读复制**真实 `config.json`
  进合成目录（评测要能复用用户已配 provider），**写回永远在合成目录、跑完整棵删掉**。
- `--real` 的前置判定保持「env 三键齐 **或** 真实 config 存在」：因此删掉真实配置后，只要
  `DALUO_LLM_BASE_URL/_API_KEY/_MODEL` 在 env 里，`--real` 照样跑得起来。

**边界（如实记）**：①`engineeringEnv` 只描述环境，不决定哪些命令用它——`npm install` 这类**构建**
命令仍走 `cleanEnv()`（要复用用户 npm 缓存，合成 HOME 会让缓存每次重建）；②合成 HOME 是**每命令一次**
的临时目录（卸载/退出即弃），不承诺跨命令持久；③真实配置被**读**（只读复制）这件事仍在——它是
评测的输入（复用 provider 配置），只是**永不写回**。

**判据**（`test/scripts/engineering-env.test.ts` 3 例）：`engineeringEnv` 的 HOME/XDG/TMP 全在临时根
且不动 `process.env`；用它跑子进程写配置 ⇒ 落在合成目录、**真实 `~/.config/daluo` 的 mtime/存在性不变**；
评测本地执行器的 `隔离用户配置` 给完整合成 HOME、`清()` 删掉整棵树。

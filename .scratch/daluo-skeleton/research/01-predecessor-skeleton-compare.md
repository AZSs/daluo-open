# 01 · 前代工程骨架对照（sirius vs sirius-base）— 事实报告

> 只读研究，未改动两个前代项目的任何文件。
> 研究时间：2026-09-07。仓库状态：sirius HEAD 为去 opencode 化 Phase G 后（912 commits，master）；sirius-base HEAD `804a851`（430 commits，master，工作树仅 .DS_Store 脏）。
> 本报告只列**事实**（含来源文件路径），不下「daluo 该怎么做」的结论。结论性输入统一收在文末「对 daluo 决策的输入要点」。

---

## 0. 两个项目的一次性画像

| | sirius（主仓） | sirius-base |
|---|---|---|
| 定位 | 重产品：AI 编程助手 + SDK + UI/desktop/TUI | 自研基座：Agent 内核（event-sourced + 决策点 + 声明式编排） |
| 包管理 | bun（`packageManager: bun@1.3.11`） | npm workspaces（根 scripts 全用 `npm run`）；但仓库内同时存在 `bun.lock` 与 `package-lock.json` 两个锁文件 |
| workspace 成员 | `packages/*`（14 包：app/core/desktop/identity/opencode/plugin/script/sdk/shared/sirius/truth-store/ui/vscode-extension）；根又重复列出 `packages/sdk` | `packages/*`（单包 `packages/sdk` → `@sirius/sdk`） |
| 根仓库规模 | 912 commits | 430 commits |
| monorepo 工具 | bun workspaces + turbo（turbo 任务与本地脚本并存）；CI 曾用 `bun turbo test`（现已禁用） | 纯 npm workspaces，无 turbo、无 lerna |
| 纪律 hook | husky（仅 pre-push）；CI workflows 全部 `if: false` 禁用 | **无任何 git hook**；无 .github CI |
| spec 位置 | `specs/`（186 个平铺 md，历史决策档案） | `spec/`（72 个平铺 md，原则/ADR/差距清单/refactor 分项） |

来源：`sirius/package.json`、`sirius-base/package.json`、`sirius/turbo.json`、两仓库 `git log`、两仓库根目录 `ls`。

---

## 1. repo 组织：workspaces 成员与 vendor/fork 的引用方式

### 1.1 sirius（主仓）：vendor Cordis = 源码内嵌进 sdk 包，包自引用消费
- Cordis 的 fork 代码以**源码形式直接放在 `@sirius/sdk` 包内**：`sirius/packages/sdk/src/engine/cordis/`（9 个 cordis 文件：context/events/fiber/logger/registry/service/utils/reflect/index）+ 子目录 `cosmokit/`（6 个文件：array/string/types/misc/time/index）。（来源：`sirius/packages/sdk/src/engine/cordis/` 目录清单，`sirius/TODO.md`「Step 1 ✅（vendor Cordis，提交 4aed77e2）:cordis 核心 9 文件 + cosmokit 6 文件 → packages/sdk/src/engine/cordis/」）
- sdk 的 `exports` 把 fork 暴露为包子路径：`"./engine/cordis": "./src/engine/cordis/index.ts"`、`"./engine/cordis/*": "./src/engine/cordis/*.ts"`。（来源：`sirius/packages/sdk/package.json` exports）
- 产品层与 sdk 内部**通过 package self-reference 消费**：`import type { Context } from "@sirius/sdk/engine/cordis/context"`。（来源：`sirius/packages/sdk/src/engine/plugin/capability.ts:39`）
- fork 内部文件互相用**相对路径 + `.ts` 扩展名** import：`import { Context } from './context.ts'`。（来源：`sirius/packages/sdk/src/engine/cordis/registry.ts` 头）
- 全仓无 `@deepseek-ai/cordis` npm 依赖（grep 各 `packages/*/package.json` 无命中），即 sirius 不装 npm 版 cordis，只用自己的 vendor 源码。（来源：`sirius/packages/*/package.json`）
- 双 DI 并存是**显式设计**：sirius 核心异步/服务层用 Effect-TS，装配/事件/生命周期用 vendor Cordis；TODO 原文「Step 2 ✅…Cordis 管装配/事件/生命周期、Effect 管异步/资源/服务实现」。（来源：`sirius/TODO.md` 2026-08-13 插件化改造 Step 2）

### 1.2 sirius-base：npm 包 cordis，但渗透成结构依赖
- Cordis 以 **npm 依赖**形式声明：`"@deepseek-ai/cordis": "^4.0.1"`（另 `cordis-plugin-include`、`cordis-plugin-loader`）。（来源：`sirius-base/packages/sdk/package.json` dependencies）
- 源码 205 处 import `@deepseek-ai/cordis`，**遍布 38+ 个 src 顶层模块**（tool 16、session 11、preset 8、extension 7、agent 6…），是横切整个代码库的结构依赖而非局部使用。（来源：`grep -rln "@deepseek-ai/cordis" sirius-base/packages/sdk/src` 统计）
- 关键渗透证据：用方直接 `declare module "@deepseek-ai/cordis"` 做 **module augmentation**，往 npm 包的 `Context`/`Events` 接口塞 base 自己的服务键，至少 6 处（llm/runtime.ts:37、context/session-reference.ts:304、extension/types.ts:141、extension/inspect-registry.ts:51 等）。（来源：上述各文件路径）
- sirius-base 也有一小块**自研 vendor**（非 cordis）：`src/vendor/scope/`（index 207 + store 276 行），对齐 dsh 的 scope 概念，同样 import `@deepseek-ai/cordis`。（来源：`sirius-base/packages/sdk/src/vendor/scope/`）
- 单包内模块组织 = 平铺子目录：src 下 50 个左右顶层目录（event/loop/llm/storage/…每能力一目录），单包 `@sirius/sdk` exports `.`/`./cli` 指向源码 `.ts`。（来源：`sirius-base/packages/sdk/package.json` exports、`src/` 目录清单）

---

## 2. tsconfig 体系：核心严格度 vs fork/vendor 宽松源码

### 2.1 sirius（主仓）：每包一份 tsconfig，vendor 用「逐文件 `@ts-nocheck`」豁免，产品包可关 noUncheckedIndexedAccess
- 根 `tsconfig.json` 只 `extends @tsconfig/bun/tsconfig.json` 且空 compilerOptions，不含任何源码（纯壳）。（来源：`sirius/tsconfig.json`）
- 各包自持 tsconfig，基座不同：`@tsconfig/bun`（moduleResolution bundler、strict、noUncheckedIndexedAccess、allowImportingTsExtensions、skipLibCheck）或 `@tsconfig/node22`（module nodenext、moduleResolution node16、strict、skipLibCheck；**无 noUncheckedIndexedAccess**）。（来源：`sirius/node_modules/@tsconfig/bun/tsconfig.json`、`sirius/packages/plugin/node_modules/@tsconfig/node22/tsconfig.json`）
- **严格度在包间不一致**：
  - `packages/sdk/tsconfig.json` extends node22，module/moduleResolution=nodenext，declaration，lib es2022+dom；（来源：`sirius/packages/sdk/tsconfig.json`）
  - `packages/sirius/tsconfig.json` extends bun 后**显式 `"noUncheckedIndexedAccess": false`** 关掉索引访问检查，lib 含 DOM/JSX preserve；（来源：`sirius/packages/sirius/tsconfig.json`）
  - `packages/shared/tsconfig.json` 同样显式 `noUncheckedIndexedAccess: false`；（来源：`sirius/packages/shared/tsconfig.json`）
  - core/app 目录**无 tsconfig.json**。
- **vendor 宽松源码处理 = 逐文件顶部 `@ts-nocheck`，不是单独宽松 tsconfig、不是目录隔离**：fork 全部 15 个 `.ts` 文件第一行都是 `// @ts-nocheck  // vendor cordis: sirius 严格 tsconfig 下豁免,运行时经 smoke 验证`；此外 `packages/sdk/src/engine/plugin/tools.ts` 也 `@ts-nocheck`（全仓 sdk 内 16 个 @ts-nocheck 文件，2 个 @ts-ignore 文件）。vendor 文件仍留在 `include: ["src"]` 的编译集内，只是被逐文件关闭检查。（来源：`sirius/packages/sdk/src/engine/cordis/*.ts` 首行、`grep -rln "@ts-nocheck" sirius/packages/sdk/src`）
- **@ts-nocheck 后类型契约由「类型化事件增强」在严格文件中补回**：用方在严格文件里写 `declare module "@sirius/sdk/engine/cordis/events"` / `'context'`，靠 package self-reference 合并声明，使 import 方拿到非 any 的事件名与 `ctx.<key>` 类型；sirius TODO 记录了此坑（`export type {A as B}` 不建局部绑定会 Cannot find name）。（来源：`sirius/packages/sdk/src/engine/plugin/tools.ts:71-83`、`sirius/packages/sdk/src/engine/plugin/augment.ts`、`sirius/TODO.md` Step 2）
- vendor 兜底验证 = smoke 测试：`packages/sdk/test/engine/plugin/cordis-smoke.test.ts`（TODO 记「运行时经 smoke 验证」；Step 1 记 6 用例全绿）。（来源：`sirius/TODO.md` Step 1、文件存在性）

### 2.2 sirius-base：单根 tsconfig 覆盖 sdk，严格但作用域窄
- 只有**一个根 tsconfig**，无各包/各目录变体：target/module/moduleResolution=ESNext/**bundler**，`strict: true`、`noUncheckedIndexedAccess: true`、`verbatimModuleSyntax`、`allowImportingTsExtensions`、`noEmit`、`types: ["node"]`；`include` 仅 `packages/sdk/src` + `packages/sdk/test`。（来源：`sirius-base/tsconfig.json`）
- 因此 sirius-base 的严格 tsconfig **天然不含 node_modules**，npm 版 cordis 的 `.d.ts`（`lib/types/index.d.ts`）走 `skipLibCheck` 语义不参与检查——宽松来源靠「不 include」实现（非豁免、非收严）。
- 核心代码必须严格通过：`noUncheckedIndexedAccess` 在整个 sdk src/test 上开着，无包级放松。全仓未见 `@ts-nocheck`（抽查 cordis 相关无；sirius-base 核心源码不使用 @ts-nocheck 豁免手段）。（来源：`sirius-base/tsconfig.json`、`grep` 抽样）
- sdk 无自己的 tsconfig.json（根 tsconfig 是唯一类型检查入口）。（来源：`sirius-base/packages/sdk/` 目录清单）

---

## 3. 依赖与构建：fork 以预构建 lib 还是源码直跑被引用

### 3.1 sirius
- **本地开发 = bun 源码直跑**：sdk exports 与 dev 入口都指向 `src/**/*.ts`（bun 直接执行 TS）；产品 `dev`: `bun run --conditions=browser ./src/index.ts`。（来源：`sirius/packages/sirius/package.json` scripts.dev、`sirius/package.json` scripts.dev）
- **发布 = 预构建 dist**：sdk `build`: `bun ./script/build.ts`，`files: ["dist"]`；（来源：`sirius/packages/sdk/package.json`）plugin/truth-store `build`: `tsc`（出 d.ts + js）。本地类型检查仍针对 src 源码（`tsgo --noEmit`），不是检查 dist。
- moduleResolution 双轨：bundler（@tsconfig/bun 包）与 nodenext（@tsconfig/node22 包）并存，取决于包基座。（来源：2.1 的 tsconfig 来源）
- 依赖声明用 **bun workspace catalog 统一版本**（`"catalog":` 字段集中钉版本），`patchedDependencies` 给 npm 三方打补丁（patches/ 目录 5 个 patch）。（来源：`sirius/package.json` workspaces.catalog / patchedDependencies / patches/ 目录）
- sdk 的 fork 文件自引 `@standard-schema/spec`（外部依赖），即 vendor 代码也引外部包。（来源：`sirius/packages/sdk/src/engine/cordis/registry.ts` import）

### 3.2 sirius-base
- **npm 版 cordis 以预构建 lib 被引用**：安装后 `node_modules/@deepseek-ai/cordis` 含 `lib/`（main `lib/index.js`、types `lib/types/index.d.ts`），exports 仅 `.`（types+default）与 `./src/*`、`./package.json`——正常消费走 lib 预构建产物。（来源：`sirius-base/node_modules/@deepseek-ai/cordis/package.json`）
- **base 自身源码直跑 .ts**：exports `"."` 与 `"./cli"` 直接指向 `./src/index.ts`、`./src/cli/run.ts`；scripts `run`: `node src/cli/run.ts`、`server`: `node src/server/main.ts`——即用 node 直接执行 TS 源文件（engines node>=22，依赖 Node 的 TS 类型剥离能力）。（来源：`sirius-base/packages/sdk/package.json` scripts + exports）
- moduleResolution：bundler + allowImportingTsExtensions（见 2.2），源码内部相对 import 带 `.ts` 后缀（如 `../storage/kv/domain.ts`）。（来源：`sirius-base/packages/sdk/src/feedback/service.ts` import 语句、`sirius-base/tsconfig.json`）
- 依赖声明：dependencies 全部 `^` 区间（cordis ^4.0.1、zod ^4.4.3 等），**无 catalog/override/patchedDependencies 机制**。devDependencies 只有 typescript/vitest/@types 几个。（来源：`sirius-base/packages/sdk/package.json`）
- 锁文件混乱：npm workspaces 却同时提交 `package-lock.json`（335B 空壳）与 `bun.lock`（69KB，实际依赖图）。（来源：`sirius-base/` 根 ls 两个文件大小）

---

## 4. scripts 契约：test/typecheck/check 如何委托包

### 4.1 sirius
- 根 scripts：`typecheck`: `bun run --workspaces --if-present typecheck`；`lint`: `oxlint`；`test`: `echo 'do not run tests from root' && exit 1`（**根跑测试被显式禁止**）。（来源：`sirius/package.json` scripts）
- 各包 typecheck 统一用 **`tsgo --noEmit`**（TypeScript native preview，catalog 版 `@typescript/native-preview@7.0.0-dev`），不是 `tsc`：sdk/plugin/shared/sirius/ui 均 `tsgo --noEmit`，truth-store 加跑 test tsconfig。（来源：`sirius/packages/*/package.json` scripts.typecheck）
- 测试在各包本地跑：产品 `packages/sirius` test = `bun test --timeout 60000`；CI（已禁用）用 `bun turbo test`（turbo 定义 typecheck/build/test/test:ci 任务、test dependsOn ^build）。（来源：`sirius/packages/sirius/package.json`、`sirius/turbo.json`、`sirius/.github/workflows/test.yml`）
- **无「check」聚合脚本**：sirius 没有把 typecheck+test+规范校验绑成一个根 check 命令；纪律动作分散在 root typecheck / 各包 test / pre-push。（来源：`sirius/package.json` scripts 全量）

### 4.2 sirius-base
- 根 scripts 是**薄委托层**，全部转给单包 `@sirius/sdk`：`test`/`typecheck`/`check`/`run`/`server` 各为 `npm run <x> -w @sirius/sdk`。（来源：`sirius-base/package.json` scripts）
- sdk 包内 scripts：`typecheck`: `tsc --noEmit`；`test`: `vitest run`；**`check`: `npm run typecheck && npm test && npm run check:completeness`**——即 check = 类型 + 测试 + 完整度三合一。`check:completeness` 调根 `scripts/check-completeness.mjs`。（来源：`sirius-base/packages/sdk/package.json` scripts）
- typecheck 用真 `tsc --noEmit`（非 tsgo），作用域 = 根 tsconfig 的 include（src + test）。（来源：`sirius-base/tsconfig.json` + `sirius-base/packages/sdk/package.json`）
- 测试用 vitest，`include: ["test/**/*.test.ts"]`，sdk 内 test 与 src 平级。（来源：`sirius-base/packages/sdk/vitest.config.ts`）
- 完整度校验 `scripts/check-completeness.mjs`：扫描 `packages/sdk/src` 全部 `.ts`，命中 marker `["留口","后续接","待实现","精简版","TODO","FIXME","stub"]` 即 exit 1；白名单 `ALLOWED_LEFTOVER` 仅 2 个文件（session/session.ts、agent/agent-jobs.ts）。（来源：`sirius-base/scripts/check-completeness.mjs`）

---

## 5. 纪律 hook：pre-commit 用什么机制、哪些纪律被绕过

### 5.1 sirius：husky，且只有 pre-push
- `core.hooksPath = .husky/_`（husky 9 机制），`.husky/_/` 下是 husky 生成的 dispatcher stub，`.husky/` 下真实钩子只有 **pre-push** 一个。（来源：`sirius/.git/config` core.hooksPath、`sirius/.husky/` 与 `.husky/_/` 目录清单）
- pre-push 内容：先校验 bun 版本匹配 package.json packageManager，然后 `bun typecheck`（全 workspace typecheck）。**不跑 test、不跑 lint**。（来源：`sirius/.husky/pre-push`）
- **pre-commit 无真实逻辑**：`.husky/_/pre-commit` 只是 husky stub（`. . "$(dirname "$0")/h"`），`.husky/pre-commit` 文件不存在 → commit 时无任何检查。（来源：`sirius/.husky/_/pre-commit` 内容、`.husky/` 无 pre-commit 文件）
- **CI 已停摆**：`.github/workflows/{lint,test,typecheck}.yml` 的 job 均 `if: false`，注释「已禁用:不再消耗 GitHub Actions 额度」。即 push 时唯一自动闸门 = pre-push 的 `bun typecheck`。（来源：`sirius/.github/workflows/*.yml`）
- 但类型检查被严格执行的手段不是 hook：是**类型检查命令收严**（tsgo 零容忍、全 workspace 委托）。root 已显式禁止根跑 test，测试纪律靠各包本地人工 `bun test`。（来源：`sirius/package.json` scripts.test）

### 5.2 sirius-base：**无任何 git hook**；check 脚本 FAIL 仍发生的根因（重点）
- 无 .husky 目录、无 prepare/husky devDependency、`.git/hooks/` 下 15 个文件全是 `*.sample`（从未启用）、未设 core.hooksPath。（来源：`sirius-base/` 根 ls、`sirius-base/packages/sdk/package.json`（无 husky）、`sirius-base/.git/hooks/` 目录清单）
- AGENTS.md 声称纪律「提交前必须过 `npm run check`，不过不允许提交」「spec 先行…改完同步更新」——但**没有任何机制强制执行**：无 hook、无 CI（根无 `.github/`）。（来源：`sirius-base/AGENTS.md`「hook 校验」节 + 仓库无 .github）
- **check 脚本当前实际处于 FAIL 态，且照样提交**：在 HEAD `804a851` 运行 `node scripts/check-completeness.mjs` 直接输出「完整度校验失败：3 处偷工减料标记」，命中全是 `packages/sdk/src/tool/py-types.ts` 注释里**讨论 stub 概念的英文说明文字**（如「PEP 586 admits int parameters… the stub is advisory」）。根因 = 校验用**朴素子串匹配** marker（含英文 `stub`/`TODO`），无法区分「真实留口」与「注释里提及该词」→ 误报。误报后靠**人工忽略继续提交**（工作树仍脏只是 .DS_Store，说明 3 处未修、提交未受阻）。（来源：`运行 node scripts/check-completeness.mjs` 实况 + `sirius-base/scripts/check-completeness.mjs` MARKERS + `sirius-base/packages/sdk/src/tool/py-types.ts:453,782,800`）
- 白名单机制只能救 2 个文件，未把 py-types.ts 加入——进一步说明「check FAIL 仍发生」不是靠白名单消除，而是靠「无 hook = 不强制」。（来源：`sirius-base/scripts/check-completeness.mjs` ALLOWED_LEFTOVER）
- **真正该拦的「spec 脱节」check 根本不覆盖**：check 三件套（typecheck/test/completeness）都不校验 `complete-gap.md` 行数标注、不校验 spec 与代码是否同步。规范校验只扫源码「留口词」，不扫 spec。（来源：`sirius-base/packages/sdk/package.json` scripts.check + `scripts/check-completeness.mjs` 逻辑范围）
- 依赖「手动自觉」的另一面：sirius-base 根同时存在双锁文件、无 CI、无 hook，430 commits 全程无自动闸门。（来源：`sirius-base/` 根 ls + `.git/hooks/`）

---

## 6. spec 组织：布局、命名、与代码同 commit 的实际执行、TODO.md

### 6.1 sirius
- `specs/` = 186 个平铺 md + README，无子目录；命名带阶段前缀：`00-`/`01-`…/`05-`（集成类）、`refactor-*`、`fix-*`、`plan-*`、`phase*`。（来源：`sirius/specs/` ls）
- specs/README 自述：`specs/` 是**历史决策档案**，多数 spec 已实施完成、不代表当前待办；引用旧路径的 spec 条目视为历史状态；并附路径迁移说明。→ 即 sirius 的 spec 是**事后归档**为主，不承担「当前待办契约」。（来源：`sirius/specs/README.md`）
- spec 与代码不同 commit：去 opencode 化可见独立 `docs:` commit 携带 spec 更新（如「docs: 去opencode化 Phase F — 文档口径统一 + specs/de-opencode.md」）。TODO.md 条目也以 commit hash 回填（如 Phase A（15d8a330））。（来源：`sirius/git log`、`sirius/TODO.md`）
- TODO.md：510 行，按日期分大块（如 2026-09-06 去 opencode 化 / 2026-08-13 插件化改造 / 2026-08-10 SDK 引擎化），每步记 commit hash + 验证结果（typecheck 0 错、N tests pass）+ 遗留（⏭️ 项显式挂起）。sirius 根另有 `docs/`（18 目录）承载更重的文档。（来源：`sirius/TODO.md`、`sirius/` 根 ls）

### 6.2 sirius-base
- `spec/` = 72 个平铺 md：原则类（base-principles/architecture/tech-stack/sdk-boundary）、差距清单（complete-gap/capability-gap）、单项能力契约（acp/compaction/…/workflow.md）、refactor 分项（refactor-core-c1~c6、refactor-sandbox-s*、refactor-tool-fs-* 等）。（来源：`sirius-base/spec/` ls）
- **spec 与代码的「同 commit」实际是 feat 与 docs 分离的成对提交**：A39 系列 57 个 commit = 32 feat + 25 docs；最近提交模式为「feat(sirius-base): A39 S8 — …」后紧跟「docs(sirius-base): A39 S8 回填 roadmap/TODO」；docs commit 单独做 roadmap/complete-gap/TODO 三处回填。即 spec 更新是**独立提交补写**，不是与代码写进同一个 commit。（来源：`sirius-base/git log --grep A39` 分类、最近 15 commit 顺序）
- **complete-gap.md 行数标注与源码严重脱节（铁证）**：
  - 表格自述口径是「dsh 行数 vs base 行数」的单一对照表，「规模同量级（N/10 = 简化 = 未完成）」是完成判定之一；base 行数多为 `~` 估算值。（来源：`sirius-base/spec/complete-gap.md` 头部「完成判定」）
  - **feedback 行**：表标「feedback | 785 | **0** | ❌ 缺失」；但源码 `src/feedback/` 有 4 文件 655 行真实实现（service.ts 360 行 durable 实现 + types 145 + spec 88 + command 62），实现 commit `538df19`（2026-08-25）早于 complete-gap 最近一次回填（ef3eeb2/e833bf2，2026-09-02/03）。→ 回填只更新自己负责的 A39 行，**没有重扫全局**，旧条目失准持续。（来源：`sirius-base/spec/complete-gap.md`、`sirius-base/packages/sdk/src/feedback/` 各文件 wc、`git log` commit 日期）
  - **e2b 行**：表标「e2b（云端沙箱）| 2659 | 0 | ❌ 缺失」；但源码 `src/subprocess/e2b/`（output/process/environment/remote/terminal 约 1489 行）+ `subprocess-e2b.ts`（195 行）已实现（依赖声明含 `e2b: ^2.29.1`）。（来源：`sirius-base/packages/sdk/src/subprocess/e2b/` 与 `subprocess-e2b.ts` wc、`sirius-base/packages/sdk/package.json`）
  - **session 行**：表标「17 文件约 2022 行」，实际 `src/session/` 31 文件 3611 行（含 sqlite/query/session-telemetry 等，A18 段落又自述「已补」多项）。（来源：`sirius-base/spec/complete-gap.md` A18 行 + `find session -exec wc`）
  - **subprocess 行口径只算子集**：表标「5 文件约 844 行」（types/service/spawn/terminal/local），实际 `src/subprocess/` 11 文件 2587 行——把 e2b 部分排除在「subprocess」认领之外（却也不在「e2b」认领内），属**认领口径游移**。（来源：同 A17 行 + `find subprocess -exec wc`）
  - 抽查吻合的也有：terminal 声称 9 文件约 2238 / 实际 2231；code-runtime 声称 8 文件约 1762 / 实际 1754（这些是**目录全量**口径）。（来源：同上 + `spec/complete-gap.md` A15/A16 行）→ 口径不一致是失真主因：有的条目按目录全量、有的按「核心认领文件子集」、有的没随后续 commit 重数。
- capability-gap.md 是另一份对照（v1 行数粗对比已自称被 v2 codemap 框架替代），标 ✅ 的能力同样以自审/测试数背书（如「lsp 完整…463 tests 全绿」）。（来源：`sirius-base/spec/capability-gap.md`）
- TODO.md：173 行，里程碑 M1/M2/M3 + 资产重吸收 + 能力补齐（A7~A39）分层，每项勾选 + commit hash + 规模证据摘要（如 A15 段）。head 声明「每完成一项立即勾选，提交对应 commit」。（来源：`sirius-base/TODO.md`）
- spec 目录内另有 `todo.md`（单项能力契约，对齐 dsh tool-todo）——即 spec/todo.md 是**能力 spec**，根 TODO.md 是**任务清单**，命名同源易混但职责不同。（来源：`sirius-base/spec/todo.md` 头 + 根 `TODO.md`）

---

## 对 daluo 决策的输入要点

以下只列「约束了后续决策的事实」，不下任何「daluo 该怎么做」的结论：

1. **「check FAIL 仍发生」的机制根因**：sirius-base 完整度校验用**朴素子串匹配**英文 marker（`stub`/`TODO`/`FIXME`…），注释里正常讨论该词即误报；实测 HEAD 上该脚本即 FAIL（3 处 py-types 注释误报）而提交照常进行，因为**无 git hook 无 CI**（`.git/hooks` 全 sample、无 .husky、无 .github）。「有纪律声明、无强制机关」是脱节得以持续的充分条件。sirius 侧相反：有强制机关但只在 **pre-push 跑 typecheck**，commit 时无检查，且 CI workflows 全部 `if: false` 禁用。
2. **「complete-gap 行数与实际严重不符」的机制根因**：标注是**人工/subagent 估算 + `~` 值**，非机器从源码生成；口径不统一（同表内有的按目录全量、有的按「认领子集」）；spec 回填 commit **只更新自己负责的行、不重扫全局**，导致早期条目（feedback 8-25 已实现 655 行，complete-gap 9-02/03 回填后仍标 ❌ 0 行）持续失准。check 三件套（typecheck/test/completeness）**没有任何一环校验 spec 标注与代码一致**——spec 脱节不是「check 漏了」，是「check 从设计上不覆盖 spec」。
3. **「spec 与实现同 commit」在两代前代都是事后/分离形态**：sirius 是历史决策档案 + 独立 docs commit；sirius-base 是「feat 后紧跟独立 docs 回填 commit」（A39：32 feat + 25 docs）。都非「同一 commit 内同步」。且 daluo 若走 pre-commit 强制，需面对 sirius-base 的教训：hook 强制的内容若自身误报（子串 marker），会退化成「人人绕过」。
4. **vendor 严格度前代已给出两条不同的路，且都有副作用**：
   - sirius：vendor 源码内嵌进严格 tsconfig 的 include 集，**逐文件 `@ts-nocheck`** 豁免（16 文件），类型契约靠用方 `declare module` + package self-reference 在严格文件中补回，运行时靠 smoke 测试兜底。副作用：事件/ctx 类型要写 augmentation 补层。
   - sirius-base：vendor 走 **npm 包 + 预构建 lib**，严格 tsconfig 用 `include` 天然隔离 node_modules，零豁免成本。副作用：npm 包类型不全时被 205 处 import + 至少 6 处 `declare module "@deepseek-ai/cordis"` augmentation 渗透成结构依赖，基线升级即破坏。
   - 两代都出现 `declare module` augmentation 手法来为 cordis 补 ctx/事件类型——这是 cordis 做 DI 骨架时绕不开的接缝点。
5. **sirius 主仓的「零容忍 typecheck」实际执行方式**：不是 `tsc` 而是 **`tsgo --noEmit`（TS native preview）**，全 workspace 统一；且靠**显式包级开关**管理严格度（sirius/shared 包显式 `noUncheckedIndexedAccess: false`，sdk 包用 node22 基座本来就没有该 flag）——「严格」在 monorepo 里是**逐包裁定**而非全局一致。
6. **构建/引用模式前代分裂**：sirius 本地 bun 源码直跑 `.ts`（含 vendor）、发布才出 dist；sirius-base 连 base 自身都 `node src/**/*.ts` 直跑、npm 依赖才用预构建 lib，且 exports 指源码 `.ts`、锁文件双份（npm+bun 并存）。「源码直跑 vs 预构建」的边界前代没统一过。
7. **A39 55 个 commit 的数字核对**：daluo CLAUDE.md 记「A39 独占 55 个」，实测 git grep（A39|a39，commit message）为 **57**（32 feat + 25 docs），口径差异来自 docs 回填 commit 数；「一个完整能力拆几十个碎片 commit」在 sirius-base 的实际形态是 **feat 实现 + docs 回填成对**，而非纯实现碎片。
8. **sirius-base 的 `src/vendor/` 先例**：即使「npm 包 cordis」路线，sirius-base 仍把 **scope** 自研成 `src/vendor/scope/`——「vendor 进 src、本体走 npm」的混合体存在。
9. **单包 vs 多包**：sirius-base 把所有能力收进**一个 `@sirius/sdk` 包**（src 下 50 个平铺目录、exports 指 .ts），用根 tsconfig 一管到底；sirius 拆 14 包、每包自持 tsconfig + typecheck 脚本。两种组织都支撑了数百 commit 的演进——daluo 的「npm workspaces monorepo + 自身 fork cordis 为独立包」是第三种（fork 独立成包），前代没有「fork 独立成 workspace 包 + 与核心代码同库」的先例可对照，需自行定严格度与豁免边界。

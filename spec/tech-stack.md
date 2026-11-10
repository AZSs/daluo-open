# 大罗（daluo）技术栈

> 重做 sirius 的自研 agent 产品。本文是每一层选型的决策依据，吸取自 sirius-base（偏离初衷）与 sirius 主仓（技术债）的双向教训。原则：**学原则，不搬框架；骨自造，接面用成熟件**——但接面也 fork 进来自己维护，不 npm 依赖。

## 选型一览

| 层 | 选择 | 关键理由（吸取的债） |
|---|---|---|
| 运行时 | **Node.js ≥ 22.18（LTS）** | 主仓选 bun 导致 bun:test/bun:sqlite/Bun.* 全面渗透、不可移植——去 bun 是大工程。Node 标准可移植。**22.18 = type stripping 默认开启**（< 22.18 需 `--experimental-strip-types`；本仓源码保持**可擦除语法**，见下） |
| 语言 | **TypeScript strict + noUncheckedIndexedAccess** | 两仓共识。event-sourced 场景事件序列索引访问频繁，必须防 `array[i]` 隐式非空 |
| 类型唯一来源 | **zod（`z.infer`）** | 两仓共识。事件契约、配置、运行时校验单一来源，不手工维护两套类型 |
| 测试 | **vitest** | sirius-base 用法、TS 原生。不用 bun:test（bun 绑定）、不用 node:test（生态薄） |
| 插件化/DI | **fork `@deepseek-ai/cordis@4.0.2` → `@daluo/cordis`**（含 `@daluo/cosmokit`） | 三原则的"决策点经 ctx"最小落点是 `ctx.waterfall`/`ctx.plugin`/`ctx.inject`，cordis 全都有且被 dsh 验证。**不 npm 依赖**——fork 进来自己维护（sirius 主仓 vendor Cordis 是正确方向，sirius-base 用 npm 包是错误——breaking change 卡死） |
| 事件契约 | **zod `SessionEvent`（自研字段，非复刻）** | 两仓都用 zod。字段自己设计，参考 dsh 语义不照抄 |
| 持久化 | **JSONL append-only（事件日志唯一真相）** | sirius-base 初衷 JSONL、实际偏离到 SQLite（session_events 表 = 第二份真相）。**禁止 SQLite 当真相**——注意禁的是「当真相」而非「引入」：只读派生索引是允许的可替换实现。搜索/索引必须是只读派生投影，不存真相（判据 + 约束 C1–C7 见 `spec/derived-index.md`） |
| LLM transport | **自研（fetch + eventsource-parser）** | 自研定位→不引 AI SDK（20+ 包太重）。overflow/错误分类必须自研掌控 |
| 编排 | **声明式 steps[] 步进调度器** | sirius-base 与主仓都犯的债：loop 硬编码 overflow/compaction/fork/textLoop 分支。分支必须是 Step 不是 if |
| 工具系统 | 最小集起步（bash/read/write）→ 按需长 | 第一天能读改跑代码即可，不铺 50+ 工具（sirius-base 承诺 50+ provider 没兑现=空壳债） |

## Node 原生跑：源码可擦除约束（2026-09-11）

**背景**：本仓原 `run.ts` shebang 是 `#!/usr/bin/env bun`，与上表「运行时 = Node」**分叉**。已消除，改为 Node 原生直跑。

**做法**（对齐现实约束，非抄任一上游）：
- **源码保持可擦除语法**（erasable）：不用参数属性 / `enum` / 运行时 `namespace` / 装饰器语法。
  Node 的 TS 支持是 **strip-only**（纯类型擦除），`--experimental-transform-types` **已在 Node 26 移除**，无退路。
- **`tsconfig.base.json` 加 `erasableSyntaxOnly: true`** 作编译期防线。
- **`npm run check:erasable`**（`scripts/check-erasable.ts`）用 Node 自己的 `stripTypeScriptTypes`
  逐文件实测——因为 `erasableSyntaxOnly` 对 **`@ts-nocheck` 的 fork 文件不可见**（16 个 vendor 文件），
  那正是最容易引入不可擦除语法的地方。
- **已改写 22 处**：15 参数属性 / 3 `const enum` / 4 运行时 `namespace`（其中 4 个 type-only 的无需改）。
  改法：参数属性 → 显式字段；`const enum` → `as const` 对象 + 同名类型；运行时 namespace → 具名导出/对象。
- **`npm run check:templates`**（`scripts/check-embedded-templates.ts`，2026-09-19 加；**2026-11-02 P6 退役**：
  React 前端不再有「模板字面量装 HTML」的受检面——旧 `ui/html.ts` 已删，`GET /` 出 Vite 产物；闸文件、注册表条目、
  `package.json` 命令与 `check:templates` 判据同步删除，`MIN_注册表` 15 → 14。退役理由见 `spec/web-frontend.md`「P6 切换」）：
  页面源码里**还在模板字面量里的那一段**（现为 `packages/server/src/ui/html.ts` 的页面骨架；2026-09-21
  起 CSS 与页面 JS 已改成真资源文件 `ui/page.{css,js}`，见 `spec/web-ui.md` 决策 71）把 HTML
  **当模板字面量的内容**装着，在里面写一个**没转义的反引号**会把模板**当场截断**
  ——轻则 `tsc` 报一个几百行之外的语法错
  （同一个文件上一天踩了 9 次，找错行比修错贵），重则同行两个游离反引号语法上**仍然合法**、
  页面静默少半截脚本。**判据取「模板提前闭合」**（由 TypeScript 解析器给出真区间，短于下限即命中），
  报告直接指到漏转义那一行；**不取「找游离反引号」**——那要写文本状态机，本仓实测**误报**
  （中文注释里的单引号会把它带跑偏），换成「收尾必须在行首」也不行（本仓 19 处正当写法把收尾写在行中）。
  与 `check:erasable` 同一套规格：**自检**（拿同形样本跑同一份逻辑，没红即判闸门失效，退出码 **2**）、
  区间下限（防「空集上的真命题」）、退出码 **1**/**2** 区分；判据可用 `<原路径>=<替换路径>` 覆盖
  （在**临时副本**上塞违规样本，不动真源码——vitest 并行下改真文件会让别的判据读到坏内容），
  且**覆盖一个没受检的路径即退出码 2**（否则闸去扫真源码而判据以为自己改过了 = 静默恒绿的假判据）。
  **边界如实记**：新出现一个「嵌入代码的模板」而没登记进 `TARGETS` 则本闸不管它
  （`typecheck` 仍是兜底，只是报的位置远）；受检面会**随形态收缩**（真资源文件不再有「提前闭合」这一说），
  收缩时要在 commit 里写清「退役的理由 + 那一段换谁兜」。

**为什么不照抄上游**（实读结论）：
- **claudecode**：源码**跑在 bun 上**（196 处 `from 'bun:bundle'`、960 处 `feature()`，Node 无法解析），
  靠 **bun build 产出 `cli.js`** 后用 `node` 跑。即使按它对齐，也仍需**构建步骤**。
- **dsh**：源码跑在 **tsx loader**（`node --import tsx/esm`），发布物用 `tsc -b` + `tsdown` 产出 `lib/*.js`。
  它**明确评估并否决了「改源码为可擦除」**（`.agents/notes/implemented/architecture/2026-07-29-...:11`），
  理由是该仓有 138 参数属性 + 64 装饰器 + 大量运行时 enum/namespace，"重写是无界改动，每次 vendor sync 都要重做"。
  **daluo 的规模不同**（22 处 vs 200+），且 `tech-stack.md:28` 已定「fork 源码自己维护，不依赖上游节奏」，
  故该理由不适用。

**🔴 分发需构建步骤 —— 已实现（2026-09-11）**

开发期可 Node 原生直跑 TS；**分发必须产出 `.js`**，因为 Node 硬性拒绝剥离 `node_modules` 下的 `.ts`：

```
ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING
```

| 场景 | 结果 |
|---|---|
| 仓库内 `node packages/cli/src/run.ts` | ✅（workspace 符号链接被 realpath 出 node_modules） |
| `npm link packages/cli` | ✅ |
| `npm i -g` / `npm install @daluo/cli` | ✅ **已通过装包验证** |

**实现**（对齐 claudecode 的「单文件 bundle 后由 node 跑」，用 esbuild 而非 bun）：

- `npm run build`（`scripts/build.ts`）：esbuild bundle `src/run.ts` → `packages/cli/dist/run.js`（约 1790 KB）。
- **外部化策略**：`node:*` 与**全部 workspace 包 dependencies 的并集**（zod/@standard-schema/spec/react/ink/
  highlight.js/marked/chalk/node-html-parser/node-pty…）
  走 external（由 npm 装，不 inline）。理由：inline 会让体积翻 3 倍，且同一依赖可能在宿主出现两份实例
  （cordis 的 Context augmentation 会重复注册）。
- **依赖自动提升**：`@daluo/*` 被 inline 进产物后，它们原本的 npm 依赖会变成**产物的直接 import**。
  构建脚本据此**自动写回** `cli/package.json` 的 `dependencies`（防手写漂移）——`@daluo/*` 移到 devDependencies。
- **`highlight.js` 的 d.ts 会往全局灌 DOM（2026-10-16 踩到）**：它的 `types/index.d.ts` 第 4 行是
  `/// <reference lib="dom" />`，而 `/// <reference lib>` 是**全局**的 —— 程序里只要有一个文件 import 到它，
  整个仓的类型程序就被灌进 `lib.dom`，`fetch`/`RequestInit`/`BodyInit` 从 Node(undici) 版本换成 DOM 版本，
  于是 `packages/protocol`、`packages/server` 里「把 Buffer 交给 fetch」的调用集体报
  `Uint8Array<ArrayBufferLike> is not assignable to BodyInit`（**实测 4 处**，报错点离肇事点十万八千里）。
  本仓是 Node-only（`lib: ["ESNext"]`），DOM 不该进来 ⇒ 根 `tsconfig.json` 用 `paths` 把它的**类型入口**
  换成 `packages/cli/src/tui/highlight-{core,language}.d.ts` 两份替身（**只替类型，不替运行时**：它在
  external 名单里，产物照常 `import "highlight.js/lib/core"`，`paths` 对 esbuild 不生效，实测产物字节数不变）。
  替身的漂移由 `packages/cli/test/tui-highlight.test.ts` 兜住（四样 API 运行时真跑 + 看住那段 `paths`）。
- `bin` → `./dist/run.js`；`files: ["dist"]`（**src 不进包**，构建脚本会校验 tarball 内无 `.ts`/`.map`）。

**`npm run verify:install`（`scripts/verify-install.ts`）—— 价值最高的一步**：

`npm pack` → **仓库外**一次性 consumer（`file:` 指 tarball，其余依赖走 registry）→ `npm install` → 真跑 bin。
对齐 dsh `verify-packed-install` 的两个关键做法：
① **从 tarball 内部读 manifest**（不是读 checkout，否则验的是仓库状态而非发布物）；
② **净化环境**（删 `NODE_OPTIONS`/`NODE_PATH`），避免宿主钩子或 checkout 里的东西替缺失文件顶班。



**SDK 分发（`@daluo/core`，能力差距审计 A3 —— 已实现 2026-09-13）**

同一道门槛对**库形态**同样成立：`@daluo/core` 原先 `exports` 指向源码（`./src/index.ts`），
第三方装进 `node_modules` 后照样撞 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`——
workspace 里「能 import」不等于「装出去能 import」。

| 决定 | 取值 | 理由 |
|---|---|---|
| 构建 | `npm run build:sdk`（`scripts/build-sdk.ts`） | esbuild 出 `dist/index.js`（内联 `@daluo/*`、`zod` 外置）+ tsc 出 `.d.ts` 树 |
| 打包源 | **从 `packages/core/dist` 打包**（dist 内生成一份只含入口的 `package.json`） | 不动源码树的 `exports`——开发期保住「Node 原生直跑 TS」；也避开 npm `publishConfig` 对 `exports` 的覆盖语义（版本间不一致） |
| `.d.ts` 说明符 | 产物必须**没有残留 `./x.ts`** | TS 5.9 的 `rewriteRelativeImportExtensions` 在 `emitDeclarationOnly` 下实测**不改写**（三种 module 组合都试过）→ 构建期自己做 `.ts` → `.js` 后处理（`rewriteDeclarationSpecifiers`） |
| 校验 | `npm run verify:sdk`（`scripts/verify-sdk.ts`） | 载荷（只有 `.js`/`.d.ts`、无 `src/`、说明符干净）→ 仓库外 consumer 真装 → **普通 node import**（照妖镜）→ consumer 侧 `tsc --noEmit` 解析公开类型 |
| 不进 `check` | 它是独立步骤 | `check` 必须离线可跑（`verify:sdk` 要走 registry 装 `zod`）；原 CI 里串在 `check` 之后跑（CI 已于 2026-09-21 撤，见下面「CI（工作流）」节） |
| 未做 | 公开面的**冻结/收窄** | ✅ 已决并实现（2026-09-13，`spec/sdk-surface.md`）：策展入口 199（运行时 92）+ 内部入口。语义化版本政策留到真有外部消费者时再定 |

**公开面：现状快照 + 策展待决（A3 后半，2026-09-13）**

**问题**：`packages/core/src/index.ts` 有 45+ 条 `export *`，等于把整棵模块树当成公开面——
**没人知道公开面是什么，变了也没人发现**。

**参照实读**（禁止胡扯；三个参照各自的 SDK 形态差异极大）：

| 来源 | 事实 | 取舍 |
|---|---|---|
| codex `sdk/python/tests/test_public_api_signatures.py:27-50` | **手写** `EXPECTED_ROOT_EXPORTS` 清单 + 漂移测试锁 Python SDK 公共面 | **抄机制、改进实现**：daluo 从**编译器生成**——手写清单必然滞后，且覆盖不到类型导出 |
| codex `sdk/typescript` | **无任何**公共面纪律（无 api-report / 快照），且协议类型手写、与生成的 schema 脱节 | 不抄（调研 agent 亦标为隐患） |
| codex `sdk/typescript/tsconfig.json:20` `stripInternal` + `/* @internal */` | 编译期剥离控公共面 | **暂不启用**：daluo 现有 **0 处** `@internal`，加一个没人用的开关就是「留着口」；等真要收窄时与标注一起上 |
| claudecode `src/entrypoints/agentSdkTypes.ts` | SDK 入口存在，但**每个导出都 `throw`**（15 处桩），且 `@alpha`/`@internal`/UNSTABLE 标注**没有配套的稳定与废弃政策** | 不抄：标注不配政策等于没承诺；桩入口更不行 |
| claudecode `src/entrypoints/sdk/controlSchemas.ts:642-663` | NDJSON 行协议 + **zod 联合类型**（stdin/stdout 各一条联合）+ stdout 守卫保证流里只有 JSON | 留给 B2（MCP server 的 stdio 传输是同一类问题） |
| **dsh** `packages/sdk/{protocol,client,server}` | 三包切分：**protocol 是唯一 wire contract**（client / server / Python 共用）；单一 curated `index.ts` 入口（README 明写「package root 是唯一导入面，不做深层导入」）；`files` 只含 `lib`，并有**发布物静态守卫**拒绝 `src/`/source map（`scripts/publication-payload.ts:33-39`） | **已同构**：daluo 的 `daluo/ 单个 index.ts` + 从 dist 打包 + `verify-sdk` 载荷断言；**无协议包**（daluo 的契约是 zod schema，天然单一来源，不需要再切一层） |
| **dsh** `tsconfig.base.json:17` + `2026-06-17-ts-build-config.md:80-84` | **tsc-first 构建**：`tsc -b` 出 `lib/types/*.js` + `.d.ts`（声明归编译器所有），bundler（tsdown）只出 `lib/index.js`（`dts:false`）；`.d.ts` **故意保留 `.ts` 说明符**（靠消费者 NodeNext/Node16 解析），JS emit 才改写成 `.js` | **同构、但更保守**：daluo 也是 tsc 出声明（bundler 只出 JS），但**把 `.d.ts` 说明符一并改写成 `.js`**——dsh 的方案要求消费者 TS ≥5.7 且用 NodeNext/Node16，我们的方案对任何消费者都成立（`verify:sdk` 的 consumer 侧 `tsc --noEmit` 已验证） |
| **dsh** `scripts/verify-export-jsdoc.ts`（`run-gates.ts:741` 设闸）+ `scripts/verify-node-next-types.ts:40,54` | 两条**公共面质量闸**：①每个非 vendored 导出必须有 JSDoc；②**外部消费者类型检查**构建出的声明 | ②已等价实现（`verify:sdk` 的 consumer tsc）；①**值得抄但目前会红**——daluo 现有 337 个导出里绝大多数没 JSDoc，全量要求等于一个写文档的项目。**候选**：以快照为基线，只对**新增**导出设闸 |
| **dsh** `protocol/README.md:113` + `server/src/server.ts:168` + `client/src/client.ts:278-282` | **零协议版本协商**：`serverInfo.version` 硬编码 `'0.0.1'`，客户端只校验字段是字符串、不校验值；自述「pre-release stance, no compatibility promise」 | **不抄**（它自己也标为不宜用于有兼容承诺的 SDK）。B2 若暴露 wire contract，版本字段要么真协商、要么如实标注未协商——**不写一个假的版本号** |
| **dsh** `scripts/release/families.ts:322-363` | **release family**：一组包共用一个版本 + 拓扑发布顺序 + 预发布 `next` dist-tag | 留到真要发布时（daluo 目前无发布链；`0.1.0` 是各包独立字段，尚无单一版本源） |

**机制**（`scripts/api-surface.ts` + `packages/core/test/api-surface.test.ts`）：

1. TS Compiler API 枚举 `index.ts` 的 `getExportsOfModule`，解析 alias（`export *`），
   每个符号记 `kind`：`value` / `type` / `both`（zod 单一来源的符号同名既是值又是类型）；码点序排序（`localeCompare` 随 ICU 变，快照必须逐字节稳定）。
2. 产物 `packages/core/api-surface.json` **提交入库**，JSON 里带 `note` 明确写着「现状快照、**不是承诺冻结**」。
3. 测试三条断言：①与快照一致（**任何**增删改都必须显式 diff；失败信息给 `npm run api:surface`）②**编译器视角 ↔ 运行时视角互证**（`value + both` 必须等于 `Object.keys(await import(index))` 的条数——两侧不一致说明有一侧在说谎）③纯类型导出确实被枚举到（`RunInput` 等运行时看不见的名字）。

**现状**：策展入口 **199 个导出**（value 75 / both 17 / type 107，即**运行时 92**）；内部入口（`@daluo/core/internal`）保留收窄前的 368 个。`verify:sdk` 实测 dist 的运行时导出数 = **92**，与编译器视角自洽。

**已决（2026-09-13）：收窄成策展面** —— 见 `spec/sdk-surface.md`。要点：两个入口（策展 `index.ts` 显式列举、不许 `export *`；内部 `internal.ts` 无兼容承诺）+ 实测判据（368 里仓库内被别的包引用的只有 48、未被引用的运行时成员 188）+ 「现在做免费、以后做是 breaking」。**不再需要** `stripInternal`/`@internal`：显式入口更强（同时收窄类型面与运行时面），而 `stripInternal` 只管 `.d.ts`。

> **另一份成体系的参照实读**：`spec/claude-reviews-claude.md`（《Claude Reviews Claude》17 章，逐条对本地 claudecode 源码核对）。其中与本文件直接相关的两条：①**「门控当默认」是文档最常见的失真**（90s 流看门狗、`UNATTENDED_RETRY`、时间触发微压缩、`auto` 权限模式等都被写成通用行为，实际都受门控/ant-only）——daluo 的 spec 纪律「不把实验项写成默认」要保住；②**声明式约束必须有能真的失败的检查**（claudecode 的 `bootstrap-isolation` ESLint 规则只查 `./` 前缀，`state.ts` 两处运行时导入长期逃过）——本仓的 `check:erasable` / `api-surface` / `sdk-surface` 三道闸即按此校准。

> 顺带修：`scripts/verify-install.ts` 在本轮首次于 Windows 真跑时暴露两处平台 bug——
> `execFileSync('npm')`（Windows 上 `npm.cmd`，且 Node 20+ 拒无 shell 执行 `.cmd` → EINVAL）与
> `tar -xOzf C:\…`（GNU tar 把盘符当远端主机）。两处都抽到 `scripts/npm-run.ts` +
> 相对路径调用，`verify-sdk` 复用同一套（**Windows 上这两种脚本此前都跑不起来**）。
> 该脚本在落地时**发现并修复了两个真实分发缺陷**（缺 `@daluo/*` 会 404、缺 `zod` 声明会 ERR_MODULE_NOT_FOUND）
> ——workspace 符号链接会让开发期跑通，掩盖这些问题。这就是"真装真跑"不可省的原因。

**发版（2026-10-21：客户要用 SDK，`npm` 可安装）**

两个发布物**互不依赖**（`@daluo/cli` 把 `@daluo/*` 全 inline 进产物；`@daluo/core` 也 inline 了
cordis/cosmokit，`@daluo/*` 在 devDependencies），所以**发布顺序无关**。

| 步骤 | 命令 | 说明 |
|---|---|---|
| ① 改版本号 | `npm version patch --workspace packages/cli --workspace packages/core --no-git-tag-version` | **必须用 `--workspace`（复数个、点名两个包）**，不能用 `--workspaces` 或 `--include-workspace-root`：前者会把 6 个内部包（cordis/cosmokit/protocol/server…）一起改并去 registry 找 `@daluo/cordis@<旧版本>`（实测 404，因为内部包从不发布），后者连根一起改。改完在 `CHANGELOG.md` 顶部补条目、`git commit`、`git tag v<x.y.z>` 再 push |
| ② 构建 + 真装验证 | `npm run release:verify` | = `build` → `build:sdk` → `verify:install` → `verify:sdk`。四条串起来才算验过：前两条只产出，后两条在仓库外净化环境里真装真跑 |
| ③ 出 tarball | `npm run release:pack` | 在 ② 之上 `npm pack` 到 `release/`。**没登录 npm 也能交付**：客户 `npm i ./daluo-core-<v>.tgz` |
| ④ 发布 | `npm publish ./packages/cli --access public`；`npm publish ./packages/core/dist --access public` | core 从 **dist 发**（tarball 里只有 `.js` + `.d.ts`，`exports` 也只有 `.` 与 `./package.json`）。**`./` 前缀不能省**：`npm publish packages/cli` 会被当成 git spec，去 `ls-remote ssh://git@github.com/packages/cli.git`（实测报 `Permission denied (publickey)`，看着像凭证问题、实际是参数形态问题） |

版本号只由 `packages/cli` 与 `packages/core` 两个 manifest 决定（根是 `private: true`，版本不参与发布）；
`CHANGELOG.md` 的条目写**对使用者可见的变化**，不写内部重构。

**内部 `@daluo/*` 引用一律写 `*`（2026-10-22 治本）**：这 6 个内部包（cordis/cosmokit/protocol/server…）
**从不单独发布**（产物已 inline），写死版本号没有表达任何约束，只带来两个坑：
① 每次 patch 都要同步 5 个 manifest 里的 8 处引用，漏一处就踩下一个坑；
② `npm version` 只改两个发布包的版本 ⇒ cli/server 里写死的 `@daluo/core@0.1.0` 不再匹配 workspace 的 0.1.1 ⇒
`npm install` 会去 **registry 抓旧副本**装进 `packages/{cli,server}/node_modules/@daluo/core`，于是类型世界
出现两份 `EventLog`（伪红，见下节「发出去的副作用」）。`scripts/build.ts` 的 `syncCliDependencies` 同样写 `*`
——它每次 build 都会把 cli 的 devDependencies 写回，写死版本等于把上面的坑自动化。
**清副本时要连 `package-lock.json` 里那两条 `packages/*/node_modules/@daluo/core` 一起删**：
npm 照 lock 恢复，不按 manifest 的 `*` 重新解析（实测：只删目录、`npm install` 会原样装回来）。

**发出去的副作用：workspace 可能被换成 registry 副本（2026-10-21 实测）**。`@daluo/core@0.1.0` 上架后，
再跑 `npm install` / `npm update` / `npm version` 时，npm 会在 `packages/cli/node_modules/@daluo/core` 与
`packages/server/node_modules/@daluo/core` 装一份**已构建的发布副本**（`index.js` + `index.d.ts`），
而不是链到 `packages/core`。后果不是运行错而是**类型世界出现两个同名类**：

```
packages/server/src/server.ts(4048,29): error TS2345:
  Argument of type '.../packages/cli/node_modules/@daluo/core/session/event-log' is not assignable to
  parameter of type '.../packages/core/src/session/event-log'
  Types have separate declarations of a private property 'events'.
```

判别：`ls -d packages/*/node_modules/@daluo/*` 有输出就是踩了（正常应当只有根 `node_modules/@daluo/*` 的软链）。
修法：删掉那些目录再 `npm install`（实测重建后解析回根软链，`typecheck` 即绿）。**别去改报错那行代码**——
它是两份同源声明的伪影，不是真类型错。

发布前先 `npm login --registry=https://registry.npmjs.org`，并在命令里显式带同一个 registry——
本机 `.npmrc` 的默认 registry 是 npmmirror（镜像**只读**）。两条 `npm publish … --dry-run` 已实测能过
（各 5 / 230 文件），所以真正卡住的只有登录与 scope 权限。

**为什么发布字段要抄进 dist**（2026-10-21 补齐 `repository`/`homepage`/`bugs`/`engines`/`keywords`/
`publishConfig`）：SDK 的 tarball 里只有 `packages/core/dist/package.json`，**dist 的那份 manifest 是
发布物的唯一真相**——`build-sdk.ts` 漏抄一个字段，包就等于没写那条约束。`engines.node >= 22.18.0`
是硬约束不是装饰：`index.js` 由 esbuild `target: node22` 产出。源码树 manifest 仍保持
`exports: ./src/*.ts`，那是开发期「Node 原生直跑 TS」（`check:erasable`）的根，两套不能合并。

**同一类洞（`exports` 也有）**：`exports` 里的 `./package.json` 也属「源码树有、dist 会漏」——
漏了消费者 `import '@daluo/core/package.json'`（读版本/engines 的常规做法）拿到
`ERR_PACKAGE_PATH_NOT_EXPORTED`。**2026-10-21 真装 tarball 时撞出来的**：旧闸 `verify-sdk` 只断言
`.` 出口，抓不到。现在 `verify-sdk` 有两条独立判据：① tarball manifest 必须有
`exports['./package.json']` 与 `engines.node`；② 仓库外 consumer 里 `import.meta.resolve('<包名>/package.json')`
真能解析并读出 `engines`（走真实安装产物，不是读构建目录）。三条变异都验过（去掉出口 / 不抄
engines / 绕开第一道闸）各自都红。

**第三类洞：安装脚本被拦 ⇒ 原生依赖没有执行位**（同一轮真装撞出来的）。node-pty 上游 tarball 里
`prebuilds/<平台>-<架构>/spawn-helper` 是 **644**（`npm pack node-pty@1.1.0` 实测），靠它自己的
`postinstall` 补 `+x`；而 **npm 11 起 allow-scripts 默认不跑 install 脚本**（`npm i` 只打一行 warn）。
于是「装完能 import」离「装完能用」还差这一步——首次 `pty.spawn` 就是 `posix_spawnp failed`。
`@daluo/terminal` 的 `loadPty` 里 best-effort 补执行位；**补不上（只读安装）就当作没有 PTY**，让会话
降到管道档（能力如实少三项），而不是把内部报错抛给用户。

**探针归属改过（2026-11-10）**：终端能力随内核边界收敛拆出 core 之后（`TerminalSession` 不在公开面、
`@daluo/core` 也不再声明 `node-pty`），原先 `verify-sdk` 上那条「`TerminalSession.create` 必须落到 PTY 档」
的探针**失去被测对象**——0.2.0 发布时它当场报 `Cannot read properties of undefined (reading 'create')`。
现在拆成两面，各自钉**存在**的契约：`verify-install` 对 **cli** 的发布 manifest 断言「真声明了两个原生
可选依赖」（issue #10 的根因是 manifest 与 esbuild external 两份清单漏抄）；`verify-sdk` 反向断言
**core 不再声明**它们（否则客户白装 40M 而拿不到对应能力）。真 spawn（含 chmod 自愈）由 cli 的 TUI e2e
与客户真跑覆盖——**发布物侧的 PTY 闸是已知缺口**，如实登记：宁可少一条判据，也不留一条调用已消失符号的
过期探针。

**可选依赖：原生依赖不进必需安装面（2026-10-23，GitHub issue #10）**

`node-pty` 与 `@trycua/cua-driver` 从 `dependencies` 移到 **`optionalDependencies`**（两个 manifest 都改）。
判据是两条**实测事实**：

> 演进（2026-11-05，内核边界收敛第 2 刀）：`@trycua/cua-driver` 的声明家随 CUA 适配器一起搬进
> `packages/computer-use/package.json`（core 不再声明它）；`scripts/build.ts` 的 `externalDeps()`
> 包清单同步加了 `computer-use`，union 语义不变。cli 的 `optionalDependencies` 仍由构建写回。

> 演进（同日第 3 刀）：`node-pty` 的声明家随终端能力包搬进 `packages/terminal/package.json`，
> union 清单同步加 `terminal`——同一条防洗漏的道理。

- `node-pty@1.1.0` 的 `prebuilds/` 只有 `darwin-*` 与 `win32-*`（win32-arm64 28M + win32-x64 30M），
  **linux 一个都没有** ⇒ linux 上装它必然落到 `node-gyp`（要 python + 编译链）。宿主在容器里
  `npm i -g @daluo/cli` 卡住的就是这一步，而那个容器**根本用不到 PTY**。
- `@trycua/cua-driver` 是平台分包（`exports` 只给 ESM 条件），缺省 `DALUO_COMPUTER_USE=off` ⇒
  不开就是零使用。

**语义边界（别读成「装不上就算了」）**：

| 情形 | 安装面 | 产品行为 |
|---|---|---|
| 常规 `npm i -g @daluo/cli` | **仍然会装**（npm 默认安装 optionalDependencies） | 不变 |
| `npm install --prefix <dir> @daluo/cli --omit=optional`（**容器就用这条**） | 不装、不碰编译链（实测 51M vs 167M） | 终端面板降级成**管道档**（`pty.ts` 的 `loadPty()` 返回 `null`，能力如实少三项）；`terminal` 工具报错并指向 `bash`；`DALUO_COMPUTER_USE=cua-driver` 时报错指路 |
| `npm i -g @daluo/cli --omit=optional` | **仍然会装**（npm 11 全局模式忽略 `--omit`，见下方演进） | 与「常规安装」完全相同——**这条不要写进任何文档** |
| linux 上想要真 PTY | 不带 `--omit=optional`，并装好 python + 编译链 | 与 mac 一致 |

**两条闸**（缺一条这个决策就会被无声改回去）：

- `scripts/check-module-hygiene.ts` 的 **P5**：`原生可选依赖` 清单里的包写在 `dependencies` ⇒ 红；
  同时 P1「未声明依赖」把 `optionalDependencies` 也算**声明**（否则把包挪过去就会误报幽灵依赖，
  而误报的后果正是「逼人挪回 dependencies」）。自检里三条都在（红 / 阴性对照 / 幽灵误报）。
- `packages/cli/src/doctor.ts` 的第 ⑧ 项 `optional-deps`：名字**从 manifest 的
  `optionalDependencies` 读**（不另立一份清单），只看能不能 resolve（`require.resolve` + `import.meta.resolve`
  双通道——`@trycua/cua-driver` 没有 `require` 条件，只走第一条会假红）；缺 ⇒ `warn` 且说清
  「这是 `--omit=optional` 的正常结果 + 怎么拿回来」，**不进退出码**（doctor 是报告不是门）。

`scripts/build.ts` 的 `externalDeps()` 现在返回 `{dependencies, optionalDependencies}` 两组，
`syncCliDependencies` 分别写回 cli 的 manifest，两组都进 esbuild 的 `external`（不进 bundle）。

**发布物的第二、第三个抄写点（2026-10-23，回归后补）**：`@daluo/core` 不是从源码树发的，而是从
`packages/core/dist` 发，那份 manifest 由 `build-sdk.ts` 的 `发布manifestOf` 现生成——**它原本只抄
`dependencies`**。于是把两个原生包挪进 optional 之后，发布物压根没声明它们：消费者
`npm i @daluo/core` 装不到 node-pty，终端**静默**降级（`loadPty()` 返回 null，产品照跑），
所有「能 import」的闸全绿。踩坑记两条，都是根因而不是补救：

- **清单必须同源**：`externalDepsOfCore()`（esbuild 的 `external`）与 `optionalDepsOfCore()`
  （发布 manifest）读同一份 `packages/core/package.json`；`external` 漏了它，esbuild 会把
  `@trycua` 这类能静态解析的平台包 **inline 进 1161KB → 1823KB 的产物**（实测差 660KB，且在宿主
  装了两份）。
- **验证要分两档安装面**：`verify:sdk` 的 consumer 原来带 `--omit=optional`（为省一次下载），
  于是「客户装完终端能不能起」这条 PTY 探针在新语义下**自相矛盾**（瘦装必无 PTY，却断言 PTY 起来）。
  现在：普通安装（不 omit）验「终端真起来」，**另加瘦安装一档**验「能 import 且如实降级到管道档」。
  探针的失败文案也分开了——「执行位没补上」与「模块根本没装」的下一步动作完全不同，混在一句里
  把排查带偏过一轮。

快判据 `packages/core/test/scripts/build-sdk-manifest.test.ts`（4 条，期望值从源 manifest 现读）；
端到端仍是 `verify:sdk`（dist manifest 逐字比对源 + 两档安装面各一条真探针）。

**`-g` 会忽略 `--omit=optional`（2026-10-23，GitHub issue #11，外部宿主实测 + 本机复现）**

同一个包、同一条命令，**本地模式生效、全局模式不生效**（npm 11.17.0 / macOS arm64）：

```bash
npm i -g --prefix /tmp/g @daluo/core@0.1.4 --omit=optional   # → node-pty 照装，130M
npm install --prefix /tmp/l @daluo/core@0.1.4 --omit=optional # → 没有 node-pty，13M
```

发布清单本身是对的（两份 manifest 的 `optionalDependencies` 都在）——这是 **npm 全局安装忽略 omit** 的
行为，不是包元数据问题。后果很具体：容器里 `npm i -g … --omit=optional` **装得下来也跑得起来**，
只是多 100M、且 linux 上照样要编译链——所以「装包验证通过」会一直绿着骗人。

处置：文档（`README` 的容器段、CHANGELOG）一律改成 `npm install --prefix <dir> --omit=optional` + 软链；
`verify-install.ts` 补两条硬判据——⑤b「瘦装必须真瘦」（`node-pty` / `@trycua` 不许出现在 consumer 里）、
⑥c「README 那条容器命令真成立」（`--prefix` 装出来真瘦 + `.bin/daluo` 真跑）。变异 2/2 真红（去掉任一处
的 `--omit=optional` ⇒ 对应判据红）。**每次 CI 不再复验 `-g`**：那要额外下载 130M，而这条是外部事实——
npm 改行为时按本节回来复核文档。

**没做的**（如实登记）：没做「按平台决定要不要装」（npm 不支持条件 optional）；linux 上仍要编译链
才能有真 PTY——这是 `node-pty` 上游没有 linux prebuild 的事实，不是本仓能绕的。

**许可证（2026-10-21 用户裁定 MIT）**：根 `LICENSE` + `packages/cli` / `packages/core` 各一份，
同一份标准 MIT 文本（`Copyright (c) 2026 daluo contributors`——仓里 `git config user.name` 是个邮箱，
没有真名可用，别编）。**发布物必须自带正文**：`@daluo/core` 从 `packages/core/dist` 发，而 npm 只
自动带**包目录**（也就是 dist）里的 LICENSE，源码树那份不在它的搜索路径上 ⇒ `build-sdk.ts` 负责
复制，`verify-sdk` / `verify-install` 各钉一条（变异：不复制进 dist / 移走 cli 那份 ⇒ 两条闸各自红）。
manifest 里写 `"license": "MIT"` 只是声明，没有正文等于没给授权条款。

**没做的**（如实登记）：① 版本号仍人工定（无 changesets / `npm version` 流程）；② 无 CI 发布流水线
（CI 已于 2026-09-21 撤，见下节）；③ `npm publish` 要 npm 登录 + `@daluo` scope 发布权限，**只能由
账号持有人做**，且发布前要确认 `npm config get registry` 是 `registry.npmjs.org`——npmmirror 这类
镜像**只读**，`publish` 会失败。

## CI（工作流）——2026-09-13 加，**2026-09-21 撤**

**为什么加**（当时的能力差距审计 A4）：唯一的闸门是本地 `.husky/pre-commit`，而它**可以被
`--no-verify` 绕过**；跨平台回归只能靠人肉发现——Windows 上「无沙箱回落把 shell 硬编码成
`/bin/bash` ⇒ 每条 bash 都 ENOENT」就是这么暴露的。

**当时的形态**（`已撤除`，此处留档是为了别把已经付出过的代价重新交一遍）：
- **CI 里不引入本机没有的步骤**：跑的就是本机那一条 `npm ci` + `npm run check`
  （typecheck + check:erasable + check:site + 全量测试——`check:templates` 已于 P6 退役）；`verify:sdk` 串在
  `check` 之后（ubuntu/windows 两档，它要连 registry 装 zod，故不进 `check`）。
- 矩阵 **ubuntu / windows / macOS 三平台全部阻塞**（macOS 于 2026-09-13 由 experimental 转阻塞：
  seatbelt 真跑在该平台绿过一次）。
- **运行依赖显式安装**：ripgrep（grep/glob 工具的运行依赖）+ bubblewrap（Linux 沙箱后端），
  Linux 上还要 `sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`——Ubuntu 24.04 起
  AppArmor 默认禁 unprivileged userns，不放开则 bwrap 装了也起不来（`sandbox-bwrap-real.test.ts`
  会如实 skip 并打印区分过的原因）。

**为什么撤**（2026-09-21，用户决定）：仓库是**私有**的，而 GitHub Actions 在这个账号上被计费卡死——
每次 push 的三个 job **根本没启动**，注解原文：`The job was not started because recent account payments
have failed or your spending limit needs to be increased`（顺手核了 09-20 那次，同一条注解）。
可选出路本可以「转 public 换免费额度」，但转 public 会把**内部项目名**（`sirius` 82 文件 / `Tianshu` 47 /
`hicode` 6 / `codemaker` 13 …）、**作者公司邮箱**（866 个提交）、以及对 **Claude Code 专有源码的逐章分析**
（`.scratch/cc-chapters/`）一起公开 ⇒ 用户选择**取消 CI、保持私有**。
（当次还按「公开前先清 key」扫过被跟踪文件 859 个 + 全部历史 4105 个 blob，结论见 `3b893c0`；
一处引用的第三方 Datadog 客户端 token 已打码。）

**缺口如实记**（撤掉之后少的是什么，别含糊）：跨平台信号只剩**本机 macOS 这一档**。
CI 当年真抓到过的类：Windows 路径语义（`!p.includes('/test/')` 在反斜杠下恒真 ⇒ 测试目录被一并扫描）、
Windows 上 `/bin/bash` 硬编码、Linux 沙箱的 userns 限制。**这些现在只能靠人肉或换平台手跑。**

**想恢复时（三条出路，都要仓库所有者动）**：① 解掉计费/额度——Free plan 的**私有仓每月也有
2,000 分钟**免费额度，若只是欠款或消费上限，解开即可（**未必需要转 public**）；② 自托管 runner
（私有仓免费）；③ 转 public——那就先按「公开前先清」的清单过一遍非 key 项（公司邮箱、内部项目名、
专有源码分析），那些不是加一行 `.gitignore` 能解决的。

**两条教训保留**（撤的是工作流，不是这两条）：
1. **闸的运行环境缺依赖 = 死闸，比没有闸更糟**——CI 自建立起 12/12 次全红就是因为 runner 没装
   ripgrep（所有 grep/glob 用例 error），而"恒红"会训练人忽略红。
2. **声明式约束必须有能真失败的检查**（与 CLAUDE.md「规则必红过」同一条）。

**本地闸不受影响**：`pre-commit` 仍跑完整 `npm run check`（这是撤 CI 之后唯一的自动闸）。

**2026-11-01 补记（撤 CI 的代价现形）**：在 Windows 开发机上真跑 `npm run check` 才发现它**起不来** ——
`scripts/typecheck.ts` 用 `spawn('npx')`，Windows 只有 `npx.cmd`，Node 20+ 无 shell 拒绝 `.cmd` ⇒ ENOENT；
绕过之后全量 vitest 81 条红（33 文件），其中 4 条是产品缺陷（JSONL 回滚在 win32 静默失败 / external hook
硬编码 `/bin/sh` / `listWorktrees` 正斜杠前缀比较 / ConPTY 无控制台崩 worker），另 4 道结构闸在 Windows 上
报 200 条假红或从未执行。**结论**：没有 CI 时，「唯一闸」必须**至少在两个平台上真跑过一次**才算存在；
这次把启动器改成 `process.execPath` + 仓内 tsc 绝对路径，并用 `.gitattributes`（`* text=auto eol=lf`）
把检出换行钉住。详见 `postmortem/0003-windows-parity.md`。

## 为什么 fork cordis 而不自研 / 不 npm 依赖

三个候选对比：

| 方案 | 结论 |
|---|---|
| npm `@deepseek-ai/cordis` | **否**。sirius-base 用它，上游 breaking change 会卡死整个项目（4.0.1→4.0.2 已在动） |
| 自研最小 ctx | **否**。用户决策"可以引框架，但希望 fork"。自研会重复 cordis 的 fiber/effect/waterfall 黑魔法，且不成熟 |
| **fork `@deepseek-ai/cordis`** | **是**。MIT、2693 行（cordis）+ 477 行（cosmokit）、dsh 已验证、有 arxiv 论文背书。fork 改名 `@daluo/cordis`，源码自己维护，不依赖上游节奏 |

### fork 范围（已复制到 `packages/cordis/` + `packages/cosmokit/`，见 engineering-skeleton.md）

- `packages/cordis/`：完整 9 文件 2693 行（context/events/fiber/logger/reflect/registry/service/utils/index）
- `packages/cosmokit/`：完整 6 文件 477 行（array/misc/string/time/types/index）
- cordis 运行时依赖仅 `@standard-schema/spec`（npm 真包，可装）+ `@daluo/cosmokit`（改名后，workspace 版本号匹配链接）；**core 的发布物两者都不声明**——运行时已内联，声明走 vendor（见下节「vendor 的运行时内联了，声明也必须内联」）
- 不 fork：loader/schemastery/include/hmr/timer/group/logger-console（cordis 的插件生态，`@daluo/cordis` 核心用不到，等需要再按需 fork）

### fork 后已完成适配（skeleton commit，见 engineering-skeleton.md）

1. ✅ 包名改名：`@deepseek-ai/cordis` → `@daluo/cordis`、`@deepseek-ai/cosmokit` → `@daluo/cosmokit`（含 src 内 import 批量 sed）
2. ✅ vendor 严格度：15 个 fork 源码文件头部 `// @ts-nocheck`（daluo 严格 tsconfig 下豁免，运行时 smoke 兜底）；单一根 `tsconfig.base.json` 一管到底
3. ✅ 源码直跑：各包 package.json `exports` 指向 `./src/index.ts`，bundler moduleResolution + `allowImportingTsExtensions`，不预构建 lib

### 发布物：vendor 的**运行时**内联了，**声明**也必须内联（2026-11-10）

**症状**（0.2.0 发布后、仓库外用默认 tsconfig 验收时抓到）：消费者 `import { AgentRunner } from '@daluo/core'`
直接编译失败——

```
node_modules/@daluo/core/index.d.ts(17,34): error TS2307: Cannot find module '@daluo/cordis'
… 共 12 条（agent/ hooks/ plugin/ session/ 各处）
```

**根因是两半只做了一半**：`build-sdk.ts` 的 `externalDepsOfCore()` 把 `@daluo/*` 从 external 里剔掉，
esbuild 于是把 cordis / cosmokit 的**代码**打进 `index.js`（正确：那两个包 npm 上不存在，源码直发）；
但 `tsc --emitDeclarationOnly` 产出的 `.d.ts` 里，`from '@daluo/cordis'` **原样保留**，
`src/index.ts:20` 的 `export { Context, Service } from '@daluo/cordis'` 就在其中。

**为什么不改成「发布 cordis 并声明成 dependency」**：运行时那份已经 inline 在 `index.js` 里了，
再让消费者装一份就是两个 `Context` 类 ⇒ `instanceof` 失效、插件注册表分叉。
内联必须**两面对齐**：实现内联 ⇒ 声明也内联。

**修法**：
- `packages/core/tsconfig.vendor.json`：从 `packages/cordis/src` + `packages/cosmokit/src` emit 声明到
  `dist/vendor/{cordis,cosmokit}/src/`（`rootDir` 上提到 `packages/`，两层一次编完）。
- `@standard-schema/spec` 只被 cordis 的两处 `import type` 用到（运行时零需求，不值得让客户多装一个包）：
  它是单文件声明、内部零 import，直接抄进 `dist/vendor/standard-schema-spec/`。
- `build-sdk.ts` 的 `rewriteVendoredSpecifiers()`：把 `.d.ts` 里的 vendored 裸说明符改写成指向
  `dist/vendor/` 的**相对路径**（按文件深度算，根 / 子目录 / vendor 内部三层各自不同）。
  与既有的 `rewriteDeclarationSpecifiers()`（相对 `.ts` → `.js`）合起来，声明树才自洽。

**为什么活了三个月没被发现**：`verify-sdk` 第 ⑦ 步的 tsc 带 `--skipLibCheck`，而那个开关恰好把
「`.d.ts` 内部解析失败」全咽掉——它只验证了手写的 `use.ts`，没验声明树本身。0.1.4 同样有 11 条
（实测），**这个缺陷从第一版就在**。判据已翻面：⑦ 去掉 `--skipLibCheck`，另加 ④b
「`.d.ts` 里的每个裸说明符必须是发布 manifest 声明的依赖、或 node 内置、或相对路径」——
比端到端 tsc 更早、更快地拦同类问题。两条都做过变异验证（关掉改写 ⇒ ④b 与 ⑦ 各自转红）。

**已知边界**：TypeScript 7（`tsgo`）对 `@types` 的自动包含与 5.x 不同——同样的消费者配置下
（装了 `@types/node`、tsconfig 不写 `types`），TS 5.9 全绿、TS 7.0.2 仍报 17 条 `NodeJS` 命名空间错误。
那是消费者的 `types: ["node"]` 配置责任，不是本次内联的问题，但升级到 TS 7 时要复核。

## 参考（学设计，不搬代码）

| 上游 | 学的点 |
|---|---|
| dsh（deepseek-harness） | cordis 用法、event-sourced 语义、plugin 组织——**设计参考** |
| codex-rs | `PluginManifest<Resource>` 泛型资源映射思路（声明式描述插件能力） |
| Tianshu-harness | 插件 zod manifest 校验 + 动态 import + 失败隔离思路 |
| sirius 主仓 | vendor Cordis 是正确方向（教训）；Effect 双栈是债（不引） |

## 三原则（承自 sirius-base，大罗宪法）

1. **会话真相 = 事件日志**（event-sourced）：一切状态从 append-only 日志 fold 重放，禁止日志之外另存真相快照。
2. **决策点可插拔**：工具执行前/请求前/错误处理等决策点经 `ctx`（cordis waterfall/事件），禁止硬编码 if 分支。
3. **执行用声明式编排**：主循环是 steps[] 调度器，禁止在 loop 里硬编码 overflow/compaction/fork/textLoop。

> 详见根 CLAUDE.md。三原则之外全是可替换实现（DI/provider/TUI/持久化后端）。

## 演进：共享产物的**跨进程文件锁**（2026-10-14，`G2-56`）

**缺口**：两件事都写**同一个共享文件**、而没有任何互斥 —— ①`tsc --incremental --tsBuildInfoFile <同一份>`
（两条 `tsc` 同时跑会把 buildinfo **交错写坏**：下一轮增量反而更慢，甚至读不回来）；②`scripts/code-graph.ts`
写同一个派生索引（而 `repo_graph` 会拿它当真回答结构问题 —— 写坏的索引比过期索引更难查）。

**落法**：新 `core/src/workspace/file-lock.ts` ——

- **独占创建**（`writeFileSync(…, { flag: 'wx' })` + 内容 `{ pid, token, at, 说明 }`）：无 TOCTOU 窗口；
- 抢不到就轮询等待，**到点明确报错**（`锁占用错误`，缺省 60s）—— **不**静默降级成「无锁跑」（那正是要防的）；
- 跑完**只删自己那把**（token 对得上才删：别人接管后 token 会变，删了就删掉活锁）；
- **陈旧锁**：按 `进程状态` **三态**判活（`process.kill(pid, 0)`）——只有 `dead` 才接管 + 出声；
  `alive` / `unknown`（EPERM、取不到进程信息、不支持的平台）一律**不接管**（宁可等超时，也不误删活锁）。
  **2026-10-19 修正**：此前用 `读进程信息 === undefined` 当死，而 `ps` 在 EPERM 下也返回 undefined，
  会把活锁误判成陈旧锁接管（实测 12 并发无互斥）；现在把「判活失败」与「确定死亡」分开。

**接线两处**：`package.json` 的 `typecheck` 改走 `scripts/typecheck.ts`（带锁跑 tsc、退出码原样透传、
`DALUO_TYPECHECK_LOCK_WAIT_MS` 可调等待上限）；`scripts/code-graph.ts` 的索引写入进同一把锁。

**边界（如实记）**：锁是**约定**不是强制 —— 绕过这两个入口直接跑 `tsc` / 直接写索引的进程不受约束。
判据 8 条（串行 / 抛错也放锁 / 等不到明确报错 / 陈旧接管 + 坏内容不接管 / 只删自己那把 /
EPERM 不接管 / 8 并发互斥 / 进程状态三态）。

### 收口：入口不许被**文档**教着绕过去（`P1-13`，2026-10-21）

上面那条「锁是约定」的边界留了一个洞：**规范文档本身在教人走旁路**。`CLAUDE.md` 的「开发规范」
（agent 与人的第一读物）写的是 `npx tsc --noEmit`，pre-commit 那一行写的是 `npm test && npx tsc --noEmit`
—— 实际入口是 `npm run check`（14 道闸 + vitest）。照着敲既不进锁、也不带 `--incremental`。

**实测（本仓，2026-10-21）**：同一条 `tsc --noEmit`，冷（无 buildinfo）**4.59s** / 暖（复用同一份，
另一个进程）**1.27s** ⇒ 3.6×。「每次全量」不是理论损失。

**落法**：新闸 `scripts/check-entry-commands.ts`（`check:entries`，注册表第 13 条）——
① 规范文档里带 `--` 的 `tsc` 命令必须带 `--tsBuildInfoFile`（`npm run typecheck` 天然通过）；
② `package.json` 的 `typecheck` 必须指向 `scripts/typecheck.ts`，且该脚本里**真的**调用
`带锁运行(...)`、**真的**把 `--tsBuildInfoFile` 当字面量传出去（认语法，注释里的词不算）；
③ 命令片段少于下限 ⇒ 闸门失效（空扫上「零违规」是真命题）。`CLAUDE.md` 三处同步改写。

**边界（如实记）**：只扫**规范性文档**（`CLAUDE.md`）。`TODO.md` / `spec/*.md` 里的
`tsc --noEmit` 是历史记述（记「当时怎么验的」），判红就是逼人改史料。真有人手敲 `tsc` 仍不受约束
——本闸管的是**口径**，不是执行。

### 一次假绿的自我更正（新闸的第一版）

`查接线` 最初用 `脚本源.includes('带锁运行')`。变异「把调用点改成另一个函数、注释里留着这个词」
**照样绿**——字面量匹配把注释也算成了证据。改成认语法（`CallExpression` + `StringLiteral`）后
M3 立刻真红，并把「只出现在注释里」写成永久判据。同族的教训在 `spec/policy.md` 末尾也记过一次：
**判据量的必须是它声称在量的东西**。

## 演进：e2e 单文件并发化（2026-10-21）

**缺口**：全量 `npm test` 的墙钟由**最长的那一个文件**决定。`packages/cli/test/tui-interactive-e2e.test.ts`
（65 个用例、4272 行）串行独占 **189.1s**，其余 478 个文件分摊到 6 个 worker —— 整仓 190s 里它一个文件吃掉 99%。
`maxWorkers` 调多大都没用：vitest 的并行粒度是**文件**，同文件内的用例默认串行。

**落法**：这些用例本来就是互相独立的（各自起一个 mock LLM 子进程 + 各自 tempDir，端口由子进程打印故随机），
并发安全只差一处——`tempDir()` 往**文件级数组** `dirs` 里塞、靠全局 `afterEach` 统一清。改成
`describe.concurrent` / `describe.skipIf(cond).concurrent` + 把清理挪到 `afterAll`（一次、且只在文件末尾）。

**判据**（e2e 单文件连跑 3 次，方差 <2%）：

| | 墙钟 | 用例 |
|---|---|---|
| 串行（改前） | 185.7s | 65 过 |
| 并发（改后） | 40.1 / 40.3 / 40.7s | 65 过 |
| 全量 `npm test` | **190s → 82s** | 5568 过 / 7 跳过 |

**三条踩过的坑（都别重犯）**：

1. **`onTestFinished` 在 concurrent 下归属错位**：vitest 靠 `getCurrentTest()` 找「当前用例」，并发时给的是
   **最近启动的那个**。实测后果：A 的清理挂到 B 上，B 收尾把 A 还在用的临时目录删了，A 读自己的记录文件报
   `ENOENT`（刀16 撞到，单跑恒绿 3.2s）。逐用例清理只能让用例自己 `finally`，批量清理只能 `afterAll`。
2. **选项式 `{ skip: cond }` 是盲区闸的黑洞**：`scripts/check-blind-spots.ts` 用 AST 抽 `skipIf(...)` 调用，
   选项式它扫不到 ⇒ 这条跳过点对闸**不可见**，且登记表里那条认领会立刻报 `stale-entry`（本次被 G10-19 拦下）。
   `skipIf` 必须留在调用形态上。
3. **`afterEach` 同样不能做批量清理**：并发下谁先结束谁就清全场，症状与 1 相同（互删目录）。

**边界（如实记）**：并发度仍是 `maxConcurrency` 默认 5，没往上调——12 核机器上 `maxWorkers` 占 50%（6 worker），
单文件再报高只会跟别的文件抢核。这轮只解决「单文件串行」，不动 worker 总数。

**补测（同日，`maxConcurrency` 从缺省 5 改到 8，**后来退到 4**）**：8 并发下该文件 30.0 / 30.6 / 30.8s，
但**全量墙钟没再变**（80.5s，与 82s 在噪声内）——说明 82s 已经不是「最长文件」决定的，而是「总负载 ÷ worker 数」
（累计 tests 345s / 6 ≈ 57.5s，再加 collect 与长尾）。再往下只能动 worker 数（2026-09-22 那批
`Test timed out in 30000ms` 的证据已经否决了满核）或减总负载（`gate-red-proof` 16s / `terminal` 12s 那批都是真跑
子进程与 `tsc`，不是配置能救的）。

**为什么又从 8 退到 4**：8 并发在**整仓负载下**（本文件 8 路 + 另外 5 个 worker 同时跑）出现偶发红——
两次 `npm run check` 各红一条**不同**的 TUI 用例：`刀19 /theme` 取到的还是启动日志（没有主题色）、
`刀46 46 列整帧行数` 23 ≠ 24（少画一行）。两条单跑 3/3 绿、重跑全量也绿 ⇒ 不是逻辑错，是「**帧还没画完就取帧**」：
8 路并发每路养一个 TUI 进程 + 一个 mock 进程，与其余 worker 叠加后把这台机器压过头。4 并发实测
单文件 **5/5 全绿**（51.7–56.8s）、全量 **3/3 全绿**（83–87s），只比 8 并发慢 3–5s。

这条翻面记下来的理由是它体现的取舍：本仓的硬约束是「闸不能因负载变红」（红了就逼人 `--no-verify`，
比没有闸更糟），所以宁可要 4 并发的 52s，也不要 8 并发 + 偶发红的 30s。**要更快就减总负载，不是加并发。**

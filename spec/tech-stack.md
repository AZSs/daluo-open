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
| 不进 `check` | 它是独立步骤 | `check` 必须离线可跑（`verify:sdk` 要走 registry 装 `zod`）；CI 撤除期间不进 `check`，2026-12-14 随公开仓恢复后仍串在 `check` 之后（见下面「CI（工作流）」节） |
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

> **0.7.0 的发版记录（2026-12-11，真跑输出）**：`release:pack` 全绿，构建戳 `c85494e7`。
> CLI 真装真跑：`daluo 0.7.0`，`--version` / `doctor` / 脚本化会话都通过；SDK 真装 `import('@daluo/core')`
> 导出面 **302**，瘦安装一致。npmjs 两包 `dist-tags.latest = 0.7.0`；仓库外从 registry 真装
> `@daluo/cli@0.7.0` / `@daluo/core@0.7.0` 通过（`daluo 0.7.0`、`core_exports 302`）。产物：
> `release/daluo-cli-0.7.0.tgz` + `release/daluo-core-0.7.0.tgz`。
>
> **0.6.0 的发版记录（2026-12-04，真跑输出）**：`release:pack` 全绿，构建戳 `3e6965a1`。
> CLI 真装真跑：`daluo 0.6.0`，`--version` / `doctor` / 脚本化会话都通过；SDK 真装 `import('@daluo/core')`
> 导出面 **301**，瘦安装一致。npmjs 两包 `dist-tags.latest = 0.6.0`；仓库外从 registry 真装
> `@daluo/cli@0.6.0` / `@daluo/core@0.6.0` 通过（`daluo 0.6.0`、`core_exports 301`）。产物：
> `release/daluo-cli-0.6.0.tgz` + `release/daluo-core-0.6.0.tgz`。
>
> **0.5.0 的发版记录（2026-12-03，真跑输出）**：`npm run release:pack` 全绿——
> `verify:install`「@daluo/cli@0.5.0 真装真跑（bin: ./dist/run.js）；--version / doctor / 脚本化会话都通过」；
> `verify:sdk`「@daluo/core@0.5.0：载荷干净 / 普通 node 可 import / 类型可解析；瘦安装导出面 291 个与普通装一致」。
> 产物：`release/daluo-cli-0.5.0.tgz` + `release/daluo-core-0.5.0.tgz`。
> **已发布到 npmjs**（`--registry=https://registry.npmjs.org`，两包顺序无关）：`@daluo/cli@0.5.0`、`@daluo/core@0.5.0`。
> 发布时踩到并修掉一条发版级缺陷：`bin` 写成 `./dist/run.js` 会被 **npm 11** 判 invalid 并静默移除（旧版只是 normalize），
> 修成 `dist/run.js` 后 registry 上的 `bin: { daluo: dist/run.js }` 正确；仓库外真装验证 `daluo --version` → `daluo 0.5.0`，
> SDK 真装 `import('@daluo/core')` 导出面 296 个。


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
（检查工作流已随公开仓恢复，见下节；发布仍人工）；③ `npm publish` 要 npm 登录 + `@daluo` scope 发布权限，**只能由
账号持有人做**，且发布前要确认 `npm config get registry` 是 `registry.npmjs.org`——npmmirror 这类
镜像**只读**，`publish` 会失败。

## CI（工作流）——2026-09-13 加，2026-09-21 / 2026-11-23 撤，**2026-12-14 随公开仓恢复**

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

**本地闸不受影响**：`pre-commit` 仍跑完整 `npm run check`；2026-12-14 起远端检查工作流恢复，两者跑同一条链
（撤 CI 期间它是唯一的自动闸，这个事实仍成立）。

**2026-12-14 补记（随公开仓恢复）**：仓库主入口迁到公开的 `AZSs/daluo-open` 后，Actions 在 public 仓
免费，本节记的「私有仓计费卡死」前提消失 ⇒ `.github/workflows/check.yml` 恢复 **push（main/master）/ PR /
手动** 触发。形态与撤除前那版一致：`npm ci → npm run build → npm run check`，跑的就是本机那条
`npm run check`，没有第二套命令。本节上方的三条恢复出路（计费、self-hosted、转 public）至此按第三条走通；
「公开前清非 key 项」的边界仍留档在此，不再阻塞检查工作流。

**checkout 必须完整历史（`fetch-depth: 0`）**：`check:site` 对着页脚声明的基准 commit（如 `3efdfa5`）
核引用与摘录，`check:budget` / `check:architecture` 的棘轮对照 `HEAD` 那一版账本——都是 `git show <commit>`。
默认 depth=1 的浅克隆取不到这些 commit，2026-12-14 首次 CI 就因此红在 `check:site`
（旧路径 `packages/core/src/lsp/diagnostics.ts` 的 ENOENT）。这不是测试不稳，是**闸的运行环境缺前提**。

**CI 跑 macOS（`macos-14`），不是 Linux**：2026-12-14 在 GitHub 托管 runner 上连续实测 24.04 / 26.04：
`sysctl kernel.apparmor_restrict_unprivileged_userns=0` 虽返回成功，bwrap/unshare 仍起不来
（第四/五轮 CI `49206024807`、`49210349215`）；此外 sandbox 三组用例本身带 Darwin 假设（seatbelt
profile 断言 `/private/tmp`、注入链只设 darwin/win32），在 Linux 上会红。CI 先与开发机对齐，保证
干净检出的 typecheck/闸/测试真的跑起来；Linux/Windows 形态仍靠人肉或换平台手跑——与本节既有的
跨平台缺口是同一笔账。要扩到 Linux，先让这批用例平台中立（`skipIf` / 注入 `linux` 链），再换 runner。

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

> 这一节已迁出（2026-11）：正文见 `tech-stack-history.md`（同名小节）。

## 演进：e2e 单文件并发化（2026-10-21）

> 这一节已迁出（2026-11）：正文见 `tech-stack-history.md`（同名小节）。

## 演进：依赖锁走 `npm ci` 判据（`P2`，2026-11-19）

**缺口（研究结论）**：`verify-install.ts` 的仓库外 consumer 用 `npm install --package-lock=false` 装
tarball——两个盲区：①**从不生成/校验锁**，"发布物依赖闭包与 manifest 同步"没有判据；②`npm install`
会按需改写锁/树，**装上了不等于装的是锁里那份**。若存发布物走 hash 锁 + `--require-hashes`（更紧）。

**做法**（`scripts/verify-install.ts` + `scripts/install-lock.ts`）：
- consumer 流程改为 **①`npm install --package-lock-only`**（由 manifest 生成发布物依赖闭包的锁）→
  **②哈希锁** → **③`npm ci --omit=optional`**（lock 与 package.json 不一致会**直接失败**——这正是
  "锁与 manifest 同步"的判据）→ **④再哈希，必须一字不差**；被改写即红并给出前后指纹（`锁未被改写`）。
- `--omit=optional` 瘦装、tarball 内 manifest 断言、`.bin` 真跑、`--smoke` 冒烟全部保持；
  `--prefix` 容器形态那条仍用 `npm install`（空目录直接装 tarball，没有锁可依）。

**判据 / 真实验收（本机 2026-11-19 真跑）**：
`node scripts/verify-install.ts --smoke` ⇒ `生成 consumer 锁（--package-lock-only）… / 安装（仓库外
consumer，npm ci，依赖走 registry）… / 容器形态（--prefix + omit）：真瘦 + .bin/daluo 真跑 /
冒烟（--smoke）：--version / doctor / 脚本化会话都通过 / ✓ 装包验证通过：@daluo/cli@0.2.1 真装真跑`。

**边界（如实记）**：①consumer 锁是**每次由 manifest 现生成**的，所以"锁未被改写"验的是 **`npm ci` 的
行为**（不按需重解析），不是仓库根 `package-lock.json` 的完整性（后者的 integrity 由 npm + 根安装保证，
另见根实现成依赖）；②`npm ci` 需要 registry 可访问（本脚本本就要下载依赖，不新增网络前提）；
③该脚本**不在 `npm run check` 链**（真装包要下载 100M+，pre-commit 不做），由 `release:verify` /
发版前跑——所以判据的真实性靠"发版前必跑 + spec 记录真跑输出"，而不是每次提交。

**测试**：`test/scripts/install-lock.test.ts` 2 例——同内容指纹通过；内容变了报「改写了 package-lock.json
… 不可复现」并给前后指纹；空指纹（没生成锁）报错而不是通过。

## 演进：构建原子化 + 包发现 + CI（issue #71 / #55，2026-11-19）

**问题**：
- **非原子**：`scripts/build.ts` 先 `rm -rf dist` 再构建，中途失败留下半成品；依赖并集写回
  `packages/cli/package.json` 也发生在构建前（失败会留下已改写的 manifest）。
- **硬编码包名**：external 并集写死 10 个包名，新增带外部依赖的 `packages/*` 忘了改就缺依赖
  （只有手跑 `verify-install` 才暴露）。
- **BUILD-STAMP 空转**：只有 `.scratch/serve-public/make-cloud-bundle.mjs` 一个消费者。
- **没有 CI**：全部门禁只在 `.husky/pre-commit`，`git commit --no-verify` 一次绕过（issue #55 提出；
  2026-11-19 曾加回仓库级 CI，2026-11-23 又按用户决定撤掉——理由见本文上方「为什么撤」节）。

**做法**：
- **原子构建**：先建到 `dist.tmp`（bundle + web + 构建戳都在里面），**全部成功之后**才把依赖并集
  写回（manifest 用「临时文件 + rename」原子写），最后 `dist → dist.old`、`dist.tmp → dist` 换名并删旧。
  失败 ⇒ 删 `dist.tmp`、旧 `dist` 与 manifest 一字不动（已用「弄坏 web 构建再跑」实测：exit 1、
  dist/manifest 哈希不变、无残留 `dist.tmp`）。
- **包发现扫目录**：`externalDeps()` 扫 `packages/*/package.json`；例外只剩 `不打包进CLI` 表（目前只有
  `web`：前端由 vite 单独构建），且例外必须 `private`（不是发布物）、否则 build fail loud。
- **BUILD-STAMP 有消费者**：`scripts/verify-install.ts` 打包后从 tarball 读 `dist/BUILD-STAMP`，与当前
  `HEAD` 不一致即拒（「dist 停在旧提交」在发布前暴露）；取不到 git 时跳过并出声。
  **运行时也有一个**（2026-11-25）：跑构建产物时（旁边有 `BUILD-STAMP`）从 dist 向上找 `.git`、取 HEAD 比对，
  不一致就往 stderr 提一句「是从旧提交构建的，跑 npm run build」（`DALUO_NO_STAMP_CHECK=1` 可关）。
  三条判不了的情形一律**静默**（源码直跑 / 全局安装无 `.git` / 空戳）——「查不到就报警」是噪音不是保护。
  为什么加：当天真事故，旧 dist 静默跑了 `daluo tools`，exit 1，第一反应是「产品坏了」（`cli/src/build-stamp.ts`）。
- **仓库级 CI：2026-11-23 撤除，2026-12-14 随公开仓恢复**。issue #55 那版曾加 `.github/workflows/check.yml`
  （push master + PR：`npm ci → npm run build → npm run check`）与同形守卫 `ci-workflow.test.ts`。
  私有仓时代两者都删了（Actions 计费/额度卡死，09-21 第一次撤 CI 的原因，见本文「为什么撤」节）。
  迁到公开 `AZSs/daluo-open` 后 Actions 免费，`check.yml` 恢复 push（main/master）/ PR / 手动；
  `ci-workflow.test.ts` 仍删（它的判据是「工作流文件存在且形状对」，由 `check:completeness` 与评审覆盖）。
  本地 pre-commit 仍是**提交时**唯一的自动闸；远端在 push 后跑。

**边界（如实记）**：CI 恢复后测试面是 **macOS（CI + 本机 pre-commit）**；Linux 仍因托管 runner 的
userns 限制与用例的 Darwin 假设而缺席；Windows 仍只有「打包 workflow」跑构建，不跑测试。
Windows 路径语义/ConPTY、Linux 沙箱这类回归依旧靠人肉或换平台手跑。这条缺口缩小了，但没有归零。

**测试**：`build-externals.test.ts`（真实仓并集 ⇄ manifest 一致；夹具新增包被自动纳入；负控：
缺依赖时报缺失；例外必须 private）；构建失败原子性用「弄坏 web 再跑」的实测探针（见 2026-11-19 的
commit message）。CI 撤掉后不再有 workflow 守卫判据。

## 演进：发布防护 + tracked 体积闸（issue #72，2026-11-19）

**问题**：
- **发布面**：9 个包没有 `private: true`（只有 cli/core 带 publishConfig）——一次手滑的 `npm publish`
  会把内部协议层与上游 fork（`cordis`/`cosmokit`/`protocol`）发到公共 registry；其中三个还没有 LICENSE。
- **过程产物**：tracked 总量 69.71MB，`.scratch/` 占 47.24MB（~68%）；既有清理机制只有 TODO 归档、
  行数/单文件体积棘轮，**没有目录总量闸**——clone 体积、全仓搜索、agent 上下文成本都被它吃掉。

**做法**：
- 7 个内部包补 `"private": true`（`cordis`/`cosmokit`/`protocol`/`server`/三个 plugin）；`cli`/`core`
  的 publishConfig 补全 `registry + access:public`（发布面显式）。
- 新增 `scripts/check-publish-guard.ts`：非 private 包必须有 `publishConfig.registry` +
  `access:public` + 包内 LICENSE；private 包由 npm 机械拒发布（`npm publish --dry-run` 实测
  `Skipping workspace … marked as private`）。扫描面下限 10 包 + 内建自检（合法不红、违规必红）。
- 新增 `scripts/check-tracked-budget.ts` + 账本 `scripts/tracked-budget.json`：按 `git ls-files`
  的真 tracked 字节判「总量 + 分项（`.scratch/`、`spec/`、`TODO-archive/`）」；超限指出该清哪个目录；
  `--tighten` 把上限收紧到当前实测（**只降不升**，向上放必须显式改 JSON 并留 note）。扫描面下限 100 文件 + 内建自检。
- 两道闸都进 `npm run check` 链 + `gate-registry`（各自带「违规样本 ⇒ 变红」夹具，`check:gates` 每次真跑）；
  `MIN_注册表` 19 → 21。

**边界（如实记）**：体积闸判的是**已 tracked** 的文件（未入仓的产物不算、也不该被它管）；账本上限留了
~5MB 余量给正常增量，真正膨胀时靠 `--tighten` 收紧而不是「反正没过线就不管」。发布防护是**仓库内**的
机械闸，registry 侧的 token 权限/2FA 属外部配置，不在本闸范围。

**测试**：`publish-guard.test.ts`（自检、判定三态、真实仓全包合规）；`tracked-budget.test.ts`（自检、
判定两 kind、真实仓在账内、负控 +10MB 会红）；`check:gates` 的两条夹具真跑（违规 ⇒ exit 1、合法 ⇒ 0）。

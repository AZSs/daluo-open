# 01 · 前代工程骨架对照（sirius vs sirius-base）

Type: research
Status: resolved
Blocked by:

## Question

系统对照两个前代项目的**工程骨架**，产出**事实报告**（facts，非 daluo 的设计结论；禁止把前代做法当成 daluo 应当照搬的方案，骨自造）。它是 02/03/04 决策 ticket 的事实输入。对照维度：

1. **repo 组织**：workspaces/monorepo 成员与包放置；vendor/fork 代码如何被主仓引用（sirius 主仓 vendor Cordis 的方式 vs sirius-base 用 npm 包的方式）。
2. **tsconfig 体系**：上游/vendor 代码的严格度如何被对待——前代自己核心严格，fork 进来的宽松源码怎么处理（豁免/收严/隔离）。
3. **依赖与构建**：fork 以预构建 lib 还是源码直跑被引用；moduleResolution；依赖声明方式。
4. **scripts 契约**：test / typecheck / check 如何委托到包；CLAUDE.md 要求的零容忍 typecheck 是否真的被执行、何时失守。
5. **纪律 hook**：pre-commit 用什么机制（husky / native / 无）；哪些纪律被绕过了（如 sirius-base 手动 check FAIL 的教训）。
6. **spec 组织**：spec 目录布局、命名、与代码同 commit 的实际执行；TODO.md 如何维护。

两个源目录：`/Users/zhangzhi/Documents/myproject/sirius`、`/Users/zhangzhi/Documents/myproject/sirius-base`（只读，勿改）。

## Asset

产出报告写 `.scratch/daluo-skeleton/research/01-predecessor-skeleton-compare.md`。最终返回 = 各维度事实摘要 + 对 02/03/04 决策的**输入要点**（哪些事实约束了决策，但不下结论）。

## Answer

已解决（research subagent `research-predecessor`，2026-09-07）。完整事实报告 → `../research/01-predecessor-skeleton-compare.md`。

**关键事实**：
- repo 组织：sirius 把 vendor Cordis 源码内嵌进 `@sirius/sdk`（`src/engine/cordis/` 9+6 文件）+ exports 包子路径 + self-reference 消费，无 npm cordis；sirius-base 用 npm `@deepseek-ai/cordis@^4.0.1`，但 205 处 import 遍布 38+ 模块 + 至少 6 处 `declare module` augmentation，渗透成结构依赖。
- tsconfig：sirius 逐包自持、vendor 用**逐文件 `@ts-nocheck`** 豁免（16 文件），类型契约靠用方 `declare module` 补回；sirius-base 单根 tsconfig（strict+noUncheckedIndexedAccess+bundler），npm 包靠 include 天然隔离。两代都靠 augmentation 补 cordis 的 ctx/事件类型。
- 构建：sirius 本地源码直跑 .ts、发布才出 dist；sirius-base 连自身都 `node src/*.ts` 直跑（Node22 type stripping），exports 指源码 .ts，npm 依赖走预构建 lib；sirius-base 双锁文件（npm+bun）混乱。
- scripts：sirius root typecheck=`tsgo --noEmit` 全 workspace、root test 显式禁止；sirius-base root 薄委托 + sdk check=typecheck(tsc)&&vitest&&check-completeness（子串扫「留口/TODO/stub」即 exit 1）。
- **纪律 hook（对 04 最关键）**：sirius 只有 husky pre-push（校验 bun 版本 + typecheck），commit 无检查、CI 全 `if:false` 禁用；sirius-base **无任何 git hook、无 CI**——AGENTS.md 声称纪律但无强制机关。实测 HEAD 上 check-completeness 就 FAIL（3 处 py-types 注释讨论 "stub" 被子串误报）而照样提交。
- **spec 脱节机制根因（对 04 最关键）**：complete-gap 标注是人工/~估算、口径不统一（有的目录全量、有的认领子集）、回填只更新自己行不重扫全局；check 三件套**从设计上不覆盖 spec 标注**。feedback 655 行已实现、表标 ❌0 行；e2b ~1489 行实现、表标 ❌0 行。
- spec 组织：sirius `specs/` 186 平铺 md = 历史决策档案（独立 docs commit 回填）；sirius-base `spec/` 72 平铺，feat 后紧跟 docs 回填 commit（A39=57=32 feat+25 docs，非 CLAUDE.md 记的 55）。
- 单包 vs 多包：sirius-base 一包收所有能力（src 50 平铺目录）；sirius 拆 14 包逐包自持。**daluo 的「fork 独立成 workspace 包」无前代先例，严格度/豁免边界需自定。**

**对 02/03/04 的输入要点**：hook 若子串误报会退化成人人绕过（04 要防）；spec 同步前代无「同 commit」成功先例、都是 docs 回填（04 若要同 commit 需自建强制）；vendor 严格度两条路各有副作用、@ts-nocheck 或 include 隔离都可行、augmentation 补类型绕不开（03）；「零容忍 typecheck」在 monorepo 实际是逐包裁定（03）；check 要覆盖 spec 标注须机器从源码生成、不能手工估算（04）。

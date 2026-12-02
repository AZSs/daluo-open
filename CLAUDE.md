# CLAUDE.md — 大罗（daluo）

大罗是重做 sirius 的**自研 agent 产品**。彻底换血——不复刻 MiMoCode / deepseek-harness / sirius-base 的实现，只把它们的教训吸收进来，长自己的骨。dsh / codex / Tianshu / 旧 sirius 都是**参考**，不是基座。

## 为什么重做（背离清单——防重蹈，必须读）

前两代（sirius 主仓 / sirius-base）的技术债，正是大罗要根治的：

1. **loop 硬编码 overflow/compaction/fork/textLoop 分支** —— sirius-base 与主仓都违反了自己 CLAUDE.md 的禁忌。大罗：分支必须是 Step 不是 if。
2. **双 DI 体系并存** —— 主仓 Effect Context.Service + vendor Cordis 双栈桥接；sirius-base 用 npm cordis 却渗透成结构依赖。大罗：**唯一 DI = fork 的 `@daluo/cordis`**，不引第二套。
3. **碎片化补丁 + spec 脱节** —— sirius-base 430 commit 里 A39 独占 55 个，complete-gap 行数与实际严重不符、check 脚本 FAIL。大罗：**spec 与实现同 commit 同步**，check 靠 pre-commit hook 强制，不靠自觉。
4. **产品层空壳** —— sirius-base 承诺 50+ provider 只做了 1 个、无 TUI。大罗：**先做最小可跑闭环，不铺空壳**。
5. **SQLite 渗透成第二真相** —— sirius-base 承诺 JSONL、实际 session_events 进 SQLite。大罗：事件日志唯一真相，禁 SQLite 当真相。

## 定位

- **核心先行 → 长成完整产品**：核心（event-sourced + 决策点 + 声明式编排）先行并验证，再长成完整产品（CLI/TUI/server/…）。每一步都要能真正运行，不做空壳。
- 命名：产品名**大罗**，CLI/包 `daluo`，scope `@daluo/*`。

## 三原则（不可变约束）

1. **会话真相 = 事件日志**（event-sourced）：一切状态从 append-only 事件日志重放（`fold`）得到，禁止日志之外另存「真相快照」。
2. **决策点可插拔**：工具执行前、请求前、错误处理等每个决策点留拦截口（经 `@daluo/cordis` 的 `ctx`）。
3. **执行用声明式编排**：主循环是 steps[] 步进调度器，禁止硬编码 overflow/compaction/fork/textLoop 分支。

> 三原则之外全是可替换实现：DI、provider、TUI、持久化后端，都不构成约束。

### 原则 1 的豁免：进程内运行态（二等公民）

原则 1 约束「会话领域态」（需崩溃恢复、跨进程续跑的一等公民：消息/goal/task/subagent descriptor）。进程内运行态（后台任务 registry、传输会话、进程内缓存）**进程死即灭、不需冷恢复**，天然不该进日志。

区分标准：**能不能从日志重放重建**。
- 能 → 可丢弃派生态（缓存），但必须与全量重放等价（有测试保证）。
- 不能 → 进程内运行态，豁免进日志，但必须声明「非会话真相，进程内可丢弃」，不得被当作真相读写、不得参与 fold/snapshot/compaction。

## 技术栈（详见 `spec/tech-stack.md`）

| 层 | 选择 |
|---|---|
| 运行时 | Node.js ≥ 22 |
| 语言 | TypeScript（strict + noUncheckedIndexedAccess） |
| 测试 | vitest |
| 类型检查 | `npm run typecheck`（零容忍；唯一入口——带跨进程锁 + 共享 buildinfo） |
| 运行时校验 | zod（`z.infer` 单一来源） |
| 插件化/DI | **`@daluo/cordis`（fork 自 `@deepseek-ai/cordis@4.0.2`，含 `@daluo/cosmokit`）** |
| LLM transport | 自研（fetch + eventsource-parser） |
| 持久化 | JSONL（append-only，事件日志唯一真相） |

## 跨模块禁忌（架构红线）

- [红线] 禁止在事件日志之外另存「真相快照」——任何新状态必须由 `fold` 推导。
- [红线] 禁止 result-sourced（先跑后落库）——事件先追加，投影后推导。
- [红线] 禁止为决策点引入第二套 DI——唯一 DI 是 `@daluo/cordis`，不引 Effect-TS、不自实现分发器。
- [红线] 禁止在 loop 里硬编码 overflow/compaction/fork/textLoop 分支——它们是 Step，不是 if。
- [红线] 禁止 SQLite / 其他存储**当事件真相**——JSONL append-only 是唯一事件日志；搜索/索引只读派生，不存真相。**注意**：禁的是「当真相」，不是「引入 SQLite」——只读派生索引（含 SQLite/FTS）是允许的可替换实现，判据「删掉它会不会丢信息」+ 约束见 `spec/derived-index.md`。claudecode 纯 JSONL，codex/dsh/Tianshu 均引 SQLite 但仅作派生投影；真正踩坑的只有 sirius-base（`session_events` 表成第二真相）与 sirius 主仓（SQLite 即唯一真相）。
- [红线] 禁止伪造上游血统——注释里写「fork 自 @deepseek-ai/cordis@4.0.2 / 参考 dsh」是事实溯源，但不得出现「我们跟 dsh 一致」这种把参考当依赖的表述。
- [红线] **产品层（含 TUI）可以复刻；内核不可以**（2026-11-03 立，**2026-11-26 用户澄清**）
  - **可以复刻**：`packages/cli` 的 TUI、`packages/web` 的界面 —— 它们是**产品层**。行为、交互、
    结构（选中/渲染缓冲/帧差分这类）都允许逐字对齐，也允许按许可复刻源码（web 皮肤按 MIT 从 dsh 复刻，
    放 `packages/web/src/dsh-ui/`，来源 + tag + 许可随代码）。
  - **不可以复刻/照搬**：**内核** —— 事件真相（append-only 日志 + fold）、steps 调度器、DI（`@daluo/cordis`）、
    工具契约（`SessionEvent` / `Tool`）、以及各类决策点。内核只能是自己的。
- [红线] 事件契约（`SessionEvent` zod schema）是基座第一块石头，改它必须先改 spec + 测试。

## 开发规范

- **TDD**：测试先行，先写测试后写实现。
- **设计 spec 要带「用户故事 + 编号验收场景」**（`D-01`，2026-11-26）：新写/大改的设计 spec 必须有
  `## 用户故事`（一句「作为…，我要…，以便…」）与 `## 验收场景`（`AC-1`、`AC-2`… **从 1 连续**），
  且每条 `AC-n` 都在**测试标题**里以 `[AC-n]` 字面量被引用。模板见 `spec/spec-template.md`，
  闸是 `npm run check:spec-scenarios`。**新设计的 spec 要自己加进该闸的 `必需场景的spec` 清单**——
  「哪份算设计 spec」做不到机检，靠这条纪律 + 评审；老 spec（历史/调研/上游对照）不追认。
  为什么：判据写成散文时「有几条、编号连不连续、有几条真被测试钉住」全靠人读，写进 spec 却没人验的
  验收条件读起来像验过了。
- **spec 先行 + 同 commit 同步**：改架构/选型前先落 `spec/`，改完**同一次 commit** 更新 spec——不许 spec 与代码分叉（sirius-base 教训：spec 行数标注失真，spec 与代码分头提交）。**枚举/清单不复述**：扩展名表、验证命令模式表这类常量，spec 只点符号名（`DOC_EXTENSIONS` / `DEFAULT_VERIFY_PATTERNS`），清单以代码为准——复述过的枚举必然漂（2026-11-11 实测：`a2-plan-goal.md` 的模式表漏了 `node --test` 与 `verify: true`，没有任何闸能抓到）。
- **typecheck 零容忍**：`npm run typecheck` 必须 0 错误。**它是唯一入口**（→ `scripts/typecheck.ts`：跨进程锁 + 共享 `node_modules/.cache/tsbuildinfo`）——手敲 `tsc` 绕过锁，两条并发会把 buildinfo 交错写坏（下一轮增量反而更慢），而没有任何一层会报。`check:entries` 闸盯着这句话别写回去。
- **test 全绿才提交**：vitest 全绿才允许 commit。
- **pre-commit 强制**：`npm run check`（typecheck + 全套静态闸 + vitest）用 git pre-commit hook 强制执行——不许像 sirius-base 靠手动（手动会失守）。
- **一次到位，不留技术债**：不做「简化版 + 后续修补」。补丁式碎片化会把大罗变成「更碎的 sirius」，失去重做意义。
- **每完成一个阶段单独提交**：一个 commit 只做一件事，但**不把一个完整能力拆成几十个碎片 commit**（sirius-base 教训：A39 一个项 55 个 commit）。
- **TODO 即更新（硬要求）**：**每做一个需求/能力，都必须在 `TODO.md` 里标记**——不勾等于没做完。
  - 时机：与实现**同一次 commit**，不是事后补、不是攒着一起补。
  - 内容：条目写清「做了什么 + 验证方式」（测试数 / commit hash / 真实验收结论），让 TODO 能独立回答问题「这个能力凭什么算完成」。
  - 为何是硬要求：这条已**实际失守过**（T1 `867b79a`、T2 `e33c9b3` 两次提交都漏了 TODO，事后才补）。所以它不靠自觉——提交前先 grep 一眼本次能力是否已在 TODO 里。
- **断言先取源（硬要求）**：写「某系统 / 某人有 / 没有某行为」时**就地给证据**——`文件:行号`、可复现命令、或探针输出；给不出的写「未核实」，**不写成事实**。
  - 为何是硬要求：2026-09-13 一次会话内从记忆里断言 daluo 自身行为 **4 次全错**——说 peer 没有权限通道（实为直接继承 Lead 的 `askUser`/`askQuestion`，`runner.ts:398-402`）、说运行中解散会丢写（实为已拦 `TEAM_MEMBER_RUNNING`，`service.ts:910-912`）、说临时成员 tmpdir 跨项目撞名（实为已按项目哈希分桶，`peer.ts:88-107`）、把「6 次误拒」当已修（实为 4 次 MSYS 写法 + 2 次本就该拒）。错法一致：**把通用情况当当前事实**。
  - 怎么做：「更小心」不算修法（靠自觉性的约束不可靠）；这条也**做不到机检**（自然语言断言没法判），故落成**写作动作 + 评审可见**：结论句紧挨证据指针。写法样例见 `spec/claude-reviews-claude.md`（17 章每条论断都带 `文件:行号` 或可复现命令）。
- **规则必红过（硬要求）**：新增或修改任何闸（检查脚本、快照、断言、结构门）**必须附一次「塞违规样本 → 它变红」的记录**，写进 commit message；**没红过不算加过这条闸**。
  - 为何是硬要求：claudecode 的 `bootstrap-isolation` 规则自述只查 `./` 与 `/` 前缀 → `state.ts` 两处运行时导入长期逃过检查；本仓 `check:erasable` 原 `ROOTS` 只有 `packages` → 而 8 条 `node scripts/*.ts` 直跑命令（`build`/`verify:sdk`/`api:surface`/`tool:usage`…）下的 scripts 里写 `enum` **能过闸却会在运行时崩**（探针复现后修）。
  - 怎么做：闸要**自证能失败**。`check-erasable` 已内置两道——①自检：拿已知非法的 `enum` 跑一次 strip，没抛错即报「闸门失效」（退出码 **2**，与「发现违规」的 **1** 区分）；②扫描数下限：防「空集上的真命题」（扫到 0 个文件也会打印 ✓ 的假通过）。新增闸照此办理。（第二道先例：`check:templates` —— 抓 `ui.ts` 里嵌进模板字面量的 CSS/HTML/JS 中**没转义的反引号**，判据是「模板提前闭合」而不是「找游离反引号」；后者要写文本状态机，本仓实测**误报**（中文注释里的单引号会把它带跑偏），改成「收尾必须在行首」也不行——本仓有 19 处正当写法把收尾写在行中。）
- **提交前检查清单**（五条都要满足才 commit）：
  1. `npm run check` 全绿（typecheck + 确定性测试，**不含**真实冒烟）；
  2. 本次能力已在 `TODO.md` 标记 + spec 已同步；
  3. 无「留口 / stub / 后续接」残留（源码 grep 确认）；
  4. 若本次动了闸（检查脚本 / 快照 / 断言 / 结构门），commit message 里**有「违规样本 → 变红」的记录**（含退出码）。
  5. 若本次修的是**已跑出去的缺陷**（用户/下游踩到，或真跑验收才暴露 —— 不是开发期自检抓到的），
     按 `spec/postmortem.md` 的六段体例补一篇 `postmortem/NNNN-*.md`，**时间线每条带一个可机验证据**。
- **真实冒烟与提交分离**：真实 LLM 测试（`*.smoke.test.ts`）非确定，**不进 pre-commit**（会随机误拦，逼人 `--no-verify`）。用 `npm run test:smoke` 单独跑，用途 = 验收证据（改完跑一次，结论记入 TODO）。
- **测试并发缺省 50% 核**（`vitest.config.ts` 的 `maxWorkers`；`DALUO_TEST_MAX_WORKERS` 可覆盖为 `100%` 或整数）。
  为什么不用满核：本仓测试大量起真子进程（CLI/server/terminal/bash e2e、各起一次 `tsc` 的 `api-surface`），
  用满核在**共享机器**上会与 Codex app、编辑器文件监听、别的会话的重脚本叠乘 ⇒ load 冲到 18–28、
  全量 vitest 出现**成批** 30s 超时（同一批用例单跑恒绿）；实测两者墙钟差 ≈ 2s（42.6s vs 40.8s，12 核），
  即「用满核」买不到速度、只买到争用。**同一时间只跑一个重活**（check / smoke / 别的会话的批量任务不叠）。
  2026-10-14 又复现一次（留档）：同一份**只改了文档**的树连跑两次全量都**成批 30s 超时**
  （第一次 19 个文件失败、第二次 23 个，**全是 timeout、零断言失败**；其中一次 `collect 3547s`、总时长 3627s），
  而**负载回落到 load ≈ 5 之后同一份代码 65s 全绿**。当时机器上有常驻的终端安全 / EDR 服务吃 ~24% CPU
  （文件与 socket 被内核钩子拦，会把 fs/socket 密集用例的耗时成倍放大）。⇒ **遇到成批 timeout 先看
  `uptime` 与在跑的重活进程，别先怀疑自己的改动**；必要时用 `DALUO_TEST_MAX_WORKERS` 降并发再跑。
- **同一工作树同一时间只允许一个写者**（2026-09-22 立规，当天**三次**踩到，全部有据）：
  1. **并发跑两轮 `npm run check`** ⇒ host load 打到 18–28、全量 vitest 成批 `Test timed out in 30000ms`
     （跨 core/cli/server 的**无关**用例，单跑恒绿）——我自己的操作，代价是两次提交被 pre-commit 拦下。
  2. **我的「漂移指标收口」被对端的提交 `3c05f96` 裹走**（`git show --stat` 里含我改的
     `style-drift.ts`(+65)/`style-drift.test.ts`(+58)/`spec/agent-runner.md`(+17)）；
  3. **「无会话入口记 external」那笔被对端的提交 `c6aee1f` 裹走**（我的 `git commit` 返回
     `nothing to commit`，代码进了但对端的 message 描述的不是这次改动）。
  根因同一个：**两个线程在同一个工作树里并发 `git add`/`commit`**（对端用 `-A` 时，我的在途改动必然被扫走）。
  **做法**：①要并行就各自 `git worktree add ../daluo-<topic> -b codex/<topic>`，各自提交推送、合并走 PR；
  ②单工作树串行时——提交前先 `git status --short`，**看到自己没改过的文件就停手**（那是有并发写者），
  先协调好再动；③永远**显式路径** `git add <files>`，**不 `git add -A`**（本仓已有两次 `-A` 吞文件的记录）。
  这条之所以写成纪律而不是「注意点」：它**做不到机检**（工作树是共享资源，git 没有「谁在写」的锁），
  只能靠**动作**防——与本文件里「断言先取源」同款：给不出的，就别当它不存在。

## 完成判据（对齐能力，非对齐上游行数）

- 大罗是**独立产品**——不要求与任何上游「规模同量级」（那是复刻逻辑）。判据是**能真正运行**：真实 exec、真实持久化、真实协议。
- 声称完成的能力，源码里残留「TODO / 留口 / 后续接 / 精简版 / stub」= 未完成。
- subagent 独立自审：每个能力完成开独立 subagent 对照设计自审，给「还差的语义」清单，自审通过才算完成。

## 代码组织：按职责拆，不按行数拆

**拆文件的理由只有一个：职责边界。行数不是理由——它是「该看一眼」的信号，不是「该动手」的指令。**

### 判定标准（按优先级）

1. **职责单一（SRP）** —— 一个文件是否只做一件事、一个类是否只有一个会变的理由。这是唯一真正的判据。
2. **变更频率/方向** —— 经常一起改的代码放一起；改动方向不同的代码分开。这条是 SRP 的工程化表达。
3. **复用/依赖边界** —— 被多处依赖的抽成独立单元；只有一处用的不急着拆。拆出的模块依赖必须单向无环。

### 什么时候**拆**是对的

- 一个类承担两个清晰职责（如既解析又存储、既校验又渲染）→ 拆，割点落在职责边界上。
- 巨型 `switch` / `if-else` 分发（几百上千行的条件分支）→ 用**表驱动 / 策略模式 / 多态**替代，往往从千行降到几十行 + 一组独立小类。
- 重复代码堆积 → **先消重（抽函数/抽配置/抽基类），行数会自然腰斩**，做完这一步可能根本不用拆文件。

### 什么时候**不拆**（为拆而拆 = 违反本节）

- **长但内聚的领域服务**：`packages/team/src/service.ts`（`TeamService`，55 个方法、每个 20~60 行、职责单一，共享同一套成员生命周期状态）。硬拆成几个 300 行文件，这几个文件必须靠共享状态互相通信——要么传一堆状态对象、要么退化成全局单例，**比一个内聚的类更难维护**。
- **纯入口/编排层**：`packages/desktop/src/main.ts`（Electron 主进程，0 export、0 class、纯副作用注册）。它的可拆逻辑**已经全部拆出去**了（`carrier.ts`/`lifecycle.ts`/`close-guard.ts`/`projects.ts`/`remote-mode.ts`/`attention.ts`…），剩下的是把一堆小模块粘起来跑主进程的「编排层」，这是正确的剩余形态。
- **纯声明/纯数据**：`packages/core/src/session/event/schema.ts`（事件 schema）、大映射表、自动生成代码。结构平坦、无逻辑，该长就长。
- **集成/端到端测试**：`*.test.ts` 上千行属正常——一个集成场景本就线性展开，拆开反而打断 setup/teardown 逻辑。

### 与体积棘轮的正交关系

`spec/source-budget.md`（`G10-05`，红线 **2000** 行，2026-11-30 由 1200/1500 上调）管的是**上限**，本节管的是**该不该拆**。两者正交，别混为一谈：

- **棘轮报「超红线」≠ 该拆**。它只报「新文件超线了」，拆不拆、怎么拆是人按**职责**做的决定，不是自动动作。
- **职责不清 ≠ 超线**。一个 200 行的文件塞了三个不相干职责，照样该拆——行数少不是不拆的挡箭牌。
- **本仓已踩过的坑（`source-budget.md:138-158`）**：原红线 800 落在「内聚模块的自然体积」附近，于是**反向塑造代码**——把一份内聚实现切成两半只为各自在场线以下，还拆出过 **15 行**的碎片文件（`agent/tool-events.ts`，后已**并回** `runner.ts`）。红线因此逐步上调（800→1200→1500→2000）。**这就是「为拆而拆」的实物案例，不要再犯。**

### 口诀

**先诊断「行数去哪了」——是重复、是巨型分支、是上帝类、还是纯数据。前两种靠重构（不是靠拆），第三种才拆文件，第四种别碰。拆文件不降低复杂度，只是把复杂度搬家；拆出 8 个互相看不懂的小文件，比 1 个难读的大文件更糟。**

## 目录（npm workspaces monorepo）

```
spec/tech-stack.md   技术栈选型
packages/cordis/     @daluo/cordis，fork 自 @deepseek-ai/cordis@4.0.2（源码直跑，@ts-nocheck 豁免，见 spec/engineering-skeleton.md）
packages/cosmokit/   @daluo/cosmokit，fork 自 @deepseek-ai/cosmokit@1.8.3（同上）
packages/core/       @daluo/core，核心包（事件契约 SessionEvent / fold / steps 调度器 / JSONL，逐步长出）
```

> 工程基座落地决策见 `spec/engineering-skeleton.md`（wayfinder 地图 `.scratch/daluo-skeleton/` 的 01-05 ticket 产出）。

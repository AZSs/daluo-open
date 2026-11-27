# edit 工具 v1（A1a 改代码）

> 状态：**accepted（已实现，typecheck 0 错 + edit 5 + read-first 门 2 用例全绿）**。roadmap 阶段 A A1a——让 agent 能**结构化局部改代码**（非整写覆盖）。edit 决策来自 wayfinder ticket 01（`.scratch/daluo-agent/`）。
> 深度锚点（roadmap A1）：agent 能自主定位 → 修改 → 验证真实代码库，非单文件玩具。

## Problem Statement

现有 read_file（读）/write_file（整写）无**局部修改**能力——agent 改大文件只能整写覆盖（重、易错、无 diff）。需要 edit：old_string→new_string 精确局部替换，改动小、可控、可验证。

## Solution

`edit(path, old_string, new_string, replace_all?)`：简单精确替换——old_string 必须唯一（0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。**read-first**（改前须 read_file 过该文件）经 dispatch 只读门强制。edit 只管改（view 归 read_file）。

### 决策记录（wayfinder ticket 01 + 02 实现决策）

- edit = 简单精确替换（对齐 sirius edit.ts / Claude Code）。**这句话里的「不引入 multiedit」已经被本仓自己的实践推翻**：`multiedit` 后来落了（批3 `73d783c`，多文件多条、按序应用、先全量校验再写）—— 保留这句是为了留痕，不要再拿它当依据（`apply_patch` 仍然不做，见文末演进节）。
- **edit 只管改**：无 view（read_file 读 / edit 改 / write_file 整写，职责清晰）。
- **read-first 只读门**：dispatch 层维护「已 read_file 集合」——read_file 成功记 path；edit 检查 path ∈ readSet，否则 error「需先 read_file」。不跟踪 write 覆盖（过期靠 old_string 唯一匹配天然防——write 后 old_string 不在→not found、在→内容匹配安全）。

### 领域语言

**read-first**：edit 前须已 read_file 过该文件（防 agent 盲改猜串）。
**readSet**：dispatch 层进程内运行态（豁免进日志），记录本轮已 read_file 的文件路径。
_Avoid_: 严格脏跟踪（dispatch 硬编码感知写工具，违背工具可替换）。

## User Stories

1. 作为 agent，我想 edit(path, old_string, new_string) 精确替换一段代码，以便小改动不整写。
2. 作为 agent，我想 old_string 唯一时安全替换、>1 次时被提示（用 replace_all 或加上下文），以便不误改多处。
3. 作为核心，我想 edit 前须已 read_file（read-first），以便 agent 不盲改猜串。
4. 作为 agent，我想 edit 后靠 read_file + bash test 验证改动，以便确认改对了。

## Implementation Decisions

### 1. edit 工具（tool 接口）

```ts
// tools/edit.ts
export const editTool: Tool = {
  name: 'edit',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: '要替换的精确文本（须唯一）' },
      new_string: { type: 'string' },
      replace_all: { type: 'boolean', description: '替换全部出现（默认 false）' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  run: async (input) => { /* 读文件，检查 old_string 出现次数，唯一或 replace_all 才替换 */ }
}
```

- 出现 0 次 → error「not found（old_string 不存在，可能文件已变——先 read_file）」。
- 出现 >1 次且非 replace_all → error「ambiguous（出现 N 次，用 replace_all 或加更多上下文）」。
- 唯一 或 replace_all → 替换，返回成功（含改后行数等确认）。
- 失败（fs 错误）→ error result（工具错误是结果）。

### 2. read-first 只读门（dispatch 层）

- dispatch 维护 `readSet: Set<string>`（进程内运行态，豁免进日志）。
- `read_file` 工具 run 成功 → dispatch 记 path 进 readSet。
- `edit` 工具 dispatch 前检查：`path ∈ readSet`？否则 error「edit 需先 read_file：<path>」（拦截，不调工具 run）。
- readSet 放哪：dispatch 是 scheduler step（run 内 ctx）——进程内运行态。**跨 run 保留**（2026-10-22 定案，见文末演进节「凭据按会话存活」）。

### 3. daluoTools 注册

edit 进 daluoTools（tools/index.ts）；policy（cwd 内）+ sandbox 兼容——edit 是文件写，路径 policy 检查 + sandbox 写允许 workspace。

## Testing Decisions

- **测什么**：edit 替换行为 + read-first 门。
- **好测试的样子**：①edit 唯一 old_string 替换成功（文件内容更新）；②old_string 出现 0 次 → error not found；③出现 2 次非 replace_all → error ambiguous；④replace_all 全换；⑤未 read_file 就 edit → error 需先 read；⑥read_file 后 edit 放行；⑦policy cwd 内 edit、cwd 外拒。
- **在哪测**：`packages/core/test/agent/tools/edit.test.ts`（真实临时文件）+ read-first 门集成（tool 循环）。
- **seam 确认**：测 editTool.run（替换行为）+ dispatch 只读门（read-first）。

## Out of Scope

- diff patch / apply_patch / multiedit（复杂批量——后续按需）。
- view 能力（read_file 已有）。
- 严格脏跟踪（dispatch 感知写工具——侵入，规避）。

## Further Notes

- **write 覆盖过期**：不跟踪 write（只读门）——write_file 后 edit 若 old_string 还在（未改那处）安全；改了则 not found 提示先 read。natural protection。
- **readSet 生命周期（2026-10-22 改判）**：**按会话**存活，跨 run 不重置（`file-gate.ts` 的 `会话文件态`）。原裁定「跨 run 重新 read 更安全」不成立——防陈旧本来靠 mtime 比对，而那条比对跟着 `fileState` 一起跨 run 才不会被跳过。证据与判据见文末演进节。
- edit 是 A1a，grep/glob（A1b）是定位工具——edit 补"改"，read 补"看"，完整闭环在 ticket 04。

---

# 演进（2026-10-14 第 92 批）：多级降级寻址 + 相似度指路（`G2-07` / `G2-08`）

**缺口**：编辑引擎只认**逐字精确**匹配（`edit-core.ts`）。文件里有行尾空白、缩进对不齐、或用了
弯引号，模型的 `edit` 就一路 `not found`，而报错**只有一句「找不到」**——它看不出差在哪。
实测里这是模型最容易卡住的一步（它会反复重试同一个 old_string）。

## 一、降级寻址（`G2-07`）：只放宽「对不齐」，不放宽「改哪儿」

一级比一级松，**先用最严的那一级**；每一级都必须在文件里找到**唯一**（或 `replace_all` 下的全部）
位置才用；用过的级别**如实报**给模型（`edit`/`multiedit` 的成功文案里带「用了降级匹配：X」）。

| 级 | 放宽什么 |
|---|---|
| `精确` | 不放宽（**子串**语义，与加降级之前逐字相同 —— 单行的「行尾空白差异」会被它先接住，改动最小） |
| `行尾空白` | 每行**右侧**空白 |
| `两侧空白` | 每行右侧 + 整段**首行左侧**（上游 `seek_sequence` 的 trim 级） |
| `缩进归一`（**本仓多走的一级**） | 每行**左右**空白（缩进对不齐是模型抄上下文最常犯的错）；仍只放宽空白、不放宽标记，且照样要求唯一命中 |
| `标点归一` | 上面全部 + Unicode 标点（`“”‘’` → `"'`、`—–` → `-`）—— **只用于比较**，写进文件的仍是 `new_string` 原文 |

降级那一路是**整行序列**匹配（行号对齐），替换掉的是**那几行**；`old_string` 尾部的换行先剥掉，
免得凭空多出一个空行去和文件末尾的空元素对上（实测踩到：两处本该判 ambiguous 的匹配被误判成唯一）。

## 二、相似度指路（`G2-08`）：**只指路，不替模型改**

全都对不上时，找最像的等长窗口（相似度 ≥ **0.65**，与上游同一个阈值），在错误里点名：

```
old_string not found（文件可能已变，先 read_file）。**最像的是第 2-4 行**（相似度 0.97）。
差在第 3 行：期望 `return a + 2;`，实际 `return a + 1;`。相似度再高也不替你改（差一个字符
可能是另一个分支）——照着上面那行把 old_string 抄准。
```

- 相似度是**逐字符**算的（编辑距离 / 较长者，逐行取平均）+ **提前退出**（剩下的行全满也追不上
  当前最好分就丢掉这个窗口）。为什么不用「行级命中比例」：那一档对「4 行里 2 行各差一个字符」
  给出 0.5（低于阈值 ⇒ 指不出来），而**差一个字符恰恰是最常见的现场**。
- **不做**的那一半（如实记）：上游在阈值处**直接应用**模糊匹配；本仓只**指路** —— 差一个字符的
  两段代码在语义上可能是两个完全不同的分支，**静默改错位置**是编辑工具最坏的失效模式
  （比报「找不到」坏得多）。

## 判据

`packages/core/test/agent/tools/edit-cascade.test.ts` 14 条：精确命中时**不许**降级（负控）/
四个级别各一条 / 只动命中的那几行 / 同级多命中仍**拒**且点名级别 / `replace_all` 在降级那一路也认 /
指路（含「多数行只差一个字符」）/ 低于阈值不指路 / 整链经由 `edit` 工具（成功文案里带降级说明）。
**变异 8/8 真红**（从不降级 / 行尾空白不生效 / 不做缩进归一 / 不归一标点 / 用降级却不报级别 /
相似度退回行级比例 / 不指路 / 不剥 old_string 尾部换行）。

---

# 演进（2026-10-14 第 94 批）：引号规范化只用于**匹配**，不改模型给的新文本（`G2-11`，只读裁定）

条目是「edit 引号规范化匹配并**反向应用到 new_string**（保排版风格）」。核对的结论：**匹配那半已经在**
（`G2-07` 的 `标点归一` 级：文件里是弯引号、模型的 `old_string` 用直引号也对得上），**反向应用那半不做**：

- 理由：那等于**静默改写模型交出来的内容**。模型写 `new_string` 时说的是「我要这里变成这个」，
  替它把 `"` 换成 `“”` 是一种**它没要求的改动** —— 而本仓对「改用户/模型给的东西」一贯是**不猜、不改、要说**。
  风格不一致是**看得见**的小代价（人一眼能看出是直引号），静默改内容则是**看不见**的（回去看 diff 才发现）。
- 触发条件：真出现「排版风格不一致被反复提出来」的现场时再谈；那也该做成**显式开关**（`preserve_typography`）
  而不是默认行为 —— 开关本身要有人按，按了才算数。

---

# 演进（2026-10-14 第 98 批）：`apply_patch` 不做（复核本仓既有裁定）+ 歧义消息带位置（`G2-13`）

条目是「结构化补丁工具 `apply_patch`（含 `@@` 上下文定位、EOF 优先）」、现状记「无」。**核对后发现：
本仓早就把这条判成「不做」**（`spec/edit-tool.md` 的决策记录与 Out of Scope、`spec/compat-sirius.md`
的对账表都写着「apply_patch/notebook 不做」）—— 所以本片要做的不是实现它，而是**把三条理由拿今天的
代码复核一遍**，并把那条**真的缺口**补上。

## 一、三条理由今天站得更稳（逐条复核）

| 上游 `apply_patch` 的能力 | 本仓的现状（今天的证据） |
|---|---|
| 一次调用落**多处**改动 | `multiedit`（批3 `73d783c`）：多文件、多条、**按序应用**且**先全量校验再写盘** |
| 重复片段要全改 | `edit` 的 `replace_all` |
| **上下文定位**（`@@` 锚点） | `old_string` **本身就是上下文**（多行片段 + 周边行）；再加本会话刚落的两层：**五级降级**（行尾空白 / 两侧空白 / 缩进归一 / 标点归一）与**相似度指路**（找不到时点名最像的那一段与第一处差异） |
| **EOF 优先**（同一段上下文出现多次时的消歧启发式） | 本仓的选择是**要求唯一**（不猜）+ 歧义时如实拒 —— 比「猜一个位置」更可解释；配合下一条（点位置）模型也能自己消歧 |

## 二、真正缺口：歧义时**只说次数、不说位置**

模型收到「出现 3 次（ambiguous）」时，只能把整个文件再读一遍去数那三处在哪。本片把消息升级成
**带位置**：

```
old_string 出现 3 次（ambiguous）——位置：第 1 行、第 3 行、第 5 行；用 replace_all 全换，或加更多上下文让它唯一
```

- 降级那一路（五级匹配）同样点位置（行号来自它自己的命中）；
- **最多列 10 处**（再多也没用 —— 那时该用 `replace_all`），超了写「等 N 处」。

**触发条件（仍然不做 apply_patch）**：真出现「模型反复因为 `old_string` 不唯一而卡住」的现场时再谈；
那时第一步是**给 `edit` 加锚点参数**（比如 `anchor`/`@@` 那一小块），**不是**引入一整套补丁语法 ——
新语法 = 新的一类写法错误（实测里「格式写错」是模型最常见的失败之一），而收益只是省几个 token。

**判据**：`edit-cascade.test.ts` 新增 2 条（歧义点位置：精确那一路 + 降级那一路；命中太多时列前 10 +
说总数），**变异 4/4 真红**（不点位置 / 降级那一路不点 / 不截断 / 行号算错）。

---

# 演进（2026-10-14 第 100 批）：结构化编辑与视图工具三件的裁定（`G2-30`，只读核对）

条目是「str-replace-editor / notebook-edit / codesearch 三件」。核对后的结论：**三件都有本仓的对应物
或既有裁定**，本片把它们逐条摆到台面上（顺带修掉上面那句 spec drift）。

## 一、str-replace-editor（上游是**一个**多命令编辑器：`view`/`create`/`str_replace`/`insert`/`undo_edit`）

本仓**刻意**把它拆成职责清晰的三个工具（`spec/edit-tool.md` 决策记录：**edit 只管改**）：

| 上游命令 | 本仓对应物（证据） |
|---|---|
| `view` | `read_file`（+ 大文件 offset/limit 分段、结果预算、二进制/编码如实标注） |
| `create` | `write_file`（+ read-first 门、原子写、同路径串行） |
| `str_replace` | `edit`（唯一匹配 + **五级降级寻址** `G2-07` + 相似度指路 `G2-08`）、`multiedit`（多文件多条） |
| `insert`（按**行号**插入） | **不做**：行号会漂（前面插一行，后面全挪），而本仓用**锚点**（`old_string` 唯一命中）定位 —— 同一件事更稳的写法；真需要「在某行前插」就把它写成一条 edit（锚点 = 那一行本身） |
| `undo_edit` | **不做**（工具面）：模型自己知道刚写了什么，改回去就是一条 edit；**用户面**另有两条真路径 —— `daluo rewind`（快照回退）与 `daluo session revert`（对话 + 文件一起回到某条消息） |

## 二、notebook-edit（`.ipynb` 的按 cell 编辑）

**不做**（与 `apply_patch` 同一条既有裁定：`spec/compat-sirius.md` 的对账表明写「apply_patch/notebook 不做」）：

- `.ipynb` **就是 JSON 文本** —— `read_file` 读得到、`edit`/`multiedit` 改得了（`G2-23` 那片核过）；
- 按 cell 的结构化编辑=**又一套格式**（cell 数组、`source` 是字符串数组、执行计数、输出块），多一套就多一类「模型写得像但跑不通」的错误；
- **触发条件**：真出现「模型反复把 `.ipynb` 改坏（JSON 语法错 / source 数组形状错）」的现场 → 第一步是**写前校验**（改完立刻 `JSON.parse` 验一次并在失败时如实报），不是新工具。

## 三、codesearch（代码检索）

**已覆盖**，且比「一个搜索框」分得更清：

| 面 | 本仓工具 |
|---|---|
| 文本检索（正则/字面量、含 gitignore 与每文件上限） | `grep`（rg 优先 + 纯 Node 兜底，`G2-51`） |
| 文件名/路径检索 | `glob` |
| **符号与依赖结构**（模块导出符号 / 依赖谁 / 谁依赖它 / 从符号追踪 import 链） | `repo_graph`（`spec/code-graph.md`：派生索引 + `stats`/`module`/`who-imports`/`flow`，引用带 `文件:行号`，闸可验） |
| 历史会话检索 | `session_search`（含派生检索索引） |

上游那个 codesearch 是**外部服务**形态（把代码片段发出去做语义检索）—— 本仓零依赖取向不引；
**触发条件**：真出现「`grep`+`repo_graph` 都答不出、且必须是语义检索」的现场时再谈（那时先量一次
「到底缺的是哪类问题」）。


---

# 演进（2026-10-22）：read-first 凭据**按会话**存活（改自「跨 run 重新 read」）

**改判的起因是一条被反复触发的拒绝**。真实会话日志（本仓 `.daluo/sessions` 79 份）里
`edit 需先 read_file` 出现 10 次，逐条回溯**事件序**后发现：**8 次是同一路径之前确实读过**——
只不过那次 `read_file` 在**上一轮**（上一个 `run`），而 `readSet` 随 run 重建 ⇒ 拒。
同一份日志里 `read_file` 调用 154 次，其中 `cua-driver.ts` 被**整份读了 36 次**（去重 stub 也随 run 失效）。
模型的应对只有一个：再读一遍。代价是白烧 token、白等一个来回，而文案还在说「需先 read_file」——
它读过了，这句话对它就是假话（本仓一以贯之的那条：**文案必须对得上事实**）。

**原裁定为什么不成立**：`spec` 里写着「跨 run 重新 read——防过期，比跨 run 保留更安全」。但**防陈旧不是靠重建
readSet**，而是靠 `fileState` 里的 mtime 比对（`cur > stamp.mtimeMs` ⇒ 拒并要求重读）。重建 readSet 的同时
也把 `fileState` 一起丢了 ⇒ 那条比对根本无从发生——**「更安全」是错觉，实际是把唯一那层保护一起扔了**。

**修法（三件）**：
1. `file-gate.ts` 新增 `会话文件态`（`readSet` + `fileState`）+ `取会话文件态(会话键)`；表是**进程级**
   （`IN_PROCESS_STATE` 已登记），因为入口不止一处——`tui`/`chat` 复用一个 runner，而 `mcp-agent` 与 SDK 的
   `createAgentSession` 是**每轮 new 一个**，状态挂 runner 上那些入口等于没改。
2. `runner.ts` 的两行 `new Set()`/`new Map()` 换成 `取会话文件态(sessionId)`（净增 0 行——本文件在 1302 行的
   ceiling 上，动它先算行数）。
3. 拒绝文案补全**另两种同样要重读的情形**：`edit 需先 read_file：<path>（本会话没读过它，或读过的内容已被压缩出上下文）`。

**判据（4 条）**：①跨 run（真 `AgentRunner`：第一轮 read、第二轮 edit）⇒ 放行且文件真改；②同一 runner 的
**另一个会话**（另一份日志）⇒ 照拒（凭据不串）；③`取会话文件态` 同键同份 / 异键互不可见；④上限 64 个会话，
插入序淘汰——刚取过的不淘汰、最久没取的那个淘汰（被淘汰的会话下次改文件时要求重读，保守侧）。
**变异 3/3 真红**：退回「每 run 新建」⇒ ①红；忽略会话键（全共用一份）⇒ ②红；去掉上限 ⇒ ④红。

**如实记两条边界**：
- **压缩后凭据仍成立**：压缩把早先的 `read_file` 结果挤出上下文后，`readSet` 里的凭据不会自动撤销 ⇒ 模型可能
  「读过但现在手里没有」地编辑。这不是本刀引入的（同一 run 内压缩与 readSet 从来就并存），但跨 run 存活让它
  更容易出现。**重估条件**：出现「压缩后 edit 到它没看过的现状」的现场（日志里能对上：`compaction` 事件之后
  紧跟一条 `edit`，而那次 `read_file` 在压缩前且被遮蔽）。
- **路径按模型给的字符串原样记**（`tool-dispatch.ts` 的 `filePaths`，不归一化）：同一个文件 `src/a.ts` 与
  `/abs/src/a.ts` 是两个键 ⇒ 仍会拒。真日志里这种形态目前只见到 1 次（`cua-driver.ts` 那回），先不动——
  归一化要连 policy 的越界判定一起想（那是另一层），不在本条里。

---

# 演进（2026-10-23）：`.ipynb` 的实测口径 + 一处「假故障」文案修正

**起因**：`spec/agent-parity-roadmap.md` 的 P1-17 行还停在「部分实现 / 缺口 = notebook 与 str-replace-editor
（工具目录无对应文件）」，而上面 2026-10-14 第 100 批已经逐条判过（`str_replace` 由 `edit`/`multiedit` 覆盖、
`insert`/`undo_edit` 不做、notebook 不做、codesearch 由 `grep`+`glob`+`repo_graph`+`session_search` 覆盖）。
那一行是**没跟着改判**的残留。对账时顺手用**真引擎**（不是复述语义）测了一遍「今天改一份 `.ipynb` 到底通不通」。

## 一、实测（`.scratch/p1-17-notebook/probe.ts`，`node` 直接跑，用真的 `applyEdits`）

Jupyter 自己写出来的形状（1 空格缩进、`source` 是「一行一项」）：

| 模型最可能写的 old_string | 结果 |
|---|---|
| A 自然 Python 多行（屏上的样子）`y = 2\nprint(x + y)` | ✗ `old_string not found` |
| A2 单行自然代码 `y = 2` | ✓ 干净命中（代码文本在 JSON 字符串里**逐字存在**） |
| B 照抄盘上的 JSON 行（含 `\n` 转义与逗号） | ✓ 命中，产物可 `JSON.parse` |
| C 格尾插一行（B 形态 + 新增一项） | ✓ 命中 |

另外量到一条对「将来要不要写 span 解析器」很关键的事实：**往返无损** ——
`JSON.stringify(JSON.parse(原文), null, 1) + '\n'` 与 Jupyter 写出的字节**逐字节一致**（842 字符样本）。
所以若哪天真要做 cell 级工具，可以用「解析 → 改 → stringify → **先比对『未改动时的 stringify』是否与盘上逐字节相同**，
不同就拒绝并说明」这条**保真闸**，不必自研 JSON span 解析。

## 二、真撞到的缺陷不是「改坏」，是「改不动」+ 一句假话

上面第 100 批给 notebook 的重估条件是「真出现**模型反复把 `.ipynb` 改坏**（JSON 语法错 / source 形状错）」。
实测先撞到的是另一头：A 形态**必然**找不到，而报错是

```
old_string not found（文件可能已变，先 read_file）
```

**「文件可能已变」是假话**——一个字节都没变，变的是**存法**（换行被转义、多行被拆项、代码被引号包着）。
模型照这句话的指引只会去 `read_file` 再用**同一个形状**重试。这与本文件 2026-10-22 那节同一条病
（「文案还在说『需先 read_file』——它读过了，这句话对它就是假话」）：**文案必须对得上事实**。

**修法**（`edit-core.ts` 的 `找不到的话`）：未命中且 ①`old_string` 含换行 ②文件本身是一份 JSON
（`{`/`[` 开头且 `JSON.parse` 成功、≤2MB）⇒ 换成说清形状的话，并给两条能走通的路：
「照抄盘上的形态（引号/逗号/`\n` 转义）」或「只改**单行片段**（单行文本在 JSON 里逐字存在）」。
判定只在**失败路径**上做（未命中本来就少见），体积上限防「为一个报错 parse 100MB」。

**判据（4 条，`edit-cascade.test.ts`）**：①`.ipynb` 形态 + 多行 old_string ⇒ 文案**不含**「文件可能已变」、
含 `JSON` / `\n` / 「单行」；②阴性：普通文本文件同样的多行未命中 ⇒ 仍是原句（没被泛化）；③阴性：JSON 文件
但 old_string 是**单行** ⇒ 不给这段（单行本来就逐字存在，不是形状问题）；④真文件往返：照抄 JSON 形态 ⇒
`editTool.run` 改成功、产物仍合法 JSON（`.ipynb` **今天就能改**，这也是「不做 cell 级工具」的正面证据）。
**变异 3/3 真红**：关掉 JSON 分支 ⇒ ①红；只留「多行」条件 ⇒ ②红；只留「是 JSON」条件 ⇒ ③红（三条各红在不同判据上）。

## 三、判决更新（roadmap 对账）

- `str-replace-editor` / `codesearch`：**已在**（上面第 100 批的对照表，本次实测复核 `str_replace` 那一路）。
- `notebook-edit`：**仍不做**，理由不变（多一套格式 = 多一类「写得像但跑不通」的错误；今天 raw JSON 改得动）。
  重估条件按本文修正为两条：**(a)** 模型反复把 `.ipynb` 改坏（那时第一步是**写前 `JSON.parse` 校验**）；
  **(b)** 出现「用户有 notebook 消费场景」的现场 —— 本次取样：`~` 下 depth ≤ 6（排除 `Library` / `node_modules`）
  **零 `.ipynb`**，本仓与同级 15 个项目也零命中 ⇒ 现在没有任何消费方。
- 据此 `P1-17` 从「部分实现」移到「已实现」（与 `P1-70`「其余子项不做」同一写法），
  数字 **54 / 28 / 2 / 1 = 85**（`P5` 闸自洽）。

## 演进：对抗性测试（2026-11-27，`U-11`）

按 `bash` 那套做法（真跑探针 + Claude Code 多轮挑错）对 `edit` / `multiedit` 做对抗测试。
**两轮挖出 3 条 P0 + 5 条 P1 + 1 条 P2（共 9 条）**，而当时 31 条判据**全绿**。
（本节原写「2 条 P0」与下面明细列的**三条** P0 不符 —— 2026-11-27 计数时发现并改正。）

### P0：三条「静默改坏用户文件」

**① 降级匹配 + `old_string` 带尾换行 ⇒ 吞掉下一行**
`按级找行段` 为避开文件末尾空元素，会剥掉 `old_string` 尾部那**一个** `\n` 再匹配；但 `splice` 的行数
原先取**未剥**的 `split('\n').length` ⇒「匹配 2 行、删 3 行」。
`old_string` 带尾换行是「复制整行/整段」最常见的形态，所以几乎必踩。
**修法**：两侧**对称**剥一个尾换行（旧、新都剥，`join('\n')` 会把它加回来）。

**② `new_string` 里的 `$&` / `$$` / `$'` / `` $` `` 被当替换模式**
精确路走 `text.replace(old, new)`，`new` 被当**替换串**展开 ⇒ `new_string="$&0"` 静默写成「原文+0」。
`replace_all` 走的却是 `split/join`（字面量）⇒ **同一工具两种 `$` 语义**。
**修法**：`替换首处()` 按字面量插入，两条路统一。

**③ 认不出的编码被静默按 UTF-8 写回**
原先裸 `readFile(path,'utf8')` + 写回 utf8 ⇒ **GBK 文件整份变乱码**（`read_file` 明明能解码）。
**修法**：与 `read_file` 同一个解码器（`解码文本` + `文件字符集声明`），并用 `解码可写回()` 判定：
- `如实` 非空（**没认出来**是什么编码）⇒ **fail loud、一个字节都不动**；
- 认出来但不支持写回（GBK 等 Node 没有编码器）⇒ **fail loud** 并指路（`iconv` 转 UTF-8 再改）；
- 支持（UTF-8 / UTF-16LE / Latin-1）⇒ 按**原编码**写回，**BOM 一并补回**（`TextDecoder` 会吃掉它）。

### P1：五条「改错地方 / 丢改动」

| 缺陷 | 修法 |
|---|---|
| `缩进归一` 命中后整行替换 ⇒ Python/Makefile 缩进丢失 | 降级路把原行**左侧空白补到**新行（新行自带缩进就不补；新旧行数不等时按 `min` 逐行补） |
| `multiedit` 读在串行锁外 ⇒ lost update | 读-改-写**整段**进同一把锁；多文件按**规范性路径排序**依次取锁（经典 lock ordering，避免死锁） |
| 编辑符号链接 ⇒ 链接被换成普通文件、真身没改 | `原子写文件` 先 `realpath` 再 `rename` 到真实路径 |
| 精确路 `old` 带尾换行、`new` 不带 ⇒ 下一行被粘上来 | 只在会造成**数据粘连**的方向补回 `\n` |
| `multiedit` 字符集半修（UTF-16 写成 UTF-8、BOM 不补） | 与 `edit` 同源：`编码回原样` + `有BOM` |

**P2**：空 `old_string` + `replace_all` 会把 `abc` 变成 `a-b-c-` ⇒ 空串 **fail loud**。

### 判据与变异

`edit-cascade.test.ts` 新增 `[AC-21]`~`[AC-28]` 共 **+26 条**，含真文件真跑：
`ps` 无关（这是文件工具），但都落到**磁盘字节**上（`readFileSync(...).equals()` 断言「一个字节都没动」）、
符号链接用 `lstatSync().isSymbolicLink()`、并发用 `Promise.all` 真并发。

**变异 12 处逐个实跑变红**。其中**5 处第一版不红**（判据太弱，已补钉）：
`write_file` 规模未知 · 阈值边界 · `可写回` 恒 true · `realpath` · multiedit 锁 ·
精确路尾换行 · 缩进两个遗漏级别 —— 这些修复当时**完全不可证**，等于没修。

### 仍然没做的（如实记）

- **多文件 `multiedit` 的字符集**：一次调用里若混合 GBK 与 UTF-8 文件，GBK 那个会 fail loud 整体拒
  （不写任何文件）——这是保守取舍（宁可不做，不能写坏一个）。
- **Latin-1 的 `0x80–0x9F`**：WHATWG label 别名下这几个码位改坏（罕见）。
- **降级路 `replace_all` 的重叠窗口**：`'  a\n  a\n  a\n'` + `old='a\na'` 全换会消费相邻匹配
  （既有问题，非本次引入）。
- **悬空软链**：`realpath` 失败回退到链接路径 ⇒ 会把软链换成普通文件（`edit` 到不了，`write_file` 到得了）。

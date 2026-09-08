# edit 工具 v1（A1a 改代码）

> 状态：**accepted（已实现，typecheck 0 错 + edit 5 + read-first 门 2 用例全绿）**。roadmap 阶段 A A1a——让 agent 能**结构化局部改代码**（非整写覆盖）。edit 决策来自 wayfinder ticket 01（`.scratch/daluo-agent/`）。
> 深度锚点（roadmap A1）：agent 能自主定位 → 修改 → 验证真实代码库，非单文件玩具。

## Problem Statement

现有 read_file（读）/write_file（整写）无**局部修改**能力——agent 改大文件只能整写覆盖（重、易错、无 diff）。需要 edit：old_string→new_string 精确局部替换，改动小、可控、可验证。

## Solution

`edit(path, old_string, new_string, replace_all?)`：简单精确替换——old_string 必须唯一（0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。**read-first**（改前须 read_file 过该文件）经 dispatch 只读门强制。edit 只管改（view 归 read_file）。

### 决策记录（wayfinder ticket 01 + 02 实现决策）

- edit = 简单精确替换（对齐 sirius edit.ts / Claude Code）。不引入 multiedit/apply_patch（多文件批量用多次顺序 edit）。
- **edit 只管改**：无 view（read_file 读 / edit 改 / write_file 整写，职责清晰）。
- **read-first 只读门**：dispatch 层维护「已 read_file 集合」——read_file 成功记 path；edit 检查 path ∈ readSet，否则 error「需先 read_file」。不跟踪 write 覆盖（过期靠 old_string 唯一匹配天然防——write 后 old_string 不在→not found、在→内容匹配安全）。

### 领域语言

**read-first**：edit 前须已 read_file 过该文件（防 agent 盲改猜串）。
**readSet**：dispatch 层进程内运行态（豁免进日志），记录本轮已 read_file 的文件路径。
_Avoid_: 严格脏跟踪（dispatch 硬编码感知写工具，违背工具可替换）。

## User Stories

1. 作为 agent，我想 edit(path, old_string, new_string) 精确替换一段代码，以便小改动不整写。
2. 作为 agent，我想 old_string 唯一时安全替换、>1 次时被提示（用 replace_all 或加上下文），以便不误改多处。
3. 作为内核，我想 edit 前须已 read_file（read-first），以便 agent 不盲改猜串。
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
- readSet 放哪：dispatch 是 scheduler step（run 内 ctx）——进程内运行态。跨轮（request→tool→request）需保留？——只读门只在单轮 tool 循环内有效，跨轮 readSet 重置或保留（长会话 edit 需 read 过——保留更合理，见 Further Notes）。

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
- **readSet 生命周期（实现定案）**：单 AgentRunner.run 内 tool 循环共享（ctx 装配，read-first 门跨 tool-dispatch 轮次）；**跨 run 重新 read**（每轮 agent 改前重新 read_file 确认——防过期，比跨 run 保留更安全）。
- edit 是 A1a，grep/glob（A1b）是定位工具——edit 补"改"，read 补"看"，完整闭环在 ticket 04。

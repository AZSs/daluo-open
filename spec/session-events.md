# 事件词表：**封闭**，领域态不进日志（R25）

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R25**。清单给的是**二选一**
> （①注册型事件 ②明确写死"领域态一律不进事件日志"），并说「**我需要知道是哪种**，否则 R14 没法定实现」。
> 本文就是那个答复：**选 ②**，并把它写成三条可执行的口径，而不是一句"不许"。
> 用户口径（2026-09-19）：「要求去除硬编码，不采取兼容模式」「可进行破坏性变更，但需要文档记录」。

## 决策

**事件词表保持封闭（闭集 `z.discriminatedUnion`）、`fold` 保持类型级穷尽（`never`）；
领域态**不进**事件日志。** 给"关联"这件事一个**受控旁路**：`session/labels` 事件（关联标识），
它 log-only、不参与派生。**将来**若真需要外部记录，走"开一个变体"而不是"开整棵枚举"（见末节，本片只记不做）。

## 取证：四家参考实现**没有一家**给运行时注册口子

| 项目 | 词表形状 | 注册口子 | 未知条目 | 开放降在哪 |
|---|---|---|---|---|
| **codex** | 封闭 tagged union：`RolloutItem` 8 变体、`EventMsg` **77** 变体 | **没有**（扩展只能 `emit()` 既有变体） | 丢弃该行 + 计数 | payload 的 `Value` 字段 |
| **claudecode** | 封闭联合：`Entry` **20** 变体 | **没有**（插件注册的是固定 27 个 hook，不是条目类型） | 静默忽略（磁盘保留） | 动态字段 + 读时不校验 |
| **dsh**（本仓对齐目标） | 声明合并 + **生成的白名单 58 条** | **两次明文否决**运行时注册 | 非 `ignorable` ⇒ **拒绝解释整条日志** | ①声明合并的 log-only 事件 ②`ignorable:true` **随记录持久化** ③**领域态走 projection 注册表** |
| **opencode** | `Event.define(...)` **构建期**开放 + 中央 manifest | **没有**（定义要进 manifest 并重新构建） | 未知 durable 类型直接抛 | payload 的 `metadata` |

dsh 那两条否决理由（`.agents/notes/implemented/architecture/2026-08-10-…` 与 `2026-08-30-…`）对本仓同样成立：
注册会让「已知集」**依赖 reader 当前装了哪些插件**（同一条日志在不同装配下解读不同），
而且**无法分类"缺失是否安全"**。

## 为什么本仓选 ②（三条本仓特有的理由）

1. **本仓的 `fold` 现在是类型级穷尽**（`fold.ts` 的 `const _exhaustive: never = event`）。
   选 ① 就等于自愿把它换成"注册表驱动"——dsh 正因为把联合打开了，只能在文档里**明文禁止** `assertNever`
   并改用 `default` 兜底。用差一档的保证换一个四家都不提供的口子，不划算。
2. **本仓读侧的既有口径就是"拒绝解释不认识的东西"**：`storage/jsonl.ts` 遇到 schema 非法的行**硬报错**
   （末行也不容忍），格式版本过高也直接拒读。选 ① 要求读侧改成"按注册表理解"⇒ 注册集随装配方变 ⇒
   **同一条日志 fold 出不同状态**，正是 dsh 拒绝的那条理由。
3. **R14 的真实需求不需要领域事件**：「run ↔ 业务实体双向可查」用一个**不参与 fold 的标签**就够了。

## 成果：三条口径（不是一句"不许"）

### 决策 1：事件词表封闭 + `fold` 穷尽（判据钉着）

`SessionEvent` 是 `z.discriminatedUnion('type', …)`；不许 `z.unknown()` 进联合、不许 `.passthrough()` /
`.catchall()`。`fold` 的 `default` 分支**保留** `const _exhaustive: never = event` + fail loud
——它是"契约演进越界"的报警器，不是 no-op 的落脚点。

### 决策 2：`session/labels` —— 关联标识的唯一入口（log-only）

```ts
{ type: 'session/labels', labels: Record<string, string> }   // 整体替换（last-wins）；{} = 清空
```

- **写**：`setLabels(log, labels)`（core）；HTTP 是 `POST /sessions/labels`，三道闸与 `/sessions/archive` 同款
  （400 形状 / 404 没这个会话 / 409 正在跑）。
- **读**：`labelsOf(events)`（**独立投影**，不碰 fold）；HTTP 走 `/sessions` 返回里的 `labels`（非空才写）。
- **上限写死**（条数 32 / 键 64 / 值 256）：标签会随日志长期留存，无界字段等于给日志开后门；
  两道门（`assertLabelsOk` 给人话 + schema 兜底）同一份口径。
- **为什么它必须在 `fold` 里显式 no-op**：折叠态会流进 policy / 提示词 / 压缩的判定。领域事实一旦混进去，
  基座就在替产品做业务判断——那正是 R19 划的边界。对称地：**标签也不许驱动 fold**
  （两个只在标签上不同的日志，fold 出来的态必须**逐字相同**，判据钉着）。
- **为什么显式列 `case 'session/labels'` 而不是落进 `default`**：`default` 是"契约越界"的 fail loud，
  拿它当 no-op 会让"新事件没被处理"与"故意不处理"长得一模一样。

### 决策 3：运行时注册**最低优先级**（不排除；记下来，免得日后重开）

不做 `registerSessionEvent(schema, projector)` 这类口子。要"外部记录"时按末节那条路走。

## 代价（如实记）

选 ② 之后，**我们自己**将来新增一个事件类型时，**旧版本读不了新日志**（格式版本头 + schema 双拒）。
dsh 化解这条的办法是"新增普通类型不 bump 格式版本 + 用 `ignorable` 标记信息性记录可丢"。
**要不要跟进引入 `ignorable` 式标记，是下一步的决定，不在本片**——现在如实记着这个代价，
而不是假装它不存在。

## 将来若真要让外部写记录：**开一个变体，不是开整棵枚举**（本片只记不做）

同形的 `external` 记录：`{ type: 'external', kind: '<namespace>.<name>', payload: 不透明 JSON }`，
且明确"**不参与 fold、丢了不影响重建**"，`fold` **显式**跳过它（不是 `default` 兜底）。
这既是 codex `ExtensionItem` 的 `<namespace>.<kind>` 形状，也把 dsh 的 `ignorable` 语义
**窄化成一个类型**，而不是一个随记录变化的标记。真要它的时候再开——现在没有这个需求，
凭空开一个口子只会多一条要维护的兼容承诺。

## R14 可以不等这件事

`labels`（信封）+ 业务库存实体 + 按 label 查（run 注册表的 `meta` 已在位）就够了。
若当初选了 ①，R14 反而要额外定义"业务实体关联事件"的类型与 fold 投影——多一层，且把那层耦合进日志。

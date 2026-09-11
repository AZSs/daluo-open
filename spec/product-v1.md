# 产品 v1 范围与迭代路线

> 状态：**accepted（用户拍板 2026-09-07）**。记录「重做 sirius」的 v1 范围怎么走：v1 产品长什么、以及任何新能力如何落进四个生长点（迭代机制）。
> 本 spec 是产品层的指北，不是实现 spec——具体模块（steps/决策点/transport/cli）各自另有 spec。
>
> **用语说明（2026-09-11）**：本文成文时用「内核 → 完整产品」描述生长路径。**daluo 现在就是一个产品**，不自我描述为「内核 + 产品」两截；文中「内核」一律指**核心包 `@daluo/core`**。原文保留（accepted 决策记录），按此口径阅读。

## 为什么有这一份

内核已跑通三块地基（SessionEvent 契约 / fold / JSONL 存储），但"重做完 sirius"的另一半——完整产品——范围没定。定 v1 范围，让后续模块有方向；同时把迭代机制写死，避免重蹈 sirius「loop 硬编码分支、铺空壳」的债。

## v1 产品范围（用户拍板）

> **`@daluo/cli` 跑通一次真实 agent 会话**：`daluo run "<请求>"` → 起 session → steps 循环（决策点拦）→ 调**真实 LLM** → 生成工具调用 → 真实执行 **bash/read/write** → 结果落 JSONL → 可续跑。

三个取向（Q1/Q2/Q3）：
1. **外壳 = CLI**（先跑通单会话闭环，输出到终端）。TUI/server 是它换壳，不是另起炉灶。
2. **LLM = 接一个真实 provider**（自研 transport：fetch + SSE，tech-stack 已定；配 env key 走真网络）。验证「真实协议」判据，不做 mock。
3. **工具集 = bash/read/write 最小集**（真实子进程/文件系统），够跑「让它改代码→执行→返回结果」代表用例，按需再长。

这一个闭环同时验证 CLAUDE.md 三判据：**真实 exec、真实持久化、真实协议**。

## 迭代机制：四个生长点（任何新能力落进其一）

| 想加的东西 | 生长点 | 机制 |
|---|---|---|
| 新的事实/状态（goal、task、session 结束…） | **加 SessionEvent 类型** | 契约只加不改删；fold/storage 留扩展位 |
| 新工具 / 新 provider / 新拦截行为 | **挂 ctx 决策点** | plugin + `declare module` augmentation；唯一 DI = @daluo/cordis |
| 新执行分支（overflow/fork/compaction…） | **成为 Step** | steps 调度器，不是 if |
| 新界面（CLI/TUI/server） | **新包消费 core** | monorepo `packages/*` |

> 没有第五种「硬编码新分支」。sirius 的债（loop 里 if overflow/compaction/fork）在此绝迹。

## 分层路线（从已跑通到产品闭环）

```
已跑通        契约 → fold → JSONL 存储
                 ↑ EventLog 拼接层（append→load→fold 闭环）
内核补全      steps 调度器 · 决策点体系 · LLM transport
                 ↓ 三判据验证
v1 产品       @daluo/cli：真实 session + 真实 LLM + bash/read/write
                 ↓ 换壳生长点
长成产品      TUI · server · 更多 provider/工具（挂 ctx 决策点）
                 ↓ 状态扩展点
能力演进      新 SessionEvent 类型（goal/task/…）
```

- 只依赖下层已跑通，不跳层。
- 预估：内核最小可跑闭环 ≈ 2-4 周全职；完整产品按月计，范围待内核闭环后另定。

## Out of Scope（v1）

- TUI、server、多 session 管理、非 CLI 界面。
- 50+ provider/工具铺陈（只做 bash/read/write，sirius-base「承诺 50+ 只做 1」之债不重蹈）。
- goal/task/subagent/compaction 事件与产品面功能。
- 产品层另开 wayfinder 地图的时机：真到 TUI/server 那一步、范围变具体再图（超单会话的模糊工作用地图，清楚就不必）。

## Further Notes

- 本文档仅记录产品 v1 范围与迭代方向；实现以各能力 spec 为准（EventLog/steps/决策点/transport/cli 各自 spec + tdd）。

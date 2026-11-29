# W-02 ④（子日志撞名）对抗审查记录

- 日期：2026-11-29；范围：`nodeLogFileName` + 证据会话归属；审查者：claude-code `adv-batch4`
- 执行受限：`dontAsk` 拒绝 bash，结论为静态推演（审查者如实标注）；N1/N2 由主代理本地复验。
- 结论：**放行**。④ 原始撞名根因已消除；归属校验接线正确、不误伤合法路径；测试有真实钉力。

## 非阻塞（7 条）

| # | 发现 | 处置 |
|---|---|---|
| N1 | `createHash.update(string)` 默认 utf8 把孤立代理项 `\uD800`/`\uD801` 都编成 `EF BF BD` ⇒ **零成本同摘要** | 已修：改 `update(id, 'utf16le')`；补代理项判据 |
| N2 | 命名判据只断言「不同 id 不同名」，若实现变随机/时间戳仍绿（缺确定性） | 已修：补 `f(x)===f(x)` 判据 |
| N3 | 归属只查首条 sessionId；截头/手改日志可首条对、后续是别人的 | 已修：改**全篇** `events.every/find` 校验；补判据 |
| N4 | 归属校验是**不对称**防御：只覆盖「读到别人」，不覆盖「别人写进我的」 | 已修注释口径（不谎称完整隔离）；真正隔离靠文件名单射 |
| N5 | 命名口径未完全收敛（subagent/async/verifier 各自拼 `${id}.jsonl`） | **不在本片**：id 域不含非法字符；记为同类隐患（TODO 已记） |
| N6 | `workflowId` 只有 8 hex（32bit），跨进程相撞时文件名与期望 sessionId 一起撞 | 已修：改全 UUID（36 字符） |
| N7 | 超长 node id ⇒ 文件名超 `NAME_MAX` ⇒ ENAMETOOLONG（节点 failed，不崩） | 已修：node id 上限 128，validate fail loud |

## 未实跑
审查者未执行 vitest（权限拒绝）；主代理跑了 88 条相关测试（含新增 7 条），全绿。

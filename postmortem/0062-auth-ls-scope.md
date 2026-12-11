# 0062 — auth/memory ls 拒绝已声明的作用域参数

> 冻结于 2026-12-11。GitHub #115 用真实 CLI 复现：帮助文本声明 ls 支持
> `--global|--project|--env`，执行时却稳定回 42「不接受额外参数」。

## Executive summary

两条 ls 仍是“聚合总览”时代的实现，写死拒绝额外参数；grant/revoke 已有 selector，ls 没接同一解析器。
修复是让 auth/memory ls 也走 `parseAuthorizationTarget`：显式 selector 时只渲染所选对象，缺省保持原聚合总览。

## Impact

- 影响面：脚本/用户无法查询指定项目、全局或环境变量的授权状态。
- 严重度：中高（文档化命令稳定失败，授权写入后无法按作用域核对）。
- 未波及：缺省聚合总览、grant/revoke/clear、账本 schema。

## Timeline

- 2026-12-10：GitHub #115 报告 `auth/memory ls --project` 稳定 42。 [证据: file packages/cli/test/auth.test.ts:147]
- 2026-12-11：定位 ls 分支写死拒绝额外参数。 [证据: file packages/cli/src/auth.ts:129]
- 2026-12-11：两条 ls 接入共享 selector 并按对象过滤。 [证据: file packages/cli/src/memory-grants.ts:199]
- 2026-12-11：scoped ls 判据转绿；CLI 1948/1948。 [证据: file packages/cli/test/auth.test.ts:147]

## Root cause

**共因：帮助契约与实现分叉。** ls 的实现只覆盖“聚合”，没有跟进 grant/revoke 的 selector 能力；
帮助文本却按“所有动作都支持作用域”宣传，用户只能看到稳定失败。

为什么此前没抓到：既有测试只验证 `ls` 缺省输出与 `ls extra` 必须 42，把“拒绝额外参数”当成正确行为，
从未测试帮助中声明的合法作用域参数。

## Guardrails added

- auth/memory ls 共用 `parseAuthorizationTarget`。
- auth 按目标键严格过滤；memory 只渲染所选 memory 键；缺省聚合不变。
- `auth ls` 拒绝 `--reason`；冲突/重复/缺值/未知参数统一 42。
- 判据覆盖 project/global/env 三种 ls 作用域与错误输入。
- `spec/authorization.md` 同步；TODO `U-85` 与本文留档。

## Lessons

1. **帮助文本必须被测试**：声明支持的参数要有端到端判据。
2. **读写动作共用解析器**：grant 能选作用域而 ls 不能，是能力分叉。
3. **过滤要按目标键严格做**：只传 known targets 不够，账本里其它键仍会被带出。
4. **缺省行为要保留**：加 selector 不能改变无参 ls 的聚合总览。

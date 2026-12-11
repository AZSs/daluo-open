# 0061 — auth/memory 对象 selector 冲突静默选 global

> 冻结于 2026-12-11。GitHub #117 用真实 CLI 复现：`daluo auth grant --global --project /tmp/p`
> 退出 0 并写全局账本；`daluo memory grant/revoke` 同样。

## Executive summary

`auth` 与 `memory` 兼容入口各自用「先看 --global」的优先级解析 selector，没有互斥校验；未知 flag 与
`--flag=value` 也被忽略后静默回落到 cwd。修复是抽出共享 `parseAuthorizationTarget` 顺序扫描：selector 至多一个，冲突/重复/缺值/未知参数都 usage error，
auth / memory grant/revoke / memory show / memory maintain 四处先解析后写；show 按所选项目重开对应 MemoryLog。

## Impact

- 影响面：脚本/自动化拼接 flags 的授权、撤销、清除；可能改错全局或项目作用域。
- 严重度：高（安全配置写错对象且无报错）。
- 未波及：单 selector 正常路径、账本 schema、真实会话授权判定。

## Timeline

- 2026-12-10：GitHub #117 报告 --global + --project 静默选全局。 [证据: file packages/cli/test/auth.test.ts:158]
- 2026-12-11：定位两入口各自优先级解析、未知参数被忽略。 [证据: file packages/cli/src/auth.ts:137]
- 2026-12-11：新增共享解析器并接线 auth/memory。 [证据: file packages/cli/src/authorization-selector.ts:29]
- 2026-12-11：直接+真 CLI 判据转绿；CLI 1946/1946。 [证据: file packages/cli/test/auth.test.ts:158]

## Root cause

**共因：用“优先级”代替“互斥校验”。** `--global` 先命中就 return，后面的 `--project` 根本没被看见；
解析器又不拒绝未知参数，拼错/等号写法自然回落到缺省 cwd。两入口各写一份解析，缺陷也同步存在。

为什么此前没抓到：测试只覆盖单个 selector 的正向路径与空值，从未让多个 selector 同时出现，
也没有用真 CLI 检查错误参数是否写账本。

## Guardrails added

- 共用 `parseAuthorizationTarget`：顺序扫描，selector 至多一个。
- 支持 `--flag=value`；拒绝未知 `--*`、位置参数、缺值、重复、冲突，均 exit 42。
- 先解析后写；错误路径不改账本。
- project trim；memory 拒绝 `--env`；auth/memory 各有一条真 CLI 冲突判据。
- memory show 按所选作用域独立只读重开（不读 cwd、损坏 fail loud、不建目录）；
  maintain 的冲突/缺值 42 且 `--apply` 不追加事件。
- `spec/authorization.md` 同步；TODO `U-84` 与本文留档。

## Lessons

1. **互斥参数必须显式计数**：优先级解析会静默吞掉另一个选择。
2. **未知参数不能回落到缺省**：拼错等于改错对象，应 fail closed。
3. **共享解析器**：两入口各写一份，缺陷会成对出现。
4. **真 CLI 验证副作用**：退出码之外还要读账本，确认错误路径没写。

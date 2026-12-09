# 0031 — 同名 basename 的工作区切换 500

> 冻结于 2026-12-08。GitHub #147 用两个真实临时目录 `one/same`、`two/same`、真服务与真注册表复现：
> `POST /workspace` 返回 500 `title 已被占用：same`。体例见 `spec/postmortem.md`。

## Executive summary

工作区标题是全局唯一硬约束，但切根路由把目标目录 basename 直接当标题。当前根自动登记先占了 `same`，
切到另一个同名目录时 `WorkspaceLog.create` 被 fold 拒，异常一路冒成 500。修复是给注册标题做确定性消歧：
`same (父目录)`，仍冲突再 `(2)/(3)`；并把“选标题 → create”包成冲突后重新读盘重试的 helper，覆盖并发窗口。

## Impact

- 影响面：任何两个不同父目录但 basename 相同的工作区切换；常见于 `~/work/api` 与 `~/oss/api`。
- 严重度：中高。合法目录被 500 拒绝，且用户没有任何可纠正入口；菜单/脚本都失败。
- 未波及：普通不同名工作区、按 id 切回、改名冲突 409、越界/死目录 404。

## Timeline

- 2026-12-07：GitHub #147 报告两个 `same` 目录切换 500，活动根不变。 [证据: file packages/server/test/workspace-lifecycle.test.ts:195]
- 同日：定位到路由直接把 `projectNameOf(target)` 作为全局唯一 title。 [证据: file packages/server/src/workspace-routes.ts:239]
- 2026-12-08：新增 `uniqueWorkspaceTitle` 并让自动登记/切根共用；同 basename 切换与预置同名条目判据转绿。 [证据: file packages/server/src/workspace-registry.ts:68]
- 同日：补并发登记窗口：`createWorkspaceWithUniqueTitle` 冲突后重新 restore 重试；并发两个同名根都落表。 [证据: file packages/server/src/workspace-registry.ts:91]

## Root cause

**共因：把“显示名派生规则”直接当成“全局唯一键”。** basename 只是默认展示名，重复是合法且常见的；
注册表要求的唯一 title 必须由宿主在登记前消解。旧代码没有区分这两个概念，把可预期的命名冲突冒成 500。
并发下还有第二层：标题选择在 create 的锁外，两个请求可能选中同一标题，所以还需要“冲突后重读重试”。

为什么此前没抓到：既有判据都用 `proj-a`/`proj-b` 不同 basename；唯一性只被单条登记测过，
没有测“两个合法同名目录切根”。

## Guardrails added

- `uniqueWorkspaceTitle`：basename → `basename (父目录)` → `basename (2)/(3)…`，始终检查当前活跃标题集。
- `ensureActiveRootRegistered` 与 `POST /workspace` 共用同一套派生，切根前自动登记旧根也不会先撞。
- `createWorkspaceWithUniqueTitle`：冲突后重新 restore；只有「同 root 已被登记」或「刚选标题确已被占用」才重试（32 次上限），不依赖错误文案，其他错误原样抛。
- `POST /workspace`、`GET /workspace`、`POST /workspace/select` 的 `name` 统一读注册表 title（改名/消歧后头部、菜单、回执一致）；`active` 占位在根已登记后回真实 id/title。
- 判据：同 basename 切换 200、标题唯一、响应名正确；已有同名条目仍可切；并发两个同名根都落表；空白目录名归一后仍能消歧；active 占位已登记后与注册表一致。
- `spec/settings.md` 决策 3 同步；TODO `U-54` 与本文留档。

## Lessons

1. **显示名不是唯一键**：默认 basename 必须允许重复，唯一性要在登记边界消解。
2. **冲突是正常路径**：可预期的命名冲突应给出可用的名字，而不是 500。
3. **唯一性选择在锁外 ⇒ 必须重试**：并发下“先查再写”不是原子操作，写冲突后要重读再选。
4. **自动登记与显式登记共用同一条派生规则**，否则切根前的自动登记仍可能先炸。

# 0059 — policy check 忽略 permission.rules

> 冻结于 2026-12-08。GitHub #119 用隔离 XDG settings 与真实 CLI 复现：
> `permission.rules` 配了 deny bash rm，`policy check 'rm -rf /tmp/x' --profile danger-full` 仍放行。

## Executive summary

`daluo policy check` 声称与真实会话同一份装配，但只传 cwd/profile/skill roots，没读 settings，
也没把 `permission.rules` 交给 `createPolicy`。修复是合并项目 `.env`、加载用户+项目设置，解析权限规则，并把规则、额外只读根、追加只读程序
与真实会话一样传给 policy；预检保持只读。

## Impact

- 影响面：所有用 `daluo policy check` 判断“这条命令会不会被拦”的用户/模型；与真实会话结论相反。
- 严重度：高（安全预检谎报放行）。用户可能据此执行真实会话会拒绝的命令，或误判自己的规则没生效。
- 未波及：真实会话 policy 装配、规则 DSL 本身、档位/沙箱/内置禁命令。

## Timeline

- 2026-12-07：GitHub #119 报告 deny rule 在预检中被忽略。 [证据: file packages/cli/test/policy-check.test.ts:129]
- 2026-12-08：定位 policy-check 未加载 settings/rules。 [证据: file packages/cli/src/policy-check.ts:95]
- 2026-12-08：接入 globalSettingsFile/loadSettingsForProject/解析权限规则。 [证据: file packages/cli/src/policy-check.ts:96]
- 2026-12-08：直接调用+真 CLI XDG 两臂转绿；CLI 1934/1934。 [证据: file packages/cli/test/policy-check.test.ts:129]

## Root cause

**共因：文档承诺的“同一装配”没有被代码结构保证。** 预检自己 new 了一份最小 policy，只对齐了档位、
技能根和沙箱；设置里的规则与只读配置是另一条装配路径，没人强制两边同源。
真实会话在 `cli-shared` 里读取 `SETTING_PERMISSION_RULES` 再放入 `policy.rules`；预检漏了这一行。

为什么此前没抓到：既有 policy-check 判据只测内置禁命令/档位/沙箱，从未写 settings 规则；
“同一装配”只是注释承诺，没有判据覆盖 settings 输入。

## Guardrails added

- 预检用与真实会话相同的 `globalSettingsFile` + `loadSettingsForProject`。
- `解析权限规则` 结果传给 `createPolicy.rules`；readRoots/readOnlyPrograms 同步。
- 设置读取 `create:false`，预检不建目录、不写盘。
- 判据：直接调用 + 真 CLI（隔离 HOME/XDG）的 deny rule 都必须拒绝并点名规则；
  项目 `.env` 档位、readOnlyPrograms/readRoots 正负对照、预检不创建目录。
- `spec/policy-history.md` 留档；TODO `U-82` 与本文留档。

## Lessons

1. **“同一装配”要用共享入口保证**：两边各 new 一份 policy 迟早漂。
2. **预检必须覆盖配置输入**：只测内置规则会漏掉用户最关心的自定义规则。
3. **读设置也要只读**：预检不得因读配置创建目录。
4. **真 CLI + 隔离 XDG** 才能证明用户配置路径没接错。

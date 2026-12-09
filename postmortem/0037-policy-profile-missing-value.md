# 0037 — CLI policy check 尾部 --profile 缺值静默回落 env

> 冻结于 2026-12-08。GitHub #141 用真实 `run.ts` 入口稳定复现：`DALUO_PROFILE=read-only` 再加上尾部
> `--profile`，exit 0 且输出“放行”结论。体例见 `spec/postmortem.md`。

## Executive summary

`runPolicyCheckCommand` 的 `取值(args, flag)` 只返回 `args[index + 1]`，尾部 flag 得到 `undefined`，
与“根本没给 flag”不可区分。后续只在 `指定 !== undefined` 时校验，于是尾部 `--profile` 被当成未指定，
档位静默回落到 `DALUO_PROFILE`，并输出一次看似有效的预检。修复是改为按位置消费的解析器：
`--profile` 缺值/下个 flag/`--profile=` 空值都报输入错误 42；命令位置独立记录。

## Impact

- 影响面：所有调用 `daluo policy check` 并带 `--profile` 的脚本/模型；缺值时 exit 0 且给出错误档位结论。
- 严重度：中高。预检本应回答“换了档会怎样”，缺值却给出旧档的肯定结论，脚本会据此放行。
- 未波及：合法 `--profile <档位>`、坏档位 42、危险模式、技能根、沙箱判定。

## Timeline

- 2026-12-07：GitHub #141 报告尾部 `--profile` 被忽略、exit 0。 [证据: file packages/cli/test/policy-check.test.ts:91]
- 同日：定位到 `取值()` 无法区分 flag 缺失与无值。 [证据: file packages/cli/src/policy-check.ts:120]
- 2026-12-08：换成位置解析器；缺值、下个 flag、空等号都回 42。 [证据: file packages/cli/src/policy-check.ts:127]
- 同日：补三类缺值、命令=档位名与真 CLI 子进程判据；CLI 参数面 20/20。 [证据: file packages/cli/test/policy-check.test.ts:91]

## Root cause

**共因：把“取下一个字符串”当成“解析带值选项”。** 位置解析必须知道 flag 是否出现、值是否被消费；
`indexOf+next` 同时丢掉了这两个信息，还会把后续位置参数误当值。正确形态是顺序扫描：遇到 `--profile`
就要求下一项存在且不是 flag；命令位置独立记录；等号形式同样校验非空。

为什么此前没抓到：既有测试都给了完整 `--profile read-only`，没有尾部缺值样本；也没有真 CLI 入口判据，
函数层测试同样漏掉了“命令恰好等于档位名”的解析歧义。

## Guardrails added

- `解析参数()` 顺序消费 `--profile <值>` / `--profile=<值>`；缺值、下个 flag、空等号 ⇒ 42。
- 命令位置独立记录，命令值等于 `read-only` 等档位名不会被吞。
- 判据：四类缺值/未知选项不输出“权限预检/结论”；`--` 后可传形如 flag 的命令；真 `run.ts` 子进程 exit 42；合法显式 profile 仍覆盖 env。
- `spec/policy.md` 补演进节；TODO `U-60` 与本文留档。

## Lessons

1. **带值选项必须按位置解析**：`indexOf+next` 无法表达“出现但无值”。
2. **缺值不能回落默认/环境**：否则用户显式意图被静默改写，输出还会显得完全有效。
3. **真入口判据不可省**：函数层通过不代表 `run.ts` 的退出码与输出通道正确。
4. **命令值可能与 flag 值同形**：解析必须靠位置消费，不能靠字符串相等过滤。

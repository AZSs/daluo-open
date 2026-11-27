import { describe, expect, it } from 'vitest'

import { interpretNonZeroExit, lastSegmentProgram, hasUnquotedPipe } from '../../src/agent/command-semantics.ts'

/**
 * 命令退出码语义表（spec/tools.md 演进「退出码不是布尔」，G2-20）。
 *
 * 缺陷对象：bash 工具此前**只区分成功/超时/abort**——任何非零退出码都被当成 error result，
 * 于是 `grep` 找不到匹配（exit 1）被呈现成工具故障，模型据此无谓重试，完成门也把它记成「验证失败」。
 */

describe('lastSegmentProgram（末段程序名，启发式）', () => {
  it('单命令取首词', () => {
    expect(lastSegmentProgram('grep -rn foo src/')).toBe('grep')
    expect(lastSegmentProgram('  ls -la  ')).toBe('ls')
  })

  it('管道/与或/分号链取**最后**一段（退出码由它决定）', () => {
    expect(lastSegmentProgram('cat f | grep x')).toBe('grep')
    expect(lastSegmentProgram('npm run build && npm test')).toBe('npm')
    expect(lastSegmentProgram('cd /tmp; grep x f')).toBe('grep')
    expect(lastSegmentProgram('grep x f || true')).toBe('true')
  })

  it('引号里的分隔符不是分隔符', () => {
    expect(lastSegmentProgram('echo "a|b;c" | grep z')).toBe('grep')
    expect(lastSegmentProgram(`echo 'x && y' | diff - a.txt`)).toBe('diff')
  })

  it('剥掉路径前缀（/usr/bin/grep → grep）', () => {
    expect(lastSegmentProgram('/usr/bin/grep -q x f')).toBe('grep')
    expect(lastSegmentProgram('git diff --stat')).toBe('git diff')
    expect(lastSegmentProgram('git    grep -n x')).toBe('git grep')
  })

  it('透明 wrapper 剥掉后再看真程序（env/nice/timeout/command/nohup/time）', () => {
    expect(lastSegmentProgram('env grep x f')).toBe('grep')
    expect(lastSegmentProgram('env FOO=1 GREP_OPTIONS= grep x f')).toBe('grep')
    expect(lastSegmentProgram('nice -n 5 grep x f')).toBe('grep')
    expect(lastSegmentProgram('timeout 5 grep x f')).toBe('grep')
    expect(lastSegmentProgram('command grep x f')).toBe('grep')
    expect(lastSegmentProgram('nohup diff a b')).toBe('diff')
    expect(lastSegmentProgram('FOO=1 grep x f')).toBe('grep') // 前置变量赋值不是程序
  })

  it('**不剥**语义不同的 wrapper（sudo 的 1 是权限失败、xargs/sh -c 各有自己的码）', () => {
    expect(lastSegmentProgram('sudo grep x f')).toBe('sudo')
    expect(lastSegmentProgram("sh -c 'grep x f'")).toBe('sh')
    expect(lastSegmentProgram('xargs grep -l foo')).toBe('xargs')
  })

  it('git 全局选项不打断子命令识别（--no-pager / -C <path> / -c k=v）', () => {
    expect(lastSegmentProgram('git --no-pager diff --stat')).toBe('git diff')
    expect(lastSegmentProgram('git -C /repo grep -n x')).toBe('git grep')
    expect(lastSegmentProgram('git -c core.pager=cat diff')).toBe('git diff')
    expect(lastSegmentProgram('git --git-dir=/tmp/g diff')).toBe('git diff')
    expect(lastSegmentProgram('git --no-pager')).toBe('git') // 没子命令 → 保守（表里没有裸 git）
  })

  it('子壳的外壳噪音剥掉（( grep / (grep）', () => {
    expect(lastSegmentProgram('( grep x f )')).toBe('grep')
    expect(lastSegmentProgram('(grep x f)')).toBe('grep')
  })

  it('命令替换赋值（x=$(grep …) / `…`）不受益于本表——保守算失败', () => {
    expect(lastSegmentProgram('x=$(grep zzz f)')).not.toBe('grep')
    expect(interpretNonZeroExit('x=$(grep zzz f)', 1).class).toBe('failure')
    expect(interpretNonZeroExit('var=`grep zzz f`', 1).class).toBe('failure')
  })

  it('空命令 / 认不出 → 空串（调用方按失败处理）', () => {
    expect(lastSegmentProgram('')).toBe('')
    expect(lastSegmentProgram('   ')).toBe('')
  })
})

describe('interpretNonZeroExit（非零退出码的语义判定）', () => {
  it('grep 系：1 = 无匹配（不是故障）', () => {
    for (const cmd of ['grep -rn foo src/', 'egrep x f', 'fgrep x f', 'rg --files | rg foo']) {
      const v = interpretNonZeroExit(cmd, 1)
      expect(v.class, cmd).toBe('negative')
      expect(v.label).toContain('无匹配')
    }
  })

  it('grep 系：2+ 仍是故障（真错——用法错/文件不存在）', () => {
    expect(interpretNonZeroExit('grep -rn foo src/', 2).class).toBe('failure')
  })

  it('diff 1 = 有差异 / test·[ 1 = 条件为假', () => {
    expect(interpretNonZeroExit('diff a.txt b.txt', 1).label).toContain('差异')
    expect(interpretNonZeroExit('test -f x', 1).label).toContain('条件为假')
    expect(interpretNonZeroExit('[ -f x ]', 1).label).toContain('条件为假')
  })

  it('★ find 的 1 是**歧义码**（目录不可访问 vs `-exec` 子命令失败）⇒ 不登记、算失败', () => {
    // 实测：`find . -exec false {} +` → $?=1；`find . -exec sh -c 'exit 3' {} +` → $?=1
    expect(interpretNonZeroExit("find /x -name '*.ts'", 1).class).toBe('failure')
    expect(interpretNonZeroExit("find . -name '*.ts' -exec npm test {} +", 1).class).toBe('failure')
  })

  it('git 子命令：git diff / git grep 的 1 同源语义', () => {
    expect(interpretNonZeroExit('git diff --exit-code', 1).label).toContain('差异')
    expect(interpretNonZeroExit('git grep -n foo', 1).label).toContain('无匹配')
    expect(interpretNonZeroExit('git --no-pager diff --stat', 1).label).toContain('差异')
  })

  it('wrapper 后面照样认得出（env/sudo 的对照）', () => {
    expect(interpretNonZeroExit('env grep x f', 1).class).toBe('negative')
    expect(interpretNonZeroExit('timeout 5 rg foo src/', 1).class).toBe('negative')
    expect(interpretNonZeroExit('sudo grep x f', 1).class).toBe('failure') // 权限失败 ≠ 无匹配
  })

  it('表外的命令一律算故障（保守——不猜）', () => {
    expect(interpretNonZeroExit('npm test', 1).class).toBe('failure')
    expect(interpretNonZeroExit('ls /nope', 1).class).toBe('failure')
    expect(interpretNonZeroExit('git status', 1).class).toBe('failure')
  })

  it('表内的命令用**未登记**的码也是故障（只有明确的码才算否定）', () => {
    expect(interpretNonZeroExit('diff a b', 2).class).toBe('failure')
    expect(interpretNonZeroExit('test -f x', 3).class).toBe('failure')
  })

  it('只认末段：`grep x f && npm test` 的 1 **不**当否定（可能是测试真失败，短路语义不可靠）', () => {
    expect(interpretNonZeroExit('grep x f && npm test', 1).class).toBe('failure')
  })

  it('★ 末段被 `&&` 短路时**不判否定**：`false && grep -q zzz f` 的 1 是**左边那条失败**', () => {
    // 真跑可复现：`npm run build && grep -q x f` 里 build 失败 ⇒ grep 根本没跑，$?=1。
    // 若按末段判成「无匹配，不是失败」，等于把**真失败**包装成否定答案（对模型说反话）。
    expect(interpretNonZeroExit('false && grep -q zzz /etc/hosts', 1).class).toBe('failure')
    expect(interpretNonZeroExit('npm run build && grep -q x f', 1).class).toBe('failure')
    // `||` 不歧义：左边失败右边才跑 ⇒ 末段的码有效；左边成功则整体为 0（不会走到这里）
    expect(interpretNonZeroExit('npm test || grep -q zzz f', 1).class).toBe('negative')
    // `;` 不歧义：无条件顺序执行，末段就是最后跑的
    expect(interpretNonZeroExit('npm test; grep -q zzz f', 1).class).toBe('negative')
  })

  it('`[[ … ]]` 与 `[ … ]` / `test` 同语义（bash 扩展，模型常用）', () => {
    expect(interpretNonZeroExit('[[ -f /nope ]]', 1).label).toContain('条件为假')
    expect(interpretNonZeroExit('[[ -f /nope ]]', 1).class).toBe(interpretNonZeroExit('[ -f /nope ]', 1).class)
  })

  it('末段是表内命令即成立——**但仅当连接符不歧义**（`;`/`|`/`||` 可以，`&&` 不行，见下条）', () => {
    expect(interpretNonZeroExit('npm run build; diff a b', 1).class).toBe('negative')
    expect(interpretNonZeroExit('cat a | diff - b', 1).class).toBe('negative')
  })

  it('失败判定带 label=undefined（不编造理由）', () => {
    expect(interpretNonZeroExit('npm test', 1).label).toBeUndefined()
  })
})

/**
 * **重定向里的 `&` 不是分隔符 + wrapper 的带值选项**（`U-10`，2026-11-27 真机探针）。
 *
 * 两条都是「同一语义、加个最常见写法就判反」的形态，而工具描述明说「`grep` 的 1 不是失败」——
 * 模型在最常见的写法下看不到那句话，只会重试同一条命令。
 */
describe('[AC-1] 重定向与 wrapper 带值选项（U-10）', () => {
  it('★ `2>&1` / `&>` / `>&2` 里的 `&` 不是段分隔符：末段程序仍是 grep', () => {
    expect(lastSegmentProgram('grep -q zzz /etc/hosts 2>&1')).toBe('grep')
    expect(lastSegmentProgram('grep -q zzz /etc/hosts &> /dev/null')).toBe('grep')
    expect(lastSegmentProgram('grep -q zzz /etc/hosts >&2')).toBe('grep')
    expect(lastSegmentProgram('diff a b 2>&1')).toBe('diff')
    expect(lastSegmentProgram('test -f x 2>/dev/null')).toBe('test')
  })

  it('★ `&&` 与裸 `&` 仍是分隔符（别把重定向的修法顺手废掉短路）', () => {
    expect(lastSegmentProgram('false && grep x')).toBe('grep')
    expect(lastSegmentProgram('sleep 1 & grep x')).toBe('grep')
  })

  it('★ wrapper 的**带值选项**连值一起跳：`timeout -s KILL 5 grep` 的末段是 grep（不是 KILL）', () => {
    expect(lastSegmentProgram('timeout -s KILL 5 grep -q zzz f')).toBe('grep')
    // `--signal=KILL` 是**单个 token**（值内联在 `=` 后）⇒ 不用跳值，直接认出 diff
    expect(lastSegmentProgram('timeout --signal=KILL 5 diff a b')).toBe('diff')
    expect(lastSegmentProgram('env -u FOO grep -q zzz f')).toBe('grep')
    expect(lastSegmentProgram('nice -n 5 grep -q zzz f')).toBe('grep')
    expect(lastSegmentProgram('ionice -c 3 diff a b')).toBe('diff')
  })

  it('★ 端到端语义：`grep … 2>&1` 的 1 仍判「无匹配」（不是失败）', () => {
    expect(interpretNonZeroExit('grep -q zzz /etc/hosts 2>&1', 1).class).toBe('negative')
    expect(interpretNonZeroExit('test -f /nope 2>&1', 1).class).toBe('negative')
    expect(interpretNonZeroExit('timeout -s KILL 5 grep -q zzz f', 1).class).toBe('negative')
  })
})

/** **未加引号的管道**（`U-10`）：管道命令的 `$?` 只反映末段 ⇒ 不能当验证证据。 */
describe('[AC-5] hasUnquotedPipe（管道识别）', () => {
  it('★ 裸管道 / 带空格管道 ⇒ true', () => {
    expect(hasUnquotedPipe('npm test | tail -3')).toBe(true)
    expect(hasUnquotedPipe('a|b')).toBe(true)
    expect(hasUnquotedPipe('cat f | grep x | wc -l')).toBe(true)
  })

  it('★ `||` 是逻辑或**不是**管道；引号里的 `|` 也不算', () => {
    expect(hasUnquotedPipe('a || b')).toBe(false)
    expect(hasUnquotedPipe(`grep '|' f`)).toBe(false)
    expect(hasUnquotedPipe('grep "a|b" f')).toBe(false)
    expect(hasUnquotedPipe('echo \\| x')).toBe(false)
  })

  it('★ 没有管道 ⇒ false', () => {
    expect(hasUnquotedPipe('npm test')).toBe(false)
  })
})

/**
 * **表内命令的真错误 vs 否定答案**（`U-10` 第二轮审查 P1）。
 *
 * `git diff --quiet --exit-code HEAD -- .` 在**非 git 目录**里 exit 1，stderr 是
 * `error: Could not access 'HEAD'`。只看退出码会说成「有差异（不是失败）」⇒ 模型以为改动对了，
 * 而那条命令**根本没跑成**（验证被当成通过）。
 *
 * 反向也要钉住：**正常的否定答案不能被 stderr 误伤**（`grep` 的路径警告、非行首的 `error:`）。
 */
describe('[AC-6] 真错误不许当成否定答案（U-10 二轮）', () => {
  it('★ stderr 有 `error:` / `fatal:` ⇒ 判 failure（不是「有差异」）', () => {
    expect(interpretNonZeroExit('git diff --quiet -U', 1, "error: Could not access 'HEAD'").class).toBe('failure')
    expect(interpretNonZeroExit('git diff --quiet', 1, 'fatal: not a git repository').class).toBe('failure')
  })

  it('★ 正常否定答案**不受** stderr 影响（`grep` 的路径警告照旧是「无匹配」）', () => {
    expect(interpretNonZeroExit('grep -q zzz f', 1, 'grep: f: No such file or directory').class).toBe('negative')
    // 非行首的 `error:`（缩进在中间、或作为普通文本出现）不算硬错
    expect(interpretNonZeroExit('grep -q zzz f', 1, 'note: saw an error: inside text').class).toBe('negative')
  })

  it('★ 缩进的 `error:` **不算**（收紧到行首）：避免 diff 上下文行被误判', () => {
    // 行首有空格 ⇒ 不是 git 自己的硬错前缀（这是第一版 `\\s*` 的漏洞）
    expect(interpretNonZeroExit('git diff --quiet', 1, '  error: this is diff context').class).toBe('negative')
  })
})

/** **引号里的真实管道**（第三轮审查 P1-2）：`$(…)` / 反引号 / `bash -c` 的内层都是真管道。 */
describe('[AC-8] 引号里的管道识别（U-10 三轮）', () => {
  it('★ 命令替换 `$( … | … )` 与反引号 ⇒ 是管道', () => {
    expect(hasUnquotedPipe('x="$(npm test | tail -1)"')).toBe(true)
    expect(hasUnquotedPipe('x=`npm test | tail -1`')).toBe(true)
  })

  it('★ `bash -c \'… | …\'` ⇒ 是管道；`grep -c \'a|b\'` **不是**（那个 `-c` 是计数）', () => {
    expect(hasUnquotedPipe(`bash -c 'npm test | tail -3'`)).toBe(true)
    expect(hasUnquotedPipe(`sh -c 'a | b'`)).toBe(true)
    expect(hasUnquotedPipe(`grep -c 'a|b' f`), '正则里的字面竖线不算管道').toBe(false)
    expect(hasUnquotedPipe(`awk -F'|' '{print $1}' f`)).toBe(false)
  })
})

/** **硬错门只对 git 认**（第四轮审查 P2）：否则 `grep` 把警告打到 stderr 也会被翻成失败。 */
describe('[AC-17] 硬错前缀限定 git（U-10 四轮）', () => {
  it('★ 非 git 命令：stderr 行首 `error:` **不改变**否定答案', () => {
    expect(interpretNonZeroExit('grep -q zzz f', 1, 'error: something the grep wrapper said').class, '★ 只对 git 认').toBe('negative')
    expect(interpretNonZeroExit('diff a b', 1, 'error: permission denied').class).toBe('negative')
  })
  it('★ git 命令：行首 `error:` / `fatal:` ⇒ failure', () => {
    expect(interpretNonZeroExit('git diff --quiet', 1, "error: Could not access 'HEAD'").class).toBe('failure')
    expect(interpretNonZeroExit('git grep -q x', 1, 'fatal: not a git repository').class).toBe('failure')
  })
})

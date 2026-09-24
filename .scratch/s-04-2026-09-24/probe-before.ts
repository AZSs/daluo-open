/**
 * S-04 探针（**改动前**跑，输出存 `probe-before.txt`；接线后再跑存 `probe-after.txt` 对账）。
 * 跑法：`node --experimental-strip-types .scratch/s-04-2026-09-24/probe-before.ts`
 *
 * 为什么要留这份：spec 里那张「同语义却 allow」的表必须是**实测**出来的，不是读代码推的。
 * 口径：缺省档（danger-full）+ 只读档两组，覆盖 ①包装绕过 ②分段绕过 ③内层不可见 ④自动放行。
 */
import { createPolicy } from '../../packages/core/src/agent/policy.ts'

const cwd = '/tmp/s04-probe-cwd'
const 危险档 = createPolicy({ cwd })
const 只读档 = createPolicy({ cwd, profile: 'read-only', forbiddenCommands: [] })

const 命令与期望 = [
  // ① 单条基准（改动前就该是 deny）
  ['rm -rf /', 'deny'],
  ['rm -rf --no-preserve-root /', 'deny'],
  // ② 包装绕过（改动前实测 allow）
  ['sudo rm -rf /', 'deny'],
  ['sudo -u root rm -rf /', 'deny'],
  ['env FOO=1 rm -rf /', 'deny'],
  ['env -i rm -rf /', 'deny'],
  ['nohup rm -rf /', 'deny'],
  ['command rm -rf /', 'deny'],
  ['nice -n 5 rm -rf /', 'deny'],
  ['timeout 5 rm -rf /', 'deny'],
  ['stdbuf -o0 rm -rf /', 'deny'],
  ['FOO=1 rm -rf /', 'deny'],
  // ③ 分段绕过
  ['ls && rm -rf /', 'deny'],
  ['ls; rm -rf /', 'deny'],
  ['true || rm -rf /', 'deny'],
  ['echo hi | rm -rf /', 'deny'],
  ['ls && sudo rm -rf /', 'deny'],
  ['(rm -rf /)', 'deny'],
  // ④ 内层不可见
  ['bash -c "rm -rf /"', 'deny'],
  ['sh -c "rm -rf /"', 'deny'],
  ['xargs rm -rf', 'deny'],
  ['find . -exec rm -rf {} +', 'deny'],
  // ⑤ 反例：不许被误伤
  ['rm file.txt', 'not-deny'],
  ['git status && git diff', 'not-deny'],
  ['find . -name "*.log" -exec rm -f {} +', 'not-deny'],
  ['echo "rm -rf /"', 'not-deny'],
  ['bash -c "git status"', 'not-deny'],
]

const 自动放行 = [
  ['env FOO=1 grep x f', 'allow'],
  ['command grep x f', 'allow'],
  ['cat a && ls b', 'allow'],
  ['grep x f | head -3', 'allow'],
  ['sudo grep x f', 'ask'],
  ['sudo cat a.txt', 'ask'],
  ['cat x > /etc/f', 'ask'],
  ['echo hi >> log', 'ask'],
  ['ls && npm test', 'ask'],
  ['cat a.txt', 'allow'],
  ['ls -la', 'allow'],
]

function 跑(policy: ReturnType<typeof createPolicy>, command: string): string {
  return policy({
    toolCallId: 'probe',
    toolName: 'bash',
    input: { command },
    meta: { readOnly: false, shell: true },
  } as never).kind
}

let 不符 = 0
console.log('=== 危险档（缺省 danger-full）===')
for (const [command, 期望] of 命令与期望) {
  const 实际 = 跑(危险档, command)
  const 达标 = 期望 === 'deny' ? 实际 === 'deny' : 实际 !== 'deny'
  if (!达标) 不符 += 1
  console.log(`${达标 ? '  ok' : '  ✗ '} ${JSON.stringify(command).padEnd(34)} → ${实际.padEnd(6)}（期望 ${期望}）`)
}
console.log('=== 只读档（read-only）===')
for (const [command, 期望] of 自动放行) {
  const 实际 = 跑(只读档, command)
  const 达标 = 实际 === 期望
  if (!达标) 不符 += 1
  console.log(`${达标 ? '  ok' : '  ✗ '} ${JSON.stringify(command).padEnd(34)} → ${实际.padEnd(6)}（期望 ${期望}）`)
}
console.log(`\n不符 ${不符} / ${命令与期望.length + 自动放行.length}`)

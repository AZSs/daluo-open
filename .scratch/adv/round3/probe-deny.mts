import { createPolicy } from '/Users/zhangzhi/Documents/myproject/daluo/packages/core/src/agent/policy.ts'
type Any = Record<string, any>
const cwd = '/tmp/daluo-adv-r3'
const 判 = (cfg: Any, command: string): string => {
  try {
    const out = createPolicy({ cwd, ...cfg } as never)({ toolCallId: 'c1', toolName: 'bash', input: { command }, 工作目录: cwd, meta: { shell: true } } as never) as Any
    return String(out?.kind ?? 'undefined')
  } catch (e) { return 'ERR ' + String((e as Error).message).slice(0, 50) }
}
const base: Any = { profile: 'danger-full', enableBashSandbox: true }
const rules: Any = { ...base, rules: [{ action: 'deny', tool: 'bash', prefix: 'rm' }] }
const 案例 = [
  'rm x',
  'sudo rm x',
  'env A=1 rm x',
  `bash -c "rm x"`,
  `echo "$(rm x)"`,       // 命令替换
  `echo $(rm x)`,          // 无引号替换
  'FOO=$(a) rm x',         // 赋值值里是替换
  `\rm x`,                 // 反斜杠
  'command -- rm x',
]
for (const c of 案例) console.log(`${判(rules, c).padEnd(8)} ${c}`)

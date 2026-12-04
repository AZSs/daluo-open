const { 扫描命令 } = await import('/Users/zhangzhi/Documents/myproject/daluo/packages/core/src/agent/bash-command-scan.ts')
const { 命中危险命令 } = await import('/Users/zhangzhi/Documents/myproject/daluo/packages/core/src/agent/danger-patterns.ts')

const 案例: [string, string][] = [
  ['基线-裸替换', 'echo $(poweroff)'],
  ['双引号里有撇号', `echo "don't $(poweroff)"`],
  ['双引号里无撇号', `echo "ok $(poweroff)"`],
  ['双引号撇号+rm', `echo "don't $(rm -rf /tmp/x)"`],
]
for (const [名, 命令] of 案例) {
  const 段s = 扫描命令(命令)
  const 危 = 命中危险命令(段s, 命令)
  console.log(`${名.padEnd(20)} => 段数=${段s.length} 有动态=${段s.some((x: any) => x.动态 === true)} 危险=${危?.模式 ?? '无'}`)
  console.log('    段程序:', JSON.stringify(段s.map((x: any) => x.program)))
}

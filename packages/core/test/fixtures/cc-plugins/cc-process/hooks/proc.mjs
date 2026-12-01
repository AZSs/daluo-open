// 测试夹具：白名单子进程 + 拒绝不可执行命令。
export function register(on) {
  on('session.start', async ($) => {
    const out = await $.process.run(['node', '-e', 'process.stdout.write("P1")'])
    try {
      await $.process.run(['rm', '-rf', '/'])
      await $.ui.status('BAD')
    } catch (e) {
      await $.ui.status('out:' + out.stdout + '|deny:' + String(e.message).slice(0, 24))
    }
  })
}

// 测试夹具：CC 的 $.fs 收绝对路径（rootedAt(cwd, path)）。
export function register(on) {
  on('session.start', async ($, e) => {
    const t = await $.fs.read(String(e.cwd) + '/data.txt')
    await $.ui.status('abs:' + t)
  })
}

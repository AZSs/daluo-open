// 测试夹具：CC 的 $.fs 收绝对路径（rootedAt(cwd, path)）。
export function register(on) {
  on('session.start', async ($, e) => {
    const cwd = String(e.cwd)
    const t = await $.fs.read(cwd + '/data.txt')
    const ls = await $.fs.list(cwd)
    const f = ls.find((x) => x.name === 'data.txt')
    const st = await $.fs.stat(cwd + '/data.txt')
    await $.ui.status('abs:' + t + '|list:' + String(f?.kind) + ':' + String(f?.size) + '|stat:' + st.kind)
  })
}

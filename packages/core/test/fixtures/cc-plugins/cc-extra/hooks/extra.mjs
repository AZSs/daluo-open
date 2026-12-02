// 测试夹具：env / noun / tool.call 三件。
export function register(on) {
  on('tool.call', ($, e, next) => e.tool === 'Bash' ? { deny: 'tool-no' } : next(e))
  on('session.start', async ($) => {
    $.env.set('K', 'V')
    const v = $.env.get('K')
    await $.noun.event('ping', { n: 1 })
    const r = await $.tool.call({ tool: 'Bash', command: 'ls' })
    await $.ui.status('env:' + v + '|' + JSON.stringify(r))
  })
}

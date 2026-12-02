// 测试夹具：CC 社区写法的最小守卫（不是官方示例）。
export function register(on) {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.command === 'gap') return $.process.run(['echo'])
    if (/rm -rf/.test(String(e.command))) return { deny: 'guard: rm -rf blocked' }
    return next(e)
  })
  on('prompt.submit', async ($, e, next) => {
    await next({ ...e, text: `${e.text} [cc]` })
    return { ...e, text: `${e.text} [cc]` }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return Box({ flexDirection: 'row', children: [Text({ children: 'GUARD' })] })
  })
}

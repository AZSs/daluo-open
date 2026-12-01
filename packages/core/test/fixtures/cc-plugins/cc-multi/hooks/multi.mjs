// 测试夹具：两个 pane + 按钮回调。
export function register(on) {
  on('session.start', async ($) => {
    await $.ui.open({ id: 'a', focus: true })
    await $.ui.open({ id: 'b' })
  })
  on('ui.render', { component: 'Pane' }, ($, e, next) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    if (e.requestId === 'a') {
      return Box({ flexDirection: 'column', children: [
        Text({ children: 'A-PANE' }),
        Button({ key: 'goA', label: 'Go', onPress: async () => { await $.ui.status('pressed-A') } }),
      ] })
    }
    if (e.requestId === 'b') return Text({ children: 'B-PANE' })
    return next(e)
  })
}

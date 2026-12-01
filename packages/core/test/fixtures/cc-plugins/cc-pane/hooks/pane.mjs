// 测试夹具：CC Pane + Raster + Button 的最小形态。
export function register(on) {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'go', description: 'Go' })
    await $.ui.open({ id: 'pane-1', title: 'Pane', focus: true })
    await $.ui.blit({ requestId: 'pane-1', key: 'map', cells: 'ZZ', columns: 2, rows: 1 })
    return next(e)
  })
  on('command.run', { command: 'go' }, () => ({ text: 'RAN' }))
  on('ui.render', { component: 'Pane' }, ($, e, next) => {
    if (e.requestId !== 'pane-1') return next(e)
    const { Box, Text, Raster, Button } = $.ui.resolve(e)
    $.ui.status('cols:' + String(e.props.bodyColumns))
    return Box({
      flexDirection: 'column',
      children: [
        Text({ children: 'PANE-OK', bold: true }),
        Raster({ key: 'map', cells: 'ab', columns: 2, rows: 1, alt: 'AB' }),
        Raster({ key: 'other', cells: 'xy', columns: 2, rows: 1, alt: 'XY' }),
        Button({ key: 'go', label: 'Go' }),
      ],
    })
  })
}

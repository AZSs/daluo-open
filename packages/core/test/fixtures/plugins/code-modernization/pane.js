/**
 * code-modernization 夹具的 pane（AC-23 / AC-35）：用 `$.ui.blit` 把工作区的迁移地图
 * 画成字符矩阵；进度存 `$.store`；工作区里的 `map.json` 用 `$.fs` 读。
 *
 * 这是**自建夹具**（上游源码本地不可得）：按此前实测的能力面（ui.status/blit/Raster、
 * store、fs、clock.after）复刻出「真实插件会怎么用」的形状。
 */
module.exports.register = function ($) {
  var 进度 = Number($.store.get('progress') || 0)
  var 地图 = { cols: 6, rows: 3, cells: '......\n......\n......' }
  try {
    var raw = JSON.parse($.fs.read('map.json'))
    if (raw && typeof raw.cols === 'number' && typeof raw.rows === 'number' && typeof raw.cells === 'string') 地图 = raw
  } catch (e) { /* 没有工作区/没有文件：保留空地图 */ }

  $.ui.blit({ cells: 地图.cells, columns: 地图.cols, rows: 地图.rows, alt: '迁移地图' })
  $.ui.status('迁移进度 ' + 进度 + '/12')
  $.command.register('advance', {
    description: '推进一格进度',
    run: function () {
      var 下一个 = Math.min(12, Number($.store.get('progress') || 0) + 1)
      $.store.set('progress', 下一个)
      $.ui.status('迁移进度 ' + 下一个 + '/12')
    }
  })
  $.clock.after(200, function () {
    var 最新 = Number($.store.get('progress') || 0)
    $.ui.status('迁移进度 ' + 最新 + '/12 · 待命')
  })
}

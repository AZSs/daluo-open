/**
 * code-modernization 夹具的 pane（AC-23 / AC-35）：用 `$.ui.blit` 把工作区的迁移地图
 * 画成字符矩阵；进度存 `$.store`；工作区里的 `map.json` 用 `$.fs` 读。
 *
 * 这是**自建夹具**（上游源码本地不可得）：按此前实测的能力面复刻「真实插件会怎么用」。
 * 覆盖的是**装载闭环**所需的子集（不是能力面全覆盖）；`.js` 走编译直通，编译正确性由 AC-6 的 tsx 用例钉。
 */
module.exports.register = function ($) {
  var 进度 = Number($.store.get('progress') || 0)
  // cells 是**连续矩阵**（换行也算一个 cell）：默认 18 = 6×3，不能写带换行的展示串
  var 地图 = { cols: 6, rows: 3, cells: '..................' }
  try {
    var raw = JSON.parse($.fs.read('map.json'))
    if (raw && typeof raw.cols === 'number' && typeof raw.rows === 'number' && typeof raw.cells === 'string') 地图 = raw
  } catch (e) {
    // 降级**要看得见**（否则「没地图」和「夹具坏了」在屏上一样）
    $.ui.toast('地图不可读：' + String(e && e.message ? e.message : e))
  }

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
  $.command.register('save', {
    description: '把进度写进工作区（演示 $.fs.write）',
    run: function () {
      try {
        var p = Number($.store.get('progress') || 0)
        $.fs.write('progress.txt', '进度 ' + p + '/12')
        $.ui.status('已保存 progress.txt')
      } catch (e) { $.ui.status('保存失败：' + String(e && e.message ? e.message : e)) }
    }
  })
  $.clock.after(200, function () {
    var 最新 = Number($.store.get('progress') || 0)
    $.ui.status('迁移进度 ' + 最新 + '/12 · 待命')
  })
}

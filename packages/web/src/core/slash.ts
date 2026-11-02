// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `slash-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 当前插入符所在的命令名 token（**行首 / + 名字形态**，出现空白就结束——那时在写参数，菜单该收）。
    名字形态与 core 的注册表同一条规则（小写字母开头、只含小写字母/数字/连字符）：
    于是 /Users/zhangzhi 这种**路径不会被当成命令**（大写字母不匹配）。 */
export function activeCmdName(line) {
  var m = /^\/([a-z][a-z0-9-]*)?$/.exec(line)
  return m ? (m[1] || '') : null
}

export function queryCmds() {
  var ta = $('prompt')
  var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
  var line = ta.value.slice(0, caret).split(NL).pop() || ''
  var q = activeCmdName(line)
  if (q === null) return hideCmds()
  var 画 = function () {
    cmdList = cmdAll.filter(function (c) { return c.name.indexOf(q) === 0 })
    cmdIndex = cmdList.length > 0 ? 0 : -1
    renderCmds()
  }
  if (cmdAll !== null) return 画()
  fetch('/commands').then(function (r) { return r.json() }).then(function (j) {
    cmdAll = j.commands || []
    画()
  }).catch(function () { hideCmds() })
}

export function scheduleCmds() {
  if (cmdTimer !== null) clearTimeout(cmdTimer)
  cmdTimer = setTimeout(function () { cmdTimer = null; queryCmds() }, 60)
}

/** 命令行形态（**与 core 的注册表同形**）：/name 后面可以跟参数；名字形态不对就不是命令。 */
export function commandLineOf(text) {
  var m = /^\/([a-z][a-z0-9-]*)(\s[\s\S]*)?$/.exec(text)
  return m ? { name: m[1], line: text } : null
}

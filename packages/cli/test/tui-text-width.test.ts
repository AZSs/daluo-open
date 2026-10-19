/**
 * 按宽折行的判据（spec/tui.md 刀29）。
 *
 * 为什么这一层必须有单测：折行的两处消费（帮助正文、`/model` 那类只读面板之外的一切）都在真 pty 里，
 * 而「续行缩进几列」「宽字符会不会被切半格」「没有空白可断时怎么办」在屏上只能靠肉眼读出来——
 * 刀29 之前正是**没读**才把候选表折成两行（6 条候选占 13 行，续行比条目还浅，看着像多出几条命令）。
 *
 * 与 `clipToWidth`（裁）是一对：裁给**列表**，折给**文档**。两条不变量：
 * ① 每行**显示列**不超宽（不是码元数）；② 串起来还是原话（折行不许丢字，断点处的空白除外）。
 */
import { describe, expect, it } from 'vitest'

import { displayWidth, sliceColumns, wrapToWidth } from '../src/tui/text-width.ts'
import { helpLines } from '../src/tui/commands.ts'
import { GUTTER } from '../src/tui/layout.ts'

/** 行宽不变量：按**显示列**算（中文 2 列），不是码元数（`.length` 会让中文行在屏上长一倍）。 */
function 每行不超(行: readonly string[], 宽: number): void {
  for (const l of 行) {
    expect(displayWidth(l), `宽度 ${宽} 下这行超了：${JSON.stringify(l)}`).toBeLessThanOrEqual(宽)
  }
}

describe('wrapToWidth（按显示列折行，刀29）', () => {
  it('装得下就**原样一行**（一行进一行出：调用方不必先判一次宽度）', () => {
    expect(wrapToWidth('简短', 20)).toEqual(['简短'])
    expect(wrapToWidth('abc def', 7)).toEqual(['abc def']) // 正好 7 列：不算超
    expect(wrapToWidth('', 10)).toEqual(['']) // 空行还是空行（不是空数组）
  })

  it('不知道宽度就别假装知道（`width <= 0` ⇒ 原样一行）', () => {
    expect(wrapToWidth('很长很长的一句话', 0)).toEqual(['很长很长的一句话'])
  })

  it('★ 优先在**空白处**断：不把词从中间劈开（`rewind` 不许拆成 `/re` + `wind`）', () => {
    expect(wrapToWidth('aaa rewind', 6)).toEqual(['aaa', 'rewind'])
    expect(wrapToWidth('aa bb cc dd', 6)).toEqual(['aa bb', 'cc dd'])
  })

  it('★ 没有空白可断（中文正文 / 长 token）才按列硬断——宽字符按列记，不切半格', () => {
    expect(wrapToWidth('中文中文', 4)).toEqual(['中文', '中文'])
    expect(wrapToWidth('中文', 3)).toEqual(['中', '文']) // 奇数宽：宁可只放一个，也不切半格
    expect(wrapToWidth('abcdef', 4)).toEqual(['abcd', 'ef'])
  })

  it('★ 续行缩进 `indent` 列（悬挂缩进）：首行不带、续行都带', () => {
    const 行 = wrapToWidth('中文中文中文', 6, 2)
    expect(行).toEqual(['中文中', '  文中', '  文'])
    expect(行[0]!.startsWith(' ')).toBe(false)
    for (const l of 行.slice(1)) expect(l.startsWith('  ')).toBe(true)
  })

  it('断点处的空白不带到下一行行首（否则续行的缩进会越攒越深）', () => {
    const 行 = wrapToWidth('甲 乙 丙 丁 戊', 6, 2)
    每行不超(行, 6) // 缩进 + 正文一起算在宽里
    for (const l of 行.slice(1)) expect(l).not.toMatch(/^ {3,}/) // 不会出现「缩进 + 断点空格」
  })

  it('★ 不丢字：把折行拼回去 == 原话（没空白的那种文本里，空白一个字都不该少）', () => {
    const 原 = '缓存靠hash算，键是用户id与请求路径的拼接'
    for (const 宽 of [4, 7, 13, 40]) {
      const 行 = wrapToWidth(原, 宽)
      每行不超(行, 宽)
      expect(行.join(''), `宽度 ${宽} 下折出来的不是原话`).toBe(原)
    }
  })

  it('极小宽度也不打转（一个宽字符都比可用宽还大时，硬吃一个）', () => {
    expect(wrapToWidth('中文', 1)).toEqual(['中', '文'])
    expect(wrapToWidth('中', 1)).toEqual(['中'])
  })
})

/**
 * 刀35 的**避头尾**（行首禁则 / 行尾禁则）。
 *
 * 中文正文没有空白可断 ⇒ 断点按列硬断，于是断点**会正好落在标点上**：行首冒出一个 `，`/`。`，
 * 或者行尾孤零零挂着一个 `（`。单看每一行都不超宽，但整段读起来就是「机器折的」。
 * 两条不变量：① 断点过禁则往回退一个字（一行至少留一个字，绝不打转）；
 * ② 退了也仍**每行不超宽、拼回来还是原话**（退只会让上一行更短）。
 */
describe('避头尾（spec/tui.md 刀35）', () => {
  const 行首禁则 = '、。，．：；？！）］｝』」%'
  const 行尾禁则 = '（［｛『「'

  it('★ 断点落在逗号上 ⇒ 往回退一个字（旧实况：下一行以 `，` 开头）', () => {
    const 行 = wrapToWidth('甲乙丙丁戊，己庚', 10)
    expect(行, '退掉「戊」，让「戊，」一起到下一行').toEqual(['甲乙丙丁', '戊，己庚'])
    expect(行.join('')).toBe('甲乙丙丁戊，己庚')
  })

  it('★ 行尾不许挂开括号（`（` 留在行尾 = 把后半句整个甩到下一行）', () => {
    const 行 = wrapToWidth('甲乙丙丁（戊己', 10)
    expect(行, '`（` 跟着后文走，不留在行尾').toEqual(['甲乙丙丁', '（戊己'])
    for (const l of 行) expect(行尾禁则.includes(l.at(-1)!), `行尾是开括号：${l}`).toBe(false)
  })

  it('★ 连续标点连着退（`……` / `」`），退到「一行至少一个字」为止', () => {
    expect(wrapToWidth('他说「这是引用」，然后停下', 9)).toEqual(['他说「这', '是引', '用」，然', '后停下'])
    // 两个标点连在一起 ⇒ 一步不够，得连着退（`…` 在 string-width 里是窄的，故按 1 列算）
    expect(wrapToWidth('甲乙……丙丁', 5)).toEqual(['甲', '乙……', '丙丁'])
    // 一行只有一个标点可放 ⇒ 退无可退，宁可让它当行首，也不能原地打转
    expect(wrapToWidth('。。', 3)).toEqual(['。', '。'])
  })

  it('★ 退了也不许超宽、不许丢字（标点密集的中文，多个宽度）', () => {
    const 原 = '第一句，第二句、第三句；第四句：第五句？第六句！'
    for (const 宽 of [4, 7, 9, 13, 21]) {
      const 行 = wrapToWidth(原, 宽)
      每行不超(行, 宽)
      expect(行.join(''), `宽度 ${宽} 下折出来的不是原话`).toBe(原)
      for (const l of 行.slice(1)) expect(行首禁则.includes(l[0]!), `宽度 ${宽} 下行首是标点：${l}`).toBe(false)
    }
  })
})

/**
 * 刀39：**断点只在「会劈开一个 ASCII 词」时才退回空白**。
 *
 * 实帧起因（打印版 `/help` 落进消息区那一屏）：中文句子里夹着一两个空格，旧规则「退到最后一个
 * 装得下的空白」会把断点从第 40 列一路拖回第 8 列——**一行 40 列只用了 8 列**，剩下的全挤进下一行。
 * 中文任意字间都能断，只有 **ASCII 词**（`rewind`、`Ctrl+A`）拆开才真的看不懂，所以该问的是
 * 「按列断会不会劈开一个词」，而不是「这一行有没有空白」。
 */
describe('断点只避开 ASCII 词（spec/tui.md 刀39）', () => {
  it('★ 中文长串：断在列上，不再退到很早的那个空白（旧实况：40 列只用 8 列）', () => {
    const 原 = '↑ / ↓  —  编辑区内走光标然后一直继续下去不要停'
    expect(wrapToWidth(原, 40), '刀39 之前是 `[↑ / ↓  —](8 列) + [编辑区内…不要停](36 列)`')
      .toEqual(['↑ / ↓  —  编辑区内走光标然后一直继续下去', '不要停'])
  })

  it('★ 中文里夹一个空格：空格不算可断点（按列断到 12 列）', () => {
    expect(wrapToWidth('甲乙 丙丁戊己庚辛壬癸子丑寅', 12), '刀39 之前首行是 `甲乙`（白扔 8 列）')
      .toEqual(['甲乙 丙丁戊', '己庚辛壬癸子', '丑寅'])
  })

  it('★ ASCII 词照旧不许劈开：整词挪到下一行（退无可退才硬断）', () => {
    expect(wrapToWidth('缓存靠 hash 算', 8), '`hash` 跨在断点上 ⇒ 退到它前面那个空白').toEqual(['缓存靠', 'hash 算'])
    expect(wrapToWidth('aaabbb ccc', 4), '整行没有空白可退 ⇒ 按列硬断，不能原地打转').toEqual(['aaab', 'bb', 'ccc'])
  })

  it('★ 多个宽度下都不超宽、不丢字（只丢断点那个空白）', () => {
    const 无空 = (s: string): string => s.replace(/\s+/g, '')
    for (const 原 of ['↑ / ↓  —  编辑区内走光标；Ctrl+A / Ctrl+E 到行首行尾', '甲乙 丙丁戊己庚 辛壬癸子丑寅']) {
      for (const 宽 of [6, 11, 20, 33]) {
        const 行 = wrapToWidth(原, 宽)
        每行不超(行, 宽)
        expect(无空(行.join('')), `宽度 ${宽} 下折出来的不是原话`).toBe(无空(原))
      }
    }
  })
})

/**
 * 刀40：劈开词时退到**词头**，而不是「上一个空白」。
 *
 * 刀39 把「有没有空白」换成了「会不会劈开 ASCII 词」，但**退到哪里**还是老规矩——退到最后一个空白。
 * 中文句子里那个空白可能远在几十列之前：打印版 `/help` 的实帧是 `[↑ / ↓  —](14 列)` +
 * `[…/stat](72 列)` + `[us）里移动候选]`——既白扔 60 列，又把 `/status` 切成两半。
 * 正确的做法是**只把这个词整块挪到下一行**（词头就是断点），一行能留多少列留多少列。
 */
describe('劈开词时退到词头（spec/tui.md 刀40）', () => {
  const 实帧 = '↑ / ↓  —  编辑区内走光标；到头则翻输入历史；模态面板（/model、/rewind、/theme、/status）里移动候选'

  it('★ 上一个空白很远也不退回去（旧实况：首行 14 列 + `/status` 被切成 `/stat` `us`）', () => {
    const 行 = wrapToWidth(实帧, 74)
    expect(行).toEqual([
      '↑ / ↓  —  编辑区内走光标；到头则翻输入历史；模态面板（/model、/rewind、',
      '/theme、/status）里移动候选',
    ])
    expect(displayWidth(行[0]!), '首行得用满版心（旧实况 14 列）').toBeGreaterThan(70)
  })

  it('★ 词整块挪到下一行，不切成两半（40 列下两处都是整词）', () => {
    expect(wrapToWidth(实帧, 40)).toEqual([
      '↑ / ↓  —  编辑区内走光标；到头则翻输入历',
      '史；模态面板（/model、/rewind、/theme、',
      '/status）里移动候选',
    ])
    每行不超(wrapToWidth(实帧, 40), 40)
  })

  it('★ 整行就是一个长词 ⇒ 退无可退，按列硬断（一定要有进展，不死循环）', () => {
    expect(wrapToWidth('a'.repeat(20), 6)).toEqual(['aaaaaa', 'aaaaaa', 'aaaaaa', 'aa'])
    // 词头正好落在行首（前面没有可退的正文）同理
    expect(wrapToWidth('abcdefgh', 4)).toEqual(['abcd', 'efgh'])
  })
})

/**
 * 刀42：**长过一个词的东西**（日志路径、URL）怎么折。
 *
 * 刀40 的「整词挪下一行」在**词本身比一行还长**时反噬：整词下移后首行只剩前缀，末行剩一个字符
 * （`/status` 实帧：`  日志` / `   /private/…/T/` / `   …json` / `   l`）。词既然放不下一行，
 * 就该在它**内部**的天然断点上断——`/` 之后（路径段边界），其次是 `-` `.` `_` 之后。
 */
describe('长词的断点：软分隔（spec/tui.md 刀42）', () => {
  const 路径 = '/private/var/folders/t5/8wf84qq16pq1rxfzz07nbj5c0000gn/T/daluo-tui-e2e-x/.daluo/sessions/s-1792377004834.jsonl'

  it('★ 比一行还长的路径：断在 `/` 之后（不是 `.` 之后 ⇒ 末行不是孤零零的 `jsonl`）', () => {
    const 行 = wrapToWidth(`  日志 ${路径}`, 72, 7)
    expect(行).toEqual([
      '  日志 /private/var/folders/t5/8wf84qq16pq1rxfzz07nbj5c0000gn/T/',
      '       daluo-tui-e2e-x/.daluo/sessions/s-1792377004834.jsonl',
    ])
    每行不超(行, 72)
    expect(行.join('').replace(/\s+/g, ''), '一字不差').toBe(`日志${路径}`)
  })

  it('★ 断得再窄也守两条：每行不超宽、断点之后两截都完整（末行不长于 8 列就行）', () => {
    for (const 宽 of [24, 30, 40, 56]) {
      const 行 = wrapToWidth(路径, 宽, 0)
      每行不超(行, 宽)
      expect(行.join(''), `宽度 ${宽} 下丢字了`).toBe(路径)
      for (const l of 行.slice(0, -1)) expect(l.length, `宽度 ${宽} 下这行没断在分隔符之后：${l}`).toBeGreaterThan(宽 / 2)
    }
  })

  it('★ 词装得下一行时照旧整块挪（软分隔只在「放不下」时才用）', () => {
    expect(wrapToWidth('缓存靠 hash 算', 8)).toEqual(['缓存靠', 'hash 算'])
    expect(wrapToWidth('说明见 src/tui/text-width.ts', 24), '`src/tui/text-width.ts`（21 列）在 24 列里装得下 ⇒ 整块下来')
      .toEqual(['说明见', 'src/tui/text-width.ts'])
  })

  it('★ 一个分隔符都没有的纯长串：按列硬断（不许原地打转）', () => {
    expect(wrapToWidth('x'.repeat(60), 20)).toEqual(['x'.repeat(20), 'x'.repeat(20), 'x'.repeat(20)])
  })
})

/**
 * 刀30 的**横向开窗**：输入区那行长草稿不许折行（折出来的第二行会把根盒撑大 ⇒ 输入区与状态栏
 * 被顶出屏幕），屏幕只画贴着光标的那一窗。三条不变量：每窗不超宽、宽字符不切半格、拼回来不丢字。
 */
describe('sliceColumns（按列取一窗，刀30）', () => {
  it('从中间取：只拿落在窗口里的字符', () => {
    expect(sliceColumns('abcdefgh', 2, 3)).toBe('cde')
    expect(sliceColumns('abcdefgh', 0, 8)).toBe('abcdefgh')
    expect(sliceColumns('abcdefgh', 6, 10), '窗口伸出行尾 ⇒ 有多少给多少').toBe('gh')
  })

  it('★ 宽字符按列记：跨越窗口边界的那个**不切半格**（宁可空一格）', () => {
    expect(sliceColumns('中文中文', 0, 4)).toBe('中文')
    expect(sliceColumns('中文中文', 1, 4), '窗口从「中」中间起 ⇒ 那个字丢掉，不切半格').toBe('文')
    expect(sliceColumns('中文中文', 2, 4)).toBe('文中')
  })

  it('窗口在文本之外：给空串（不是打转、也不是把整段端出来）', () => {
    expect(sliceColumns('abc', 5, 3)).toBe('')
    expect(sliceColumns('', 0, 10)).toBe('')
    expect(sliceColumns('abc', 0, 0)).toBe('')
    expect(sliceColumns('abc', 0, -1)).toBe('')
  })
})

describe('helpLines(内容宽)（文档折行，刀29）', () => {
  const 宽s = [20, 40, 76]

  it('★ 给了宽度：每一行都不超宽（80 列终端下版心是 76 列）', () => {
    for (const 宽 of 宽s) 每行不超(helpLines(宽), 宽)
  })

  it('★ 续行缩进到条目正文的下一格（`GUTTER * 2`）——不许比条目**浅**（那正是刀29 修的实况）', () => {
    for (const 宽 of 宽s) {
      // 挑一条在 76 列下**确实会折**的长条目（`/context` 那行 94 列）来钉这条规矩：
      // 折出来的第二行必须是「4 列缩进 + 正文」。缩进 2 列就是 ink 折行的样子（与条目平齐 ⇒ 像多出一条命令）。
      const 行 = helpLines(宽)
      const 起 = 行.findIndex((l) => l.includes('/context'))
      expect(起, '/context 在命令表里').toBeGreaterThan(0)
      expect(行[起]!.startsWith('  /context'), '首行照旧是 2 列缩进的条目').toBe(true)
      const 续 = 行[起 + 1]!
      expect(续.trimStart().startsWith('/cost'), `（前提：/context 的说明在 ${宽} 列下装不下，确实折行）`).toBe(false)
      expect(续, `续行得是 4 列缩进（拿到的是 ${JSON.stringify(续)}）`).toMatch(/^ {4}\S/)
      // 全部行的缩进只许有三档：0（分段标题）/ 2（条目首行）/ 4（续行）——档位混了就是「续行外凸」
      for (const l of 行) {
        const 缩进 = l.length - l.trimStart().length
        expect([0, GUTTER, GUTTER * 2], `${JSON.stringify(l)} 的缩进 ${缩进} 不在档位上`).toContain(缩进)
      }
    }
  })

  it('不给宽度 ⇒ 原样（`/help` 落进消息区那条路：逐条一行，不在这一层分栏）', () => {
    const 原样 = helpLines()
    expect(原样[0]).toBe('命令：')
    expect(原样).toContain('') // 命令段与键位段之间那个空行
    expect(原样.length, '原样是「一条一行」，比任何折过的版本都短').toBeLessThan(helpLines(20).length)
    expect(原样).toEqual(helpLines(1e6)) // 宽到没有任何行会被折 ⇒ 与不带宽度完全一致
  })

  it('内容还是那一份（折行不改字）：命令与键位都在', () => {
    const 文 = helpLines(40).join('\n')
    expect(文).toContain('/help')
    expect(文).toContain('Ctrl+J')
    expect(文).toContain('命令：')
    expect(文).toContain('键位：')
  })
})

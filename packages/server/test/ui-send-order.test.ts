import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * **发送时序：我那条消息必须在"正在生成/思考中"之上**（用户实测两次，2026-09-19）。
 *
 * 用户原话：「问题在下边，思考反而在上面」。成因不是渲染顺序写错，而是**两条来源的插入时机**不同：
 * `send()` 在 POST 之前就 `ensureLiveBubble()` 把运行态插进流里，而**用户自己那条**只在服务端
 * `message/user` 事件回来后才渲染 ⇒ 整个"正在跑"的窗口里看着都是思考在上、问题在下；
 * 回合结束或刷新后按 seq 归位，所以只有正在跑时才看得到（这就是它一直没被发现的原因）。
 *
 * 修法是"乐观节点 + 就地认领"：按下发送先插我这条，真事件到了把它**就地**换成带时间戳/动作行的真节点
 * （不追加到流尾——那会重演同一个倒置）。下面三段各自钉住这条链的一环。
 */

// 页面 JS 是**真资源文件** `ui/page.js`（2026-09-21：先从 `ui.ts` 拆出，再改成真文件）：
// 这里按**源码文本**切片断言，故读那个文件。
const UI = readFileSync(new URL('../src/ui/page.js', import.meta.url), 'utf8')

/** 去注释（注释里提到这些名字不算——这正是假绿的来源）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** `send()` 的函数体（到下一个顶层 `\n  }` 为止）。 */
function sendBody(): string {
  const 起 = UI.indexOf('function send(e) {')
  if (起 < 0) throw new Error('找不到 send()')
  const 止 = UI.indexOf('\n  }\n', 起)
  return stripComments(UI.slice(起, 止))
}

/** `message/user` 那条渲染分支（到下一个 `if (ev.type ===` 为止）。 */
function userBranch(): string {
  const 起 = UI.indexOf("if (ev.type === 'message/user') {")
  if (起 < 0) throw new Error('找不到 message/user 分支')
  const 止 = UI.indexOf("if (ev.type === 'message/assistant')", 起)
  return stripComments(UI.slice(起, 止))
}

/**
 * **纯函数**：这段源码里"插入我那条"是否排在"插入运行态"之前。
 * 抽成函数是为了能喂**故意写反的样本**做阴性对照——不然这条判据只是"源码里恰好有那两行"。
 */
export function 用户条在运行态之前(source: string): boolean {
  const 我这条 = source.indexOf('pendingUser = ')
  const 运行态 = source.indexOf('ensureLiveBubble()')
  return 我这条 >= 0 && 运行态 >= 0 && 我这条 < 运行态
}

describe('发送时序：我那条在"正在生成"之上', () => {
  it('★ `send()` 里**先插我这条**（乐观节点）再 `ensureLiveBubble()`', () => {
    const 体 = sendBody()
    expect(用户条在运行态之前(体), '乐观用户节点必须排在运行态之前').toBe(true)
    // 乐观节点要带内容（空泡等于没插）
    expect(体, '乐观节点带用户原文').toMatch(/乐观[\s\S]{0,200}ububble/)
  })

  it('★ 真事件到了**就地认领**（replaceWith，不是追加）——追加会把倒置重演一遍', () => {
    const 体 = userBranch()
    expect(体, '有认领逻辑').toContain('pendingUser')
    expect(体, '就地替换（顺序不变）').toContain('replaceWith(u)')
    expect(体, '内容一致才认领（trim 后比）').toMatch(/\.trim\(\)/)
    expect(体, '不一致 ⇒ 摘掉乐观节点（它是假的）').toContain('remove()')
  })

  it('★ 发失败/换会话要清掉乐观节点（否则一条**没发出去**的消息留在流里 = 撒谎）', () => {
    const 全 = stripComments(UI)
    // 失败与异常两条路径都要摘
    expect(全, '失败路径摘节点').toMatch(/if \(!res\.ok\)[\s\S]{0,160}pendingUser\.remove\(\)/)
    expect(全, '异常路径摘节点').toMatch(/\.catch\(function \(err\)[\s\S]{0,120}pendingUser\.remove\(\)/)
    expect(全, '换会话复位指针').toMatch(/pendingUser = null; pendingUserText = ''/)
  })

  it('阳性对照：把两行**写反**的样本喂进检测器必须判假（证明这门不是摆设）', () => {
    const 真 = sendBody()
    expect(用户条在运行态之前(真), '真源码：对').toBe(true)
    // 把顺序换过来（模拟"又改回先插运行态"）
    const 反 = 真.replace(/[\s\S]*/, (m) => m) // 先取原体
    const 反样本 = 'ensureLiveBubble()\n...\npendingUser = 乐观\n'
    expect(用户条在运行态之前(反样本), '写反的样本：必须判假').toBe(false)
    // 阴性对照：两行都在、只是换了名字（不该被误判为假）
    expect(用户条在运行态之前('pendingUser = x\nensureLiveBubble()'), '负样本：对').toBe(true)
    void 反
  })
})

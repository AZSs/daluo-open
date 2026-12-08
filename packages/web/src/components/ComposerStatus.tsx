import { Icon } from '../icons.tsx'
import { 时长文案, use运行时钟 } from '../useSilence.ts'

interface ComposerStatusProps {
  /** 服务端口径的「真在跑」（`/running` 的投影，不是本地那次请求的 Promise）。 */
  readonly 在跑: boolean
  /** 哪些变化算「有新输出」压成的键：变化即刷新静默计时（见 `useSilence.ts`）。 */
  readonly 活动键: string
  readonly onStop?: () => void
}

/** 静默多少秒算「看起来死了」：15 秒（帧 09 的判据）。 */
export const 静默阈值 = 15

/**
 * 运行读数的文案（纯函数，判据直接喂它）：`静默` 决定形态，`前 / 数 / 后` 让数字单独加粗。
 *
 * - 正常：`思考中 · 已 18 秒`
 * - 静默：`已 42 秒无新输出（仍在跑，可停止）· 已 1 分 5 秒`
 *
 * 静默时不写「思考中」——十几秒没输出还说自己正在思考，是把用户的等待当成了输出。
 */
export function 运行读数(静默秒: number, 运行秒: number): { readonly 静默: boolean; readonly 前: string; readonly 数: number; readonly 后: string } {
  return 静默秒 >= 静默阈值
    ? { 静默: true, 前: '已 ', 数: 静默秒, 后: ` 秒无新输出（仍在跑，可停止）· 已 ${时长文案(运行秒)}` }
    : { 静默: false, 前: '思考中 · 已 ', 数: 运行秒, 后: ' 秒' }
}

/**
 * **输入卡下方的一行运行读数**（模块 23 帧 09，取代决策 94 的「运行中」灰字）。
 *
 * 帧 09 的三条：
 * ① 跑起来时视觉上必须有「在动」的信号 —— 输入卡顶沿的进度线（`.composer .prog`）负责动，
 *    这一行只给读数与右侧操作提示（Enter 排队 / Shift+Enter 插话）；
 * ② **静默超过 15 秒**换成琥珀色一行并给「停止」按钮 —— 长回合里最糟的体验是「看起来死了」，
 *    如实说清「还在跑、只是没输出」比一个转圈更有用；
 * ③ 计时**只在本组件里走**（`use运行时钟`）：不再让整页每秒重渲染（决策 94 的教训）。
 *
 * 决策 94 修订：那条「只报状态、不报秒数」的结论针对的是**旧的 composer-status**
 * （和流内进度行重复摆同一个秒数）。帧 09 把它换成唯一的一份卡下读数，流内那条仍按原样保留
 * （属于消息历史），两者不同屏重复同一个控件。
 */
export function ComposerStatus({ 在跑, 活动键, onStop }: ComposerStatusProps) {
  const { 静默秒, 运行秒 } = use运行时钟(在跑, 活动键)
  if (!在跑) return null
  const 读数 = 运行读数(静默秒, 运行秒)
  return (
    <div className={读数.静默 ? 'run-line quiet' : 'run-line'} data-dsh-part="run-line">
      {读数.静默 ? <Icon name="clock" className="sm" /> : <span className="spinner" />}
      <span>
        {读数.前}
        <b className="sec">{读数.数}</b>
        {读数.后}
      </span>
      {读数.静默 ? (
        <span className="right">
          <button className="btn" type="button" onClick={() => { onStop?.() }}>停止</button>
        </span>
      ) : (
        <span className="right">
          <span>Enter 排队 · Shift+Enter 插话</span>
        </span>
      )}
    </div>
  )
}

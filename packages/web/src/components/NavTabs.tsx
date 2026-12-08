/**
 * 顶栏导航 tab（模块 23 帧 02 的落地形态；2026-12-08 用户改稿：下划线段签）。
 *
 * 为什么不是分段控件：分段控件表达「同一页里的两种模式」，而「对话 / 轨迹」是**两个页面**——
 * 下划线 tab 是页面级导航的既成语汇（选中项用强调色 + 底部 2px 线），扫一眼就知道自己在哪一页。
 *
 * 为什么抽出来：会话页的 `TopBar` 与轨迹页的 `traj-top` 必须共用同一套，否则两处的
 * 选中态、间距、键盘可达性各写一遍，迟早漂。
 */
export type 导航页 = '对话' | '轨迹'

interface NavTabsProps {
  readonly 当前: 导航页
  /** 「对话」tab 的点击：会话页不需要（它就在对话页），轨迹页传「返回会话」。 */
  readonly on对话?: () => void
  /** 「轨迹」tab：缺省不画（空态页没有会话，也就没有轨迹可看）。 */
  readonly on轨迹?: () => void
}

export function NavTabs({ 当前, on对话, on轨迹 }: NavTabsProps) {
  return (
    <nav className="topbar-tabs" role="tablist" aria-label="页面">
      <button
        type="button"
        role="tab"
        className="nav-tab"
        aria-selected={当前 === '对话'}
        tabIndex={当前 === '对话' ? 0 : -1}
        onClick={() => { on对话?.() }}
      >
        对话
      </button>
      {on轨迹 === undefined && 当前 !== '轨迹' ? null : (
        <button
          type="button"
          role="tab"
          className="nav-tab"
          aria-selected={当前 === '轨迹'}
          tabIndex={当前 === '轨迹' ? 0 : -1}
          onClick={on轨迹}
        >
          轨迹
        </button>
      )}
    </nav>
  )
}

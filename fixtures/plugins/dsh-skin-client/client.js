/**
 * 皮肤中心（示例客户端插件，`spec/plugin-client.md` + `spec/dsh-plugin-adaptation.md`）：
 * - 页面启动时套用转换后的 daluo 主题（L1 token + L2/L3 作用域 + 背景壁纸）；
 * - 在「设置 → 皮肤」分区里展示皮肤卡片：**试穿 / 应用 / 恢复默认**，并带两个滑杆
 *   （面板透明度 = `--dsw-skin-scrim`、壁纸模糊）；
 * - 应用走宿主既有写入口 `POST /plugin-ui`（`dsh-skin:active` 行），试穿只在本页生效不落盘。
 *
 * 仓库不复制皮肤内容：CSS/预览/背景都由宿主从用户已装皮肤转换后经 `plugin-page` 提供。
 */
export default {
  id: 'dsh-skin-loader',
  async apply({ slots, React, logger }) {
    const h = React.createElement
    const { useState, useEffect } = React
    /** 当前套用在页面上的视觉资源（切皮肤/卸载时统一清掉）。 */
    let 视觉 = null
    let 壁纸元素 = null

    function 清空视觉() {
      if (视觉 === null) return
      try {
        视觉.style.remove()
        视觉.observer.disconnect()
        视觉.bg?.remove()
        视觉.scrim?.remove()
      } catch {
        // 清理失败不拖垮页面
      }
      视觉 = null
      壁纸元素 = null
      delete document.documentElement.dataset.dshSkin
      document.body.removeAttribute('data-ds-dark-theme')
      for (const 名 of ['--dsw-skin-scrim', '--dsh-skin-wallpaper-blur']) document.documentElement.style.removeProperty(名)
    }

    /** 套用一份 theme 数据（来自 theme.json 或 trial 端点）。 */
    function 套用(data) {
      清空视觉()
      const 皮肤id = typeof data.active === 'string' ? data.active : ''
      const 同步标记 = () => {
        const 暗 = document.documentElement.dataset.theme === 'dark'
        if (皮肤id !== '' && 皮肤id !== 'off') document.documentElement.dataset.dshSkin = 皮肤id
        document.body.toggleAttribute('data-ds-dark-theme', 暗)
      }
      const style = document.createElement('style')
      style.dataset.daluoSkin = 'dsh-skin'
      // 皮肤 CSS 之后追加一层**组件重置**（同源优先级更高）：皮肤里 L3 的全局
      // `:focus-visible { outline: 2px solid var(--accent) }` 会把大罗输入卡的
      // textarea 也套上蓝色外框（2026-11-20 用户反馈：清缓存后仍在）。输入卡自己的
      // outline 在 daluo 里是刻意置 0 的，这里按组件把那条全局规则收回去。
      style.textContent = `${typeof data.css === 'string' ? data.css : ''}
/* daluo 组件重置层（皮肤之后加载，特异性更高）：输入卡不画焦点外框 */
html[data-dsh-skin] .composer textarea:focus,
html[data-dsh-skin] .composer textarea:focus-visible { outline: none; }
html[data-dsh-skin] .composer input:focus,
html[data-dsh-skin] .composer input:focus-visible { outline: none; }`
      document.head.appendChild(style)

      let bg = null
      let scrim = null
      let 应用背景 = null
      const 背景 = data.backgroundMedia
      if (背景 !== null && typeof 背景 === 'object' && typeof data.assetBase === 'string' && data.assetBase !== '') {
        bg = document.createElement('div')
        bg.dataset.daluoSkinBg = 'dsh-skin'
        bg.setAttribute('aria-hidden', 'true')
        Object.assign(bg.style, { position: 'fixed', inset: '0', zIndex: '-1', backgroundSize: 'cover', backgroundPosition: 'center', pointerEvents: 'none' })
        scrim = document.createElement('div')
        scrim.dataset.daluoSkinScrim = 'dsh-skin'
        scrim.setAttribute('aria-hidden', 'true')
        Object.assign(scrim.style, { position: 'fixed', inset: '0', zIndex: '-1', pointerEvents: 'none' })
        document.body.appendChild(bg)
        document.body.appendChild(scrim)
        应用背景 = () => {
          const 暗 = document.documentElement.dataset.theme === 'dark'
          const 模式 = (暗 ? 背景.dark : 背景.light) ?? (暗 ? 背景.light : 背景.dark)
          if (模式 === null || typeof 模式 !== 'object' || typeof 模式.src !== 'string') return
          bg.style.backgroundImage = `url("${data.assetBase}${模式.src}")`
          scrim.style.background = typeof 模式.scrim === 'string' ? 模式.scrim : ''
        }
        应用背景()
        壁纸元素 = bg
      }
      const 观察 = () => { 同步标记(); if (应用背景 !== null) 应用背景() }
      const observer = new MutationObserver(观察)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      同步标记()
      视觉 = { style, observer, bg, scrim }
    }

    /**
     * 皮肤中心的调节值（localStorage；缺省 = 启用、亮色预览、遮挡 100%、三个模糊 0）。
     * `enabled` 关掉后整层不画（设置了也保留，重新打开即恢复）。
     */
    function 读滑杆() {
      const 缺省 = { enabled: true, preview: 'light', scrim: 100, emptyBlur: 0, contentBlur: 0, composerBlur: 0 }
      try {
        const raw = JSON.parse(localStorage.getItem('daluo.dsh-skin') ?? '{}')
        const 夹 = (值, 最大) => Math.max(0, Math.min(最大, Number(值)))
        return {
          enabled: raw.enabled !== false,
          preview: raw.preview === 'dark' ? 'dark' : 'light',
          scrim: Number.isFinite(Number(raw.scrim)) ? 夹(raw.scrim, 100) : 缺省.scrim,
          emptyBlur: Number.isFinite(Number(raw.emptyBlur)) ? 夹(raw.emptyBlur, 20) : 缺省.emptyBlur,
          // 兼容旧值 `blur`（第一版只有「壁纸模糊」）
          contentBlur: Number.isFinite(Number(raw.contentBlur)) ? 夹(raw.contentBlur, 20) : (Number.isFinite(Number(raw.blur)) ? 夹(raw.blur, 20) : 缺省.contentBlur),
          composerBlur: Number.isFinite(Number(raw.composerBlur)) ? 夹(raw.composerBlur, 20) : 缺省.composerBlur,
        }
      } catch {
        return 缺省
      }
    }
    function 写滑杆(值) {
      try {
        localStorage.setItem('daluo.dsh-skin', JSON.stringify(值))
      } catch {
        // 存不了就只在本页生效
      }
    }
    /** 会话里有没有消息行：`.turn` 至少一条（Thread 的回合行）。 */
    function 有对话内容() {
      return document.querySelector('.turn') !== null
    }
    function 应用滑杆(值) {
      document.documentElement.style.setProperty('--dsw-skin-scrim', String(Math.max(0, Math.min(100, 值.scrim)) / 100))
      if (壁纸元素 !== null) {
        const 模糊 = 有对话内容() ? 值.contentBlur : 值.emptyBlur
        壁纸元素.style.filter = 模糊 > 0 ? `blur(${String(模糊)}px)` : ''
      }
      // 输入卡磨砂：直接给现有 `.composer` 元素挂 backdrop-filter（0 = 清掉）
      for (const el of document.querySelectorAll('.composer')) {
        if (el instanceof HTMLElement) el.style.backdropFilter = 值.composerBlur > 0 ? `blur(${String(值.composerBlur)}px)` : ''
      }
    }
    /** 当前主题（「全部更新」/开关皮肤中心时重新套用；试穿不影响它）。 */
    let 当前主题 = null
    function 重套用() {
      if (当前主题 === null) return
      套用(当前主题)
      应用滑杆(读滑杆())
    }

    /** 启动：拉当前主题并套用。 */
    try {
      const response = await fetch('/plugin-data/dsh-skin/theme.json')
      const data = await response.json()
      当前主题 = data
      const 初始 = 读滑杆()
      if (初始.enabled) {
        套用(data)
        应用滑杆(初始)
      }
    } catch (error) {
      logger.warn(`皮肤加载失败：${error instanceof Error ? error.message : String(error)}`)
    }

    /** 设置分区组件：皮肤卡片 + 滑杆。 */
    function SkinCenter() {
      const [data, setData] = useState(null)
      const [试穿中, set试穿中] = useState(null)
      const [滑杆, set滑杆] = useState(读滑杆)
      const [错误, set错误] = useState(null)
      // 「验证完整性 / 全部更新」的结果条；2026-11-27 修：此前只有 set提示 没有声明，
      // 渲染 `提示 === null` 当场 ReferenceError，整棵 React 树卸载（只剩插件挂在 body 上的壁纸）。
      const [提示, set提示] = useState(null)

      useEffect(() => {
        let 活 = true
        void fetch('/plugin-data/dsh-skin/theme.json')
          .then((response) => response.json())
          .then((next) => { if (活) setData(next) })
          .catch((error) => { if (活) set错误(String(error)) })
        return () => { 活 = false }
      }, [])

      const 改滑杆 = (patch) => {
        const 下一个 = { ...滑杆, ...patch }
        set滑杆(下一个)
        写滑杆(下一个)
        应用滑杆(下一个)
      }
      const 试穿 = async (id) => {
        try {
          set错误(null)
          const response = await fetch(`/plugin-data/dsh-skin/skin-${encodeURIComponent(id)}.json`)
          if (!response.ok) throw new Error(`试穿端点 HTTP ${String(response.status)}`)
          const theme = await response.json()
          套用(theme)
          应用滑杆(滑杆)
          set试穿中(id)
        } catch (error) {
          set错误(error instanceof Error ? error.message : String(error))
        }
      }
      const 写active = async (id) => {
        const response = await fetch('/plugin-ui', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'dsh-skin:active', value: id }),
        })
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${String(response.status)}`)
      }
      const 应用 = async (id) => {
        try {
          set错误(null)
          await 写active(id)
          location.reload()
        } catch (error) {
          set错误(error instanceof Error ? error.message : String(error))
        }
      }
      const 恢复默认 = async () => {
        try {
          set错误(null)
          await 写active('off')
          location.reload()
        } catch (error) {
          set错误(error instanceof Error ? error.message : String(error))
        }
      }

      const 卡 = (item, 是默认) => {
        const 当前 = 是默认 ? (data?.active === 'off' || data?.active === undefined) : data?.active === item.id
        const 预览 = (滑杆.preview === 'dark' ? item?.previewDark : item?.previewLight) ?? item?.previewLight ?? ''
        return h('div', { key: 是默认 ? 'default' : item.id, style: { border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', background: 'var(--panel)', display: 'flex', flexDirection: 'column' } },
          h('div', { style: { height: '120px', background: 预览 === '' ? 'linear-gradient(135deg,#e9edf7,#c9d4ec)' : `center / cover no-repeat url("${预览}")`, position: 'relative' } },
            h('span', { style: { position: 'absolute', top: '8px', right: '8px', padding: '2px 8px', borderRadius: '999px', fontSize: '11px', background: 当前 ? 'var(--green)' : 'var(--panel-2)', color: 当前 ? '#fff' : 'var(--text-3)', border: '1px solid var(--border)' } }, 当前 ? '当前激活' : (试穿中 === item?.id ? '试穿中' : '')),
          ),
          h('div', { style: { padding: '10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
            h('b', null, 是默认 ? '官方默认' : item.name),
            h('span', { style: { color: 'var(--text-3)', fontSize: '12px' } }, 是默认 ? '大罗默认外观（无皮肤）' : (item.id ?? '')),
            h('div', { style: { display: 'flex', gap: '8px', marginTop: '4px' } },
              是默认
                ? h('button', { className: 'btn', onClick: () => { void 恢复默认() } }, '恢复默认')
                : h('button', { className: 'btn', onClick: () => { void 试穿(item.id) } }, '试穿'),
              !是默认 && 当前 ? null : h('button', { className: 'btn', onClick: () => { void (是默认 ? 恢复默认() : 应用(item.id)) } }, 是默认 ? '关闭皮肤' : '应用'),
            ),
          ),
        )
      }

      /** 皮肤中心总开关：关掉 = 整层不画（保留设置，重新打开恢复）。 */
      const 切皮肤中心 = (开) => {
        改滑杆({ enabled: 开 })
        if (开) 重套用()
        else 清空视觉()
      }
      const 验证完整性 = async () => {
        try {
          set错误(null)
          const response = await fetch('/plugin-data/dsh-skin/theme.json')
          const 最新 = await response.json()
          const 皮肤 = 最新.skins ?? []
          set提示(`完整性：${String(皮肤.length)} 套皮肤可读，CSS ${String((最新.css ?? '').length)} 字符${皮肤.length === 0 ? '（目录里没有转换产物）' : ''}`)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }
      const 全部更新 = async () => {
        try {
          set错误(null)
          const response = await fetch('/plugin-data/dsh-skin/theme.json')
          const 最新 = await response.json()
          setData(最新)
          当前主题 = 最新
          重套用()
          set提示('已重新读取皮肤目录并套用当前皮肤')
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }
      const 全部卸载 = async () => {
        try {
          set错误(null)
          await 写active('off')
          location.reload()
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }

      const 滑杆行 = (标签, 说明, 字段, 最大, 后缀) => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between' } }, h('b', null, 标签), h('code', null, `${String(滑杆[字段])}${后缀}`)),
        h('input', { type: 'range', min: 0, max: 最大, value: 滑杆[字段], onChange: (event) => { 改滑杆({ [字段]: Number(event.target.value) }) }, style: { width: '100%' } }),
        h('span', { style: { color: 'var(--text-3)', fontSize: '12px' } }, 说明),
      )

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { className: 'set-title' }, h('h2', null, '皮肤'), h('span', { className: 'muted' }, 'dsh 皮肤资产（L1 token + 背景壁纸 + L2/L3 作用域）· 试穿不落盘')),
        错误 === null ? null : h('div', { className: 'err-bar' }, h('span', { className: 'warn' }, '⚠'), h('span', { className: 'grow' }, 错误)),
        提示 === null ? null : h('div', { className: 'save-bar' }, h('span', null, '✓'), h('span', { className: 'grow' }, 提示), h('button', { className: 'btn', onClick: () => { set提示(null) } }, '知道了')),
        // 控制条：皮肤中心开关 + 主题预览亮暗 + 动作
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px', border: '1px solid var(--border)', borderRadius: '12px', background: 'var(--panel)' } },
          h('b', { style: { fontSize: '13px' } }, '皮肤中心'),
          h('span', { style: { fontSize: '11.5px', color: 'var(--text-3)' } }, '关闭后停用试穿、应用与背景调节（设置保留）'),
          h('span', { style: { flex: 1 } }),
          h('button', {
            className: 滑杆.enabled ? 'plug-switch on' : 'plug-switch',
            role: 'switch',
            'aria-checked': 滑杆.enabled,
            'aria-label': '皮肤中心开关',
            onClick: () => { 切皮肤中心(!滑杆.enabled) },
          }, h('span', { 'aria-hidden': 'true' })),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: '12px', color: 'var(--text-3)' } }, '主题预览：'),
          ...['light', 'dark'].map((模式) => h('button', {
            key: 模式,
            className: 滑杆.preview === 模式 ? 'btn on' : 'btn',
            onClick: () => { 改滑杆({ preview: 模式 }) },
          }, 模式 === 'light' ? '亮色' : '暗色')),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'btn', disabled: !滑杆.enabled, onClick: () => { void 验证完整性() } }, '验证完整性'),
          h('button', { className: 'btn', disabled: !滑杆.enabled, onClick: () => { void 全部更新() } }, '全部更新'),
          h('button', { className: 'btn danger', disabled: !滑杆.enabled, onClick: () => { void 全部卸载() } }, '全部卸载'),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '10px' } },
          h('div', { style: { padding: '10px', border: '1px dashed var(--border)', borderRadius: '12px', background: 'var(--panel-2)' } },
            h('b', null, '皮肤目录'),
            h('div', { style: { color: 'var(--text-3)', fontSize: '12px', marginTop: '4px' } }, '用 convert-dsh-skin.ts 转换后放到 ~/.config/daluo/skins（刷新页面收录）'),
          ),
          ...(data?.skins ?? []).map((item) => 卡(item, false)),
        ),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('button', { className: 'btn', disabled: !滑杆.enabled, onClick: () => { void 恢复默认() } }, '恢复官方默认'),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '10px', border: '1px solid var(--border)', borderRadius: '12px', background: 'var(--panel)', opacity: 滑杆.enabled ? 1 : 0.5 } },
          h('b', null, '皮肤调节'),
          滑杆行('背景遮挡', '对应 --dsw-skin-scrim：0 = 面板不透明，100 = 壁纸完全透出', 'scrim', 100, '%'),
          滑杆行('空对话背景模糊', '只对带背景图的皮肤有效（会话里还没有消息时）', 'emptyBlur', 20, 'px'),
          滑杆行('有对话背景模糊', '有消息行时壁纸的模糊（0 = 关闭）', 'contentBlur', 20, 'px'),
          滑杆行('输入卡模糊', '只模糊输入卡背后的区域', 'composerBlur', 20, 'px'),
        ),
      )
    }

    const 取消注册 = slots.register({ slot: 'settings.section', id: 'skin-center', order: 10, title: '皮肤', forPlugin: 'dsh-skin' }, SkinCenter)
    return () => {
      try {
        取消注册()
      } catch {
        // 已卸载
      }
      清空视觉()
    }
  },
}

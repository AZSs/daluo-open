/**
 * 皮肤加载器（示例客户端插件，`spec/plugin-client.md` + `spec/dsh-plugin-adaptation.md`）：
 * 把转换后的 daluo 主题 CSS 注入页面，并在有背景媒体时铺一层固定壁纸（同源 URL）+ 遮罩。
 *
 * 只有 L1 token 与背景媒体：L2/L3 语义选择器与 hooks 不吸收（dsh DOM 与大罗 DOM 不同）。
 * 主题深浅跟随大罗的 `html[data-theme]`；换肤/换主题后刷新页面即生效。
 */
export default {
  id: 'dsh-skin-loader',
  async apply({ logger }) {
    const response = await fetch('/plugin-data/dsh-skin/theme.json')
    const data = await response.json()
    const 清理 = []
    const 皮肤id = typeof data.active === 'string' ? data.active : ''
    const 同步皮肤标记 = () => {
      const 暗 = document.documentElement.dataset.theme === 'dark'
      // L2/L3 选择器作用域在 html[data-dsh-skin]；body[data-ds-dark-theme] 是 dsh 的暗色标记，镜像过来
      if (皮肤id !== '' && 皮肤id !== 'off') document.documentElement.dataset.dshSkin = 皮肤id
      else delete document.documentElement.dataset.dshSkin
      document.body.toggleAttribute('data-ds-dark-theme', 暗)
    }
    同步皮肤标记()
    const 观察主题 = new MutationObserver(同步皮肤标记)
    观察主题.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    const style = document.createElement('style')
    style.dataset.daluoSkin = 'dsh-skin'
    style.textContent = typeof data.css === 'string' ? data.css : ''
    document.head.appendChild(style)
    清理.push(() => {
      style.remove()
      观察主题.disconnect()
      delete document.documentElement.dataset.dshSkin
      document.body.removeAttribute('data-ds-dark-theme')
    })

    const 背景 = data.backgroundMedia
    if (背景 !== null && typeof 背景 === 'object' && typeof data.assetBase === 'string' && data.assetBase !== '') {
      const 层 = document.createElement('div')
      层.dataset.daluoSkinBg = 'dsh-skin'
      层.setAttribute('aria-hidden', 'true')
      Object.assign(层.style, {
        position: 'fixed', inset: '0', zIndex: '-1',
        backgroundSize: 'cover', backgroundPosition: 'center',
        pointerEvents: 'none',
      })
      const 遮罩 = document.createElement('div')
      遮罩.dataset.daluoSkinScrim = 'dsh-skin'
      遮罩.setAttribute('aria-hidden', 'true')
      Object.assign(遮罩.style, { position: 'fixed', inset: '0', zIndex: '-1', pointerEvents: 'none' })
      document.body.appendChild(层)
      document.body.appendChild(遮罩)
      清理.push(() => { 层.remove(); 遮罩.remove() })

      const 应用 = () => {
        const 暗 = document.documentElement.dataset.theme === 'dark'
        const 模式 = 暗 ? 背景.dark : 背景.light
        const 选中 = (模式 !== null && typeof 模式 === 'object') ? 模式 : (暗 ? 背景.light : 背景.dark)
        if (选中 === null || typeof 选中 !== 'object' || typeof 选中.src !== 'string') return
        层.style.backgroundImage = `url("${data.assetBase}${选中.src}")`
        遮罩.style.background = typeof 选中.scrim === 'string' ? 选中.scrim : ''
      }
      应用()
      const 观察 = new MutationObserver(应用)
      观察.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      清理.push(() => 观察.disconnect())
    } else if (typeof data.css !== 'string' || data.css.trim() === '') {
      logger.warn('没有可用皮肤：检查 skinsDir 下是否有转换产物（<id>.css + <id>.json）', data.skins ?? '')
    }

    return () => {
      for (const 项 of 清理.reverse()) {
        try {
          项()
        } catch {
          // 清理失败不拖垮页面
        }
      }
    }
  },
}

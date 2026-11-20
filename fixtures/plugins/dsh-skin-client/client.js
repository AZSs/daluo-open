/**
 * 皮肤加载器（示例客户端插件）：把转换后的 daluo 主题 CSS 注入页面。
 *
 * 这是 `scripts/convert-dsh-skin.ts` 的**消费端**示例——CSS 由宿主在用户机器上从 dsh 皮肤转换得到
 * （仓库不复制皮肤内容），经 `pluginPage.json` 以文本给出，这里只负责挂一个 `<style>`。
 * 同一信任域：插件本来就能在页面里执行任意代码（`spec/plugin-client.md` 决策 6），不做沙箱。
 */
export default {
  id: 'dsh-skin-loader',
  async apply({ logger }) {
    const response = await fetch('/plugin-data/dsh-skin/theme.json')
    const data = await response.json()
    if (typeof data.css !== 'string' || data.css.trim() === '') {
      logger.warn('没有可用 CSS：检查插件 config.cssFile 指向的转换产物', data.error ?? '')
      return
    }
    const style = document.createElement('style')
    style.dataset.daluoSkin = 'dsh-skin'
    style.textContent = data.css
    document.head.appendChild(style)
    return () => {
      style.remove()
    }
  },
}

/**
 * dsh 皮肤加载器（示例插件，`spec/dsh-plugin-adaptation.md` B 类吸收的第一笔）：
 * 宿主半把**用户机器上转换好的** daluo 主题 CSS 交给页面，客户端半注入 `<style>`。
 *
 * 仓库不复制皮肤内容：`config.cssFile` 指向 `node scripts/convert-dsh-skin.ts <皮肤目录> --out <文件>`
 * 的产物（用户自己跑）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface 页面接缝 {
  assets(entry: { id: string; mount: string; dir: string }): () => void
  clientModule(entry: { id: string; src: string }): () => void
  json(entry: { id: string; name: string; get: () => unknown }): () => void
}

export default {
  name: 'dsh-skin-loader',
  inject: ['pluginPage'],
  apply(ctx: { pluginPage: 页面接缝 }, config?: { cssFile?: unknown }) {
    const cssFile = typeof config?.cssFile === 'string' ? config.cssFile : ''
    ctx.pluginPage.assets({ id: 'dsh-skin', mount: 'plugin', dir: fileURLToPath(new URL('./dsh-skin-client', import.meta.url)) })
    ctx.pluginPage.clientModule({ id: 'dsh-skin', src: '/plugin-assets/dsh-skin/plugin/client.js' })
    ctx.pluginPage.json({
      id: 'dsh-skin',
      name: 'theme.json',
      // 每次 GET 现读：重新转换后刷新页面即可生效（不做 HMR）
      get: () => {
        if (cssFile === '') return { css: '', error: '插件 config.cssFile 未配置' }
        try {
          return { css: readFileSync(cssFile, 'utf8') }
        } catch (error) {
          return { css: '', error: `读不到 CSS（${cssFile}）：${error instanceof Error ? error.message : String(error)}` }
        }
      },
    })
  },
}

/**
 * 示例客户端插件（`spec/plugin-client.md`）：宿主半登记「素材挂载 + 客户端模块」。
 *
 * 浏览器半在 `client-demo-client/client.js`（同源 ESM，由 `pluginPage.assets` 提供）：
 * 它往 `conversation.composer.dock` 槽位注册一个小徽章——用作运行时的人工可见验收夹具。
 */
import { fileURLToPath } from 'node:url'

export default {
  name: 'client-demo',
  inject: ['pluginPage'],
  apply(ctx: { pluginPage: { assets(entry: { id: string; mount: string; dir: string }): () => void; clientModule(entry: { id: string; src: string }): () => void } }) {
    ctx.pluginPage.assets({
      id: 'client-demo',
      mount: 'plugin',
      dir: fileURLToPath(new URL('./client-demo-client', import.meta.url)),
    })
    ctx.pluginPage.clientModule({ id: 'client-demo', src: '/plugin-assets/client-demo/plugin/client.js' })
  },
}

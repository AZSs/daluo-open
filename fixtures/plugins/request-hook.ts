/**
 * 样例插件 1：在请求发出前把模型钉死（`spec/plugin-system.md` User Story 1）。
 *
 * 它住在 `packages/` **之外**——存在的意义就是证明「不改 daluo 源码也能加能力」不是口号：
 * 条目里写一行 `./request-hook.ts`，`daluo chat` 的下一个请求就换了模型。
 * 决策点形状见 `packages/core/src/hooks/decision-points.ts`（waterfall：**改值靠 return**）。
 */
export default {
  name: 'request-hook',
  apply(ctx: any) {
    ctx.on('before/request', (req: any) => ({ ...req, model: 'plugin-pinned-model' }))
  },
}

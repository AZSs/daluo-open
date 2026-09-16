/**
 * 样例插件 2：按 **config** 拒掉某个工具（证明 `entry.config` 真的传得到插件里，
 * 而不是配了没用的装饰）。函数形状的插件签名是 `(ctx, config)`。
 *
 * **不处理的要 `next()`**：cordis 的 waterfall 拿 listener 的**返回值**当链的结果，
 * 返回 `undefined` 会把链停在那里（`packages/cordis/src/events.ts:238-246`）——
 * 所以"放行"必须显式 `next()`，不能靠"什么都不 return"。
 */
export default function toolGuard(ctx: any, config: any) {
  const deny = String(config?.deny ?? '')
  if (deny === '') return
  ctx.on('tools/pre-execute', (exec: any, next: any) => {
    if (exec.toolName === deny) return { kind: 'deny', reason: `plugin 拒了 ${deny}` }
    return next()
  })
}

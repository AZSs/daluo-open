/**
 * 示例客户端插件（`spec/plugin-client.md` 的原生大罗契约）：
 * `export default { id, apply({ slots, React }) }`，`slots.register` 返回 disposer。
 * 宿主不自带双 React——`React` 由运行时给（同一实例）。
 */
export default {
  id: 'client-demo',
  apply({ slots, React }) {
    function DemoBadge() {
      return React.createElement('div', { className: 'plugin-demo-badge' }, '客户端插件已加载：client-demo')
    }
    return slots.register({ slot: 'conversation.composer.dock', id: 'badge', order: 10 }, DemoBadge)
  },
}

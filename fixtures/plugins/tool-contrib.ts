/**
 * 样例插件 4：给 agent **加一个工具**（`spec/plugin-tools.md` 判据 4/5/6 用它）。
 *
 * 三处演示：
 * ① `inject: ['pluginTools']`——注册表缺席时这个插件不装（并被审计报成 pending + 缺哪个服务）；
 * ② `readOnly: false` 是**如实声明**（它回显文本，不由工具本体产生副作用——但声明够了：
 *    policy 只看这个字段，所以这里的选择是「保守地不声明为只读」，让它走保守路径）；
 * ③ `present` 是**纯函数**（契约要求：dispatch 会把它写进 `tool/result.present` 落日志）。
 */
export default {
  name: 'tool-contrib',
  inject: ['pluginTools'],
  apply(ctx: any) {
    ctx.pluginTools.register({
      name: 'plugin_echo',
      description: '把 text 原样回显（插件提供的工具样例，spec/plugin-tools.md）。',
      readOnly: false,
      external: false, // 纯本地回显：**如实声明不出来**（否则它会在低档下被要求确认）
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '要回显的文本' } },
        required: ['text'],
      },
      present: (input: any) => ({ title: '插件回显：' + String(input.text ?? '') }),
      async run(input: any) {
        return { kind: 'success', output: `plugin-echo:${String(input.text ?? '')}` }
      },
    })
  },
}

/**
 * 样例插件 3：一个**连到真行为**的设置开关（`spec/plugin-ui.md` 判据 5 用它）。
 *
 * 页面上的「开 / 关」直接决定 agent 的 bash 会不会被拒——这就是「数据 + 宿主侧行为」的全部含义：
 * 页面只画一行，值是**宿主侧**读的，行为也在宿主侧，插件不往页面送任何代码。
 *
 * 两条这里演示、也判据钉住的写法：
 * ① `inject: ['pluginUi']`——注册表缺席时这个插件**不装**（并会被审计报成 pending + 缺哪个服务）；
 * ② **放行必须 `next()`**——直接 return 会把 waterfall 停在原地，让 policy 收不到这次调用
 *   （`spec/plugin-system.md` 决策 8；真跑翻车过一次）。
 */
export default {
  name: 'bash-guard-switch',
  inject: ['pluginUi'],
  apply(ctx: any) {
    let deny = false
    ctx.on('tools/pre-execute', (exec: any, next: any) => {
      if (deny && exec.toolName === 'bash') return { kind: 'deny', reason: '插件开关：拒绝 bash' }
      return next()
    })
    ctx.pluginUi.register({
      id: 'bash-guard',
      label: '拒绝 bash（插件提供）',
      kind: 'toggle',
      get: () => deny,
      set: (value: boolean) => { deny = value === true },
      note: '这个开关连着决策点：打开后 agent 的 bash 会被这个插件拒绝',
    })
  },
}

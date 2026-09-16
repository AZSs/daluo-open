/**
 * 插件配置样例（判据与真跑都用它）。相对条目名以**本文件所在目录**为基准
 * （`spec/plugin-system.md` 决策 1）——所以这份文件可以放在任何地方，
 * 只要与插件文件的相对位置不变。
 */
export default [
  { id: 'req-hook', name: './request-hook.ts' },
  { id: 'tool-guard', name: './tool-guard.ts', config: { deny: 'bash' } },
]

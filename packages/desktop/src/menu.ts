/**
 * 应用菜单（`spec/web-desktop-shell.md` 决策 10，`D-04`）。
 *
 * **为什么是纯函数**：菜单最容易出的错是「摆了但点不动」（`click` 忘了接）和「默认英文项漏进来」
 * （Electron 不给菜单时 macOS 会挂一份英文默认菜单）。把模板构造做成不依赖 Electron 的纯函数，
 * 判据就能直接遍历结构：每个自定义项必须有 `click`、关键快捷键都在、编辑项走 `role`。
 *
 * **走 `role` 而不是自己实现**：撤销/复制/粘贴这些是 macOS 的编辑行为，自己实现必然做漏
 * （比如中文输入法的候选框、`selectAll` 在 webview 里的语义）。
 */

/** 由壳注入的动作（判据里可换成计数桩）。 */
export interface 菜单动作 {
  关于: () => void
  /** 打开设置面板（web 界面里的设置页）。 */
  设置: () => void
  打开工作目录: () => void
  打开日志目录: () => void
  重新加载: () => void
  开发者工具: () => void
  退出: () => void
  放大: () => void
  缩小: () => void
  实际大小: () => void
  全屏: () => void
}

/**
 * 菜单项的结构类型（**不引 Electron**）：Electron 的 `MenuItemConstructorOptions` 是它的超集，
 * 所以这个数组可以直接喂给 `Menu.buildFromTemplate`。
 */
export interface 菜单项 {
  label?: string
  role?: string
  accelerator?: string
  type?: 'separator' | 'normal'
  click?: () => void
  submenu?: 菜单项[]
}

/** 标一下「这是我们自己的项，必须有 click」—— 判据据此遍历，不靠 label 猜。 */
const 自定 = (label: string, click: () => void, accelerator?: string): 菜单项 =>
  ({ label, click, ...(accelerator !== undefined ? { accelerator } : {}) })

export function 构造菜单(动作: 菜单动作): 菜单项[] {
  return [
    {
      label: '大罗',
      submenu: [
        自定('关于大罗', 动作.关于),
        自定('设置…', 动作.设置, 'Cmd+,'),
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { role: 'quit' },
      ],
    },
    {
      label: '文件',
      submenu: [
        自定('打开工作目录…', 动作.打开工作目录, 'Cmd+O'),
        自定('打开日志目录', 动作.打开日志目录),
        { type: 'separator' },
        { role: 'close' },
        自定('退出', 动作.退出, 'Cmd+Q'),
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        自定('重新加载', 动作.重新加载, 'Cmd+R'),
        自定('开发者工具', 动作.开发者工具, 'Alt+Cmd+I'),
        { type: 'separator' },
        自定('放大', 动作.放大, 'Cmd+Plus'),
        自定('缩小', 动作.缩小, 'Cmd+-'),
        自定('实际大小', 动作.实际大小, 'Cmd+0'),
        { type: 'separator' },
        自定('切换全屏', 动作.全屏, 'Ctrl+Cmd+F'),
      ],
    },
  ]
}

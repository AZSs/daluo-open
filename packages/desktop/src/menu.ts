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
  /** 检查 GitHub Releases 上是否有更新的桌面版（只提示 + 打开下载页，不自动更新）。 */
  检查更新: () => void
  /** 打开设置面板（web 界面里的设置页）。 */
  设置: () => void
  打开工作目录: () => void
  /** 新窗口（`D-18` 多窗口）：每窗口一份 host，所以能各开一个项目。 */
  新窗口: () => void
  /** 连一台远端（`D-19`）：在**新窗口**里连它（本地只是客户端）。 */
  连远程: (条: { 名称: string; 目标: string; 端口: number; 令牌: string }) => void
  /** 打开一个「最近项目」（`D-09`）：在**新窗口**里打开该根。 */
  打开最近: (根: string) => void
  打开日志目录: () => void
  /** 在 Finder 中显示当前项目（`D-10`）。 */
  在Finder中显示: () => void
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
  /** 灰项（占位/信息项）。 */
  enabled?: boolean
  click?: () => void
  submenu?: 菜单项[]
}

/** 壳跑在哪个平台（判据要能喂两种输入，所以是参数不是 `process.platform`）。 */
export type 桌面平台 = 'darwin' | 'win32' | 'linux'

/**
 * **加速键**（`D-21` 平台化）：macOS 用 `Cmd`，其它平台必须是 `Ctrl`。
 *
 * 为什么不能一律写 `Cmd+`：Electron 里 `Cmd` 在 Windows/Linux 上映射的是 **Super（Windows 键）**，
 * 不是 Ctrl —— 于是「Ctrl+N 开新窗口」在 Windows 上**根本按不出来**，而且不会报错。
 * 这是纯函数判据能直接钉住的一类错（喂 `'win32'` 进去看前缀）。
 */
function 加速键(基础: string, 平台: 桌面平台): string {
  return 平台 === 'darwin' ? `Cmd+${基础}` : `Ctrl+${基础}`
}

/** 标一下「这是我们自己的项，必须有 click」—— 判据据此遍历，不靠 label 猜。 */
const 自定 = (label: string, click: () => void, accelerator?: string): 菜单项 =>
  ({ label, click, ...(accelerator !== undefined ? { accelerator } : {}) })

/**
 * `最近项目` 为 `D-09` 加的入口列表（最多 10 条，由调用方裁剪）。空数组时菜单项显示为「（还没有）」——
 * **留一个不可点的占位而不是整块消失**：菜单结构突然变化比一条灰项更让人迷惑。
 */
export function 构造菜单(
  动作: 菜单动作,
  最近项目: readonly string[] = [],
  /** 远程清单（`D-19`）：空时给一条不可点的占位，别整块消失。 */
  远程们: readonly { 名称: string }[] = [],
  /** 平台（`D-21`）：决定加速键前缀与「Finder / 资源管理器」这类文案。 */
  平台: 桌面平台 = 'darwin',
): 菜单项[] {
  const 是mac = 平台 === 'darwin'
  return [
    {
      label: '大罗',
      submenu: [
        自定('关于大罗', 动作.关于),
        自定('检查更新…', 动作.检查更新),
        自定('设置…', 动作.设置, 加速键(',', 平台)),
        /**
         * **macOS 专属的三个角色**：`hide` / `hideOthers` / `unhide` 在 Windows 上没有对应动作
         * （Windows 没有"隐藏应用"这个概念）。照旧塞进去在 Windows 上会出现**点了没反应**的菜单项。
         */
        ...(是mac
          ? [{ role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }] as 菜单项[]
          : []),
        { role: 'quit' },
      ],
    },
    {
      label: '文件',
      submenu: [
        自定('新窗口', 动作.新窗口, 加速键('N', 平台)),
        自定('打开工作目录…', 动作.打开工作目录, 加速键('O', 平台)),
        {
          label: '最近项目',
          submenu: 最近项目.length === 0
            ? [{ label: '（还没有）', enabled: false } as 菜单项]
            : 最近项目.map((根) => ({
              label: 根,
              click: () => { 动作.打开最近(根) },
            })),
        },
        自定('打开日志目录', 动作.打开日志目录),
        {
          label: '远程',
          submenu: 远程们.length === 0
            ? [{ label: '（在 remotes.json 里加一台）', enabled: false } as 菜单项]
            : 远程们.map((条) => ({ label: 条.名称, click: () => { 动作.连远程(条 as never) } })),
        },
        // 文案也平台化：Windows 没有 Finder（照抄会让人去找一个不存在的程序）
        自定(是mac ? '在 Finder 中显示项目' : '在资源管理器中显示项目', 动作.在Finder中显示, 是mac ? 'Alt+Cmd+R' : 'Ctrl+Alt+R'),
        { type: 'separator' },
        { role: 'close' },
        自定('退出', 动作.退出, 加速键('Q', 平台)),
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
        自定('重新加载', 动作.重新加载, 加速键('R', 平台)),
        自定('开发者工具', 动作.开发者工具, 是mac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I'),
        { type: 'separator' },
        自定('放大', 动作.放大, 加速键('Plus', 平台)),
        自定('缩小', 动作.缩小, 加速键('-', 平台)),
        自定('实际大小', 动作.实际大小, 加速键('0', 平台)),
        { type: 'separator' },
        自定('切换全屏', 动作.全屏, 是mac ? 'Ctrl+Cmd+F' : 'F11'),
      ],
    },
  ]
}

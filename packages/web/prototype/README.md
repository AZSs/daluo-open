# Web 原型（视觉契约）

这里放**大罗自己的**页面原型（单文件 HTML，无依赖，浏览器直接打开）。实现按模块推进：
**一个模块落地前，先在这里定稿该模块的原型**；实现必须与原型一致（样式基准 `packages/web/src/styles/app.css` 逐字取自 `index.html` 的 `<style>` 块）。

| 文件 | 内容 | 状态 |
|---|---|---|
| `index.html` | 模块 1：应用外壳（三栏）+ 会话页 + 新建会话页（空态，`?view=empty`）；暗色 `?theme=dark` | 已落地 React（`packages/web/src`） |
| `module2-composer.html` | 模块 2：输入卡（composer）状态画廊 —— 默认 / 多行+附件 / `@` 引用 / `/` 指令 / 发送中（停止+排队）/ 审批条 | 已落地 React（`Composer.tsx` + `ApprovalBar.tsx`） |
| `module3-sidebar.html` | 模块 3：侧栏状态 —— 默认 / 搜索 / 搜索空结果 / 行操作菜单 / 重命名 / 删除确认（`?only=N` 逐卡看） | 已落地 React（`Sidebar.tsx` + `api.ts`，接真 `/sessions` 端点） |
| `module4-dock.html` | 模块 4：右栏 dock 状态 —— 文件 / 文件筛选 / 终端 / 改动+diff / 收起 rail / 空改动（`?only=N` 逐卡看） | 已落地 React（`Dock.tsx` + `term.ts`，接 `/files` `/git` `/terminal*` 端点） |
| `module5-events.html` | 模块 5：会话事件流状态 —— 载入 / 历史分页 / 工具流式 / 断线重连 / 后台任务 / 读取失败（`?only=N` 逐卡看） | 已落地 React（`Thread.tsx` + `useThread.ts`，接 `/thread` + `/events`） |
| `module6-approval.html` | 模块 6：审批与提问 —— 写文件审批 / 危险命令 / 单选提问 / 多选提问 / 多条待应答 / 过期失效（`?only=N` 逐卡看） | 已落地 React（`AskCards.tsx`，接 `buildThread` 的 `asks` + `/answer`） |
| `module10-dock.html` | 模块 10：右栏 dock 深化 —— 文件树 + 代码预览（行号/着色/面包屑/操作）/ Markdown 预览 + 磁盘变更条 / 改动列表 + 真实 diff / 多终端 tab（状态/清屏/历史）/ 收起 rail + 拖拽调宽；数据取自真 `/files`、`/file`、`/git`、`/git/diff` 与真 PTY（`?only=N` 逐卡看） | 已落地 React（P0+P1，commit `50b33343`：`Dock.tsx` + `components/dock/*`） |
| `module10-p2.html` | 模块 10 P2：浮动面板（tab 浮出为独立窗口，可拖动/缩放/固定/关闭）+ 多分栏（树 190 / 预览 / 终端三栏，分隔条可拖、布局记忆）+ 终端上下分屏（两个独立 PTY）+ 文档预览边界（PDF 走浏览器原生查看器；Office 不内嵌 → 系统应用打开 / Finder 显示 / 复制路径）；数据沿用模块 10 真抓（`?only=N` 逐卡看） | 已落地 React（P2，commit `67ed5737` + 调整：浮层 620×468 / 固定到右栏 / 三栏·双栏·单栏分段与自动降级 / 树宽可拖；PDF 用 `<iframe>` 而非 `<embed>`——只放宽 `frame-src 'self'` 一条 CSP，见 `spec/web-files.md` 决策 8） |
| `module9-trajectory.html` | 模块 9：轨迹页（**定稿版**，10 帧）—— 账本（轮 → 请求 → 格）+ 导轨四态（序 / 时长 / 时间 / 实际）+ 检查器六 tab（概述 / 参数 / 结果 / 计时 / 用量 / 原始 JSON）+ 搜索（整会话，命中窗口外旧轮）× 折叠 + 状态四联（空轨迹 / 无匹配 / 载入失败 / 运行中）+ 入口 × 启动前（`preamble` 单列一节）；数据逐字取自真 `/trajectory?session=s-1793689243823.jsonl`（13 轮 90 步 353 格，窗口 = 后 8 轮）与 `/page` 回查的工具入参/结果，样式逐字取自 `app.css`（`?only=N` 逐卡看、`?theme=dark` 暗色） | **已定稿**（2026-11-04 用户四答：①入口只顶栏 `▤`+`⌘T` ②检查器右侧固定栏 ③搜索整会话 ④`preamble` 单列「启动前」；实现 `TrajectoryPage.tsx`，见 `spec/web-ui.md` 模块 9） |
| `module7-settings.html` | 模块 7：设置 —— 外观 / 模型与提供方 / 权限档 / 上下文与压缩 / 未保存保存条 / 保存失败（`?only=N` 逐卡看） | 已落地 React（`SettingsPage.tsx`，接 `/provider` 多套 CRUD + `/settings` + `/models` + `/session-profile`；上下文与压缩一节省略，见 spec） |
| `module12-file-changes.html` | 模块 12：回合文件改动卡（Codex 式）——折叠「已编辑 N 个文件 +X −Y」/ 展开逐文件增删 / 点「撤销」二次确认（回到回合前快照）/ 已撤销态 / 边界（无快照·被拒写入·非 git）；真数据：会话 `s-1793689243823` 最后回合（3 文件 +116 −4，另有 3 个写入被拒）+ 大回合折叠取自会话 `s-1792399693122` 真 7 文件回合（+136 −18）（`?only=N` 逐卡看） | **已落地**（用户定稿四答：「按服务端算，只允许最后一轮，放回合末尾，默认展开」；实现见 `spec/web-turn-changes.md`、`spec/web-ui.md` 模块 12） |
| `module13-team-tasks.html` | 模块 13：智能体团队 + 后台任务（**已落地**）——顶栏读数（团队按钮 + `N 个子智能体` / `N 个后台任务运行中` 两个 chip，0 个不占位）/ 团队浮层（成员 9：kind + 职责 + 派生状态 + 未读；Lead 合成卡；共享任务 20：筛选 + 任务卡 + 展开 + 写作用域重叠告警 + **认领**（唯一写操作，CAS））/ 子智能体浮层（label + 状态 + 时长 + 输出尾 + 停止）/ 后台任务浮层（命令 + 已运行 + 停止；已结束 + 查看 + 清空）/ 空态三连说「为什么空 + 怎么才会有」/ 暗色同套 token（`?only=N` 逐帧看） | 已落地（用户四答定稿「只读，可以加认领，其他的都同意」：① 只读 + 认领 ② 子智能体标题用 `label`（回退 `agentId`）+ `startedAt` 显示时长 ③「清空」也清 registry 里已结束的任务（新端点）④ Lead 卡前端合成。实现 `packages/web/src/components/TaskPanels.tsx` + `packages/server/src/team-panel.ts`） |
| `module11-plugins.html` | 模块 11：插件管理（**已落地**）—— 设置左导航「插件」整页：内置插件画成卡片网格（标题/职责/slug/分类·状态角标，开关锁死「内置插件不允许停止」）/ 用户插件可启停（立即生效 = 写 `plugins.disabled` + 弃旧装配 ⇒ 下一条消息重新装配，不重启 serve）/ 详情展开（来源、装配顺序、贡献面、装载日志原文、页面插件入口）/ 失败与空态（loader 原话照抄；没配 vs 被筛掉分开说）；4 帧定稿版（`?only=N` 逐帧看） | 已落地（用户定稿「整页，但需要有类似的内置插件，立即生效，内置插件不允许停止」；实现 `packages/web/src/components/PluginSettings.tsx` + `packages/server/src/plugin-management.ts`） |

| `module14-session-admin.html` | 模块 14：会话管理 + 侧栏深化 —— 行菜单收敛（重命名 / 置顶 / 复制链接 ｜ 标签… / 归档 ｜ 删除）/ 标签行内胶囊 + 编辑弹层 / 已归档折叠区（取消归档）/ 归档二次确认（中性·可恢复）/ **消息级分叉**（hover 浮现：用户气泡上方「从这句分叉」+ 助手动作行末尾「从这条回答分叉」，锚点 = 消息 seq）/ 分叉完成（切到新会话 + 「已分叉」弹窗：原话 + 轮次 / seq / 时间 / 源会话）/ 分叉失败（真 400 原话挂在消息下）/ 暗色；数据取自真 serve（`/tmp/m14-demo`，9 份真实会话拷贝）跑真 `rename / archive / labels / fork` 后抓的 `/sessions` + `/thread` + `/sessions/anchors`（255 锚点）快照，样式逐字取自 `app.css`（`?only=N` 逐帧看、`?theme=dark` 暗色） | **已落地**（2026-11-05；用户定稿：分叉做到消息上、导出不做、归档与标签按原型、完成后切新会话 + 弹窗；按钮位置采纳「两边 hover 浮现」+ 两种前缀语义。实现与 spec 同 commit，见 `spec/web-ui.md` 模块 14） |

| `module15-mentions-queue.html` | 模块 15：输入区补全（**已落地**）—— `@` 引用真候选（`GET /refs?query=`：空查询先目录、20 条/50k 截断如实报 / 输入过滤真排名 / 空候选与错误照写）/ 引用芯片（目录尾斜杠、超长省略、可移除）/ 发送时引用写回正文（`@path` 留在 `message/user`，用户气泡等宽高亮）/ 输入队列卡片（头部「N 条排队消息」+ 折叠、行 = 编号 + 内容 + 编辑·删除·↑、行内编辑、底部 `⌘/Ctrl+Enter 插话发送全部排队消息`、`steering` 项标「插话」）/ 展开 / 折叠与空态 / 边界（空候选 + `remove` 未知 id 真 400）/ 暗色；数据取自真 serve 抓的 `/refs` 五组候选 + 真 `POST /queue` 两条（queued + steering），样式逐字取自 `app.css`（`?only=N` 逐帧看、`?theme=dark` 暗色） | **已落地**（2026-11-05；用户回图定队列样式「队列做成这样就行了」；实现 `Composer.tsx` + `QueueDock.tsx` + `composerMentions.ts` + `ConversationView.tsx`，见 `spec/web-ui.md` 模块 15） |

约定：字形沿用 TUI（`❯ ● ✻ ◌ ✓ ◆`，来源 `packages/cli/src/tui/layout.ts` 的 `GLYPH`）；目录/分支在输入卡下方的环境条；
尺寸口径：侧栏 272 / 中列内容 812 / 右栏 320；输入卡圆角 24、发送键 32；亮暗两档一致。

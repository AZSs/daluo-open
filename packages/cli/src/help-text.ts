/**
 * **用法文本**（`daluo --help` / 用法错误时打印的那段）。
 *
 * 为什么单独成文件（2026-11-26）：判据要钉「`daluo web` 是主名、`daluo serve` 是旧名」，
 * 而 `run.ts` 顶层就是 `main()`（**import 即执行 CLI**）——测试导入它等于跑一遍 CLI：
 * 在 vitest worker 里那会变成「副作用 + 慢 + 可能撞 `process.exit`」（第一轮审查 P0 指出）。
 * 抽成纯字符串函数后，判据零副作用。
 */
export function 用法(): string {
  return (
    '用法: daluo <命令>\n' +
    '      daluo                       进 TUI（交互式；等价于 `daluo tui`）\n' +
    '      daluo run "<prompt>" [--resume <会话文件>] [--stream] [--plan|--no-plan] [--persona <人格文件>] [--agent <档名>]\n' +
    '                                 [--no-auto-recall]  本次不注入项目记忆（正文块与索引块一起关；也可 DALUO_AUTO_RECALL=0）\n' +
    '                                 [--debug]  把模型 / token / 缓存断裂等诊断逐行写 stderr（缺省关）\n' +
    '                                 [--output-format text|json|stream-json]  stdout 编码（缺省 text）\n' +
    '                                 --workflow <流程名>  直跑一条**已注册**的项目级流程（.daluo/workflows.jsonl；\n' +
    '                                                 不经过模型、不接收 prompt；与 prompt 互斥）\n' +
    '                                 --plan: 只要计划（只读探索→提交计划即收尾，不改码）\n' +
    '                                 --no-plan: 本次不自动进计划模式（缺省 auto：改动型+大工作区才进）\n' +
    '      daluo chat [--resume <会话文件>] [--no-stream] [--debug] [--persona <人格文件>] [--agent <档名>]\n' +
    '      daluo tui ["<prompt>"] [--fullscreen] [--agent <档名>]\n' +
    '                                 --fullscreen: 全屏（alt screen，自管滚动 / Ctrl+F 屏内搜索 / 拖选）；\n' +
    '                                 缺省为内联模式（普通屏，历史进终端 scrollback，内容自上而下）\n' +
    '      daluo ls [--archived]        列历史会话（--archived 连归档的一起列）\n' +
    '      daluo usage [<会话文件>]      会话 token 用量（缺省列当前目录全部会话）\n' +
    '      daluo log [<会话文件>] [--lines <N>|--export|--repairs]   会话日志尾部检视 / 原样导出字节 / 修复账（无需凭证）\n      daluo doctor                 环境健康检查 + 日志落点（只读、无参数；无需凭证）\n' +
    '      daluo ports [--json|--set-baseline]   本机监听端口 + 哪些属于本工作区（只读；无需凭证）\n' +
    '      daluo tools [--json]         工具目录（真实装配面导出；只读；无需凭证）\n' +
    '      daluo session <rename|fork|summarize|revert|import|archive|unarchive>  会话生命周期（无需凭证）\n' +
    '      daluo rewind [ls|to <hash>]                     文件快照列表 / 回退（无需凭证）\n' +
    '      daluo worktree [ls|create|reset|remove <name>]  并行隔离的工作树（无需凭证；建在 .daluo/worktrees/）\n' +
    '      daluo gc [--apply]                              回收 .daluo/ 里的派生物（**缺省只看不动**）\n' +
    '      daluo workspace <add|ls|rename|move|remove>   工作区注册表（无需凭证）\n' +
    '      daluo queue <add|ls|rm|steer>                 输入队列（无需凭证）\n' +
    '      daluo mcp [--all-tools]     作为 MCP server 暴露工具面（stdio；缺省只读收窄）\n' +
    '      daluo acp                   作为 ACP agent 给编辑器用（JSON-RPC over stdio；spec/acp.md）\n' +
    '      daluo web [port]            起本机 HTTP 服务（网页界面；只绑 loopback，启动行给链接；旧名 `serve`）\n' +
    '      daluo auth [ls|grant|revoke|clear] [--global|--project <路径>|--env <名字>]   授权总览与逐项撤销（S-01；无需凭证）\n' +
    '      daluo memory [ls|revoke|grant] [--global|--project <路径>]   记忆授权（`daluo auth` 的兼容入口；无需凭证）\n' +
    '      daluo memory maintain [--apply] [--global|--project <路径>]  记忆维护：合并 + 留存 GC（缺省只看不动）\n' +
    '      daluo persona [list|install <文件|URL>|update <id>|remove <id>|use <id>|clear|show <id>] 人格预设管理（无需凭证）\n' +
    '      daluo config                配置 LLM 凭证（写入用户级配置）\n' +
    '      daluo --version             打印版本号（--version / -V；无需凭证）\n' +
    '\n选项: --trust                    信任当前目录（跳过确认，CI 用） ' +
    '\n      --resolve-unknown          确认「上一回合结果未知」的调用可以继续（P0-2；缺省拒绝推进） ' +
    '\n      --permission-mode <档>     default（按 env）| acceptEdits（工作区写自动）| bypassPermissions（不问、硬墙仍在）' +
    '\n                                 | plan（无条件先规划、交完继续实现）| dontAsk（**权限确认**不弹、直接拒；CI 配 DALUO_PROFILE=read-only） ' +
    '\n      --fullscreen               TUI 走全屏（alt screen）；缺省内联：普通屏、历史进终端 scrollback、内容自上而下 ' +
    '\n环境: DALUO_PROFILE=read-only|workspace|danger-full   权限档（缺省 danger-full） ' +
    '\n      DALUO_DANGER=1             危险模式：不挂 Guardian 审查 + 权限档固定 danger-full ' +
    '\n                                 （policy 硬墙与工具校验仍在；开启时启动行会明说）'
  )}

/**
 * 「SDK 在 CLI 主流程结束后还有异步日志」的替身（GitHub #134 复审）。
 * beforeExit 在事件循环排空时触发，**晚于 tools --json 写完文档**、早于进程退出。
 * 若 JSON 写完后就把 stdout 隔离卸掉，这两行会污染 stdout。
 */
process.on('beforeExit', () => {
  console.log('[daluo-late-vendor] asynchronously logged after JSON')
  process.stdout.write(JSON.stringify({ lateVendor: true }) + '\n')
  setTimeout(() => {
    process.stderr.write('[late-async] beforeExit 后异步日志\n')
  }, 10)
})

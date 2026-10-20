const mod = await import('@trycua/cua-driver')
console.log('exports:', Object.keys(mod))
const drv = await mod.CuaDriver.create()
const json = await drv.listToolsJson()
const dir = JSON.parse(json)
const names = dir.tools.map(t=>t.name)
console.log('COUNT', names.length)
console.log(names.join(','))
for (const n of ['click','hover','get_window_state','drag','scroll','get_state','list_windows']) {
  const t = dir.tools.find(x=>x.name===n)
  if (!t) { console.log(`## ${n}: ABSENT`); continue }
  console.log(`## ${n}:`, JSON.stringify(t.inputSchema))
}
await drv.close?.()

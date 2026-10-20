import { createComputerUseAssembly, CUA_GET_APP } from '../packages/core/src/computer-use/cua-driver.ts'
const baseEnv = { DALUO_COMPUTER_USE: 'cua-driver' }
const a1 = await createComputerUseAssembly({ env: baseEnv })
const get1 = a1!.tools.find((t) => t.name === CUA_GET_APP)!
const click1 = a1!.tools.find((t) => t.name.endsWith('__click'))!
console.log('default-empty get_app(Code):', (await get1.run({ selector: 'Code' })).kind)
console.log('default-empty click(pid 1360):', JSON.stringify(await click1.run({ pid: 1360, x: 1, y: 1 })))
console.log('default-empty click(no pid):', JSON.stringify(await click1.run({ x: 1, y: 1 })))
await a1!.close()

const a2 = await createComputerUseAssembly({ env: { ...baseEnv, DALUO_COMPUTER_USE_ALLOWED_APPS: 'com.microsoft.VSCode' } })
const get2 = a2!.tools.find((t) => t.name === CUA_GET_APP)!
console.log('bundleid-allow get_app(bundle):', (await get2.run({ selector: 'com.microsoft.VSCode' })) )
await a2!.close()

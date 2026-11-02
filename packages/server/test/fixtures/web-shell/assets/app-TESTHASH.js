// 服务端判据用的最小 Vite 产物占位：形状与真产物一致（module 入口 + 内容哈希文件名），
// 内容不重要——壳子判据只关心「`/` 发的是产物外壳，不再是旧单文件页」。
globalThis.__DALUO_TEST_SHELL__ = true

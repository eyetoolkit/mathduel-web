/**
 * Node ESM 解析钩子：把无扩展名的相对导入补成 .ts
 * 为什么需要：numeriduel 的引擎里存在 `import ... from '../sudoku/engine'`（Vite 能解析，Node 不能）。
 * 测试用 --experimental-strip-types 直接跑 .ts 源码时，靠这个钩子把相对路径补全。
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[cm]?[jt]s$/.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    throw err;
  }
}

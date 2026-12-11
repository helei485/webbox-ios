/**
 * 让 TS 能 import 工程根目录 assets/webbox.js 导出的 shim 源码字符串。
 * 该 .js 文件是双模式模块：被 require 时导出 SHIM_SOURCE 字符串。
 */
declare module '../../assets/webbox.js' {
  const shimSource: string;
  export default shimSource;
}

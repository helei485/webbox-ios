/**
 * WebBox iOS 壳 · 动态配置
 *
 * app.json 负责全部静态配置；本文件只做一件事：把站点密钥（wbk key）
 * 以 extra.wbkKey 的形式注入 App，且保证密钥永远不进仓库。
 *
 * 密钥供给优先级（只取其一）：
 *   1. 环境变量 WBK_KEY —— EAS Build 上用 EAS Secret 注入（见 README §密钥供给）
 *   2. 工程根目录的 wbk.key 文件 —— 本地开发用，已 gitignore，文件内容为密钥原文
 *   3. 都没有 → 空串；App 启动时会显示“未配置站点密钥”的原生提示页，
 *      而不是静默白屏或死循环刷门禁页。
 *
 * 换密钥 = 换 EAS Secret（或换 wbk.key 文件）后重新构建，不改任何代码。
 */
const fs = require('fs');
const path = require('path');

function readWbkKey() {
  if (process.env.WBK_KEY && process.env.WBK_KEY.trim()) {
    return process.env.WBK_KEY.trim();
  }
  try {
    const keyFile = path.join(__dirname, 'wbk.key');
    if (fs.existsSync(keyFile)) {
      const key = fs.readFileSync(keyFile, 'utf8').trim();
      if (key) return key;
    }
  } catch {
    // 读不到就当没有密钥处理，由 App 启动时的缺密钥提示页兜底。
  }
  if (!process.env.CI) {
    console.warn(
      '[webbox] WBK_KEY 未配置：既无环境变量 WBK_KEY，也无 wbk.key 文件。' +
        '本次构建的 App 启动时会提示缺密钥，无法自动进站。',
    );
  }
  return '';
}

module.exports = ({ config }) => ({
  ...config,
  extra: {
    ...(config.extra ?? {}),
    wbkKey: readWbkKey(),
    // 构建时版本号（签名改写不了 JS 包里的值）：供 currentVersion()/device()
    // 在原生 CFBundleVersion 被签名环节改写时回落使用。见 CHANGES-1.1.2.md。
    // 2026-12-11 实测：用户手机上 nativeBuildVersion 返回 "1.1.0"
    // （版本号串），而不是 build 号 "2"，导致每次启动都误提示更新。
    buildNumber:
      typeof config.ios?.buildNumber === 'string'
        ? config.ios.buildNumber
        : '',
    version: typeof config.version === 'string' ? config.version : '',
  },
});

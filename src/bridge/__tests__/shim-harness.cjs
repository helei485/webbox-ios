/* WebBox iOS 壳 · 桥 shim node harness（B lane）
 *
 * 测 assets/webbox.js（不依赖真机 / Expo 运行时）：
 *   node src/bridge/__tests__/shim-harness.cjs
 *
 * 用 vm 跑 shim 源码，mock window.ReactNativeWebView.postMessage，
 * 再用 window.WebBox.__resolve / __reject 模拟原生回填。
 * 断言覆盖：caps 下发与持久化、faceAuth 参数校验、pickImage/ocr 的
 * 成功与取消路径、onForeground 订阅/退订、未知方法 unknown-api、
 * storage 两种写法、超时、重复安装守卫，以及 shim 与
 * src/bridge/index.ts 的 WEBBOX_CAPS 同步。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../..');
const shimSource = require(path.join(ROOT, 'assets', 'webbox.js'));

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(name);
    console.error('FAIL: ' + name);
  }
}

function eq(name, actual, expected) {
  check(
    name + '（实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）',
    JSON.stringify(actual) === JSON.stringify(expected),
  );
}

async function rejectsWithCode(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e && e.code ? e.code : 'no-code:' + String((e && e.message) || e);
  }
}

function makeContext(sharedStore) {
  const posted = [];
  const winListeners = {};
  const lsStore = sharedStore || {};
  const localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
    setItem: (k, v) => {
      lsStore[k] = String(v);
    },
    removeItem: (k) => {
      delete lsStore[k];
    },
    clear: () => {
      for (const k of Object.keys(lsStore)) delete lsStore[k];
    },
  };
  const window = {
    scrollY: 0,
    localStorage,
    ReactNativeWebView: {
      postMessage: (s) => {
        posted.push(JSON.parse(s));
      },
    },
    addEventListener: (type, cb) => {
      (winListeners[type] = winListeners[type] || []).push(cb);
    },
    removeEventListener: (type, cb) => {
      const a = winListeners[type];
      if (a) {
        const i = a.indexOf(cb);
        if (i >= 0) a.splice(i, 1);
      }
    },
    dispatchEvent: (ev) => {
      const a = winListeners[ev.type] || [];
      a.slice().forEach((cb) => cb(ev));
      return true;
    },
  };
  window.window = window;
  const document = {
    title: 'WebBox',
    body: { innerText: 'hello' },
    documentElement: { scrollTop: 0 },
    readyState: 'complete',
    addEventListener: () => {},
  };
  function Event(type) {
    this.type = type;
  }
  const ctx = vm.createContext({
    window,
    document,
    Event,
    console,
    setTimeout,
    clearTimeout,
    Date,
    JSON,
    Promise,
    Error,
  });
  return { ctx, window, document, posted, winListeners, lsStore };
}

function apiCalls(posted) {
  return posted.filter((m) => m.type === 'webbox:api');
}

function lastApiCall(posted) {
  const calls = apiCalls(posted);
  return calls[calls.length - 1] || null;
}

function parseCapsList(source, pattern) {
  const m = source.match(pattern);
  if (!m) return null;
  const names = [];
  const re = /'([^']+)'/g;
  let hit;
  while ((hit = re.exec(m[1])) !== null) names.push(hit[1]);
  return names;
}

/**
 * 从 TS 源码里抽取一个纯函数（签名单行、函数体只用纯 JS 语法），
 * 去掉类型注解后返回可在 node vm 里执行的 JS 函数源码。
 * 约定：被抽函数体内不得出现花括号字符串字面量。
 */
function extractPureFunction(src, name) {
  const marker = 'export function ' + name;
  const start = src.indexOf(marker);
  if (start === -1) return null;
  const brace = src.indexOf('{', start);
  if (brace === -1) return null;
  let depth = 0;
  let i = brace;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) return null;
  return 'function ' + name + '(a, b) ' + src.slice(brace, i + 1);
}

async function main() {
  // 0. shim 与 index.ts 的 caps 同步（两处必须一致，否则站点判断会漂移）
  const indexTs = fs.readFileSync(
    path.join(ROOT, 'src', 'bridge', 'index.ts'),
    'utf8',
  );
  const shimCaps = parseCapsList(shimSource, /var INITIAL_CAPS = \[([^\]]*)\]/);
  const tsCaps = parseCapsList(indexTs, /WEBBOX_CAPS = \[([\s\S]*?)\] as const/);
  check('caps 列表能从 shim 与 index.ts 解析出来', Array.isArray(shimCaps) && Array.isArray(tsCaps));
  if (Array.isArray(shimCaps) && Array.isArray(tsCaps)) {
    eq('shim INITIAL_CAPS 与 index.ts WEBBOX_CAPS 一致', shimCaps, tsCaps);
  }

  // 1. 安装与初始 caps
  const a = makeContext();
  vm.runInContext(shimSource, a.ctx);
  const WebBox = a.window.WebBox;
  check('安装后 window.WebBox 存在', !!WebBox);
  check('caps 含 pickImage', WebBox.caps.includes('pickImage'));
  check('caps 含 compressImage', WebBox.caps.includes('compressImage'));
  check('caps 含 nav', WebBox.caps.includes('nav'));
  check('caps 含 lifecycle', WebBox.caps.includes('lifecycle'));
  check('caps 含 storage', WebBox.caps.includes('storage'));
  check('caps 含 key', WebBox.caps.includes('key'));
  check('caps 含 update', WebBox.caps.includes('update'));
  check('caps 不含 ocr（初始）', !WebBox.caps.includes('ocr'));
  check('caps 不含 lanMirror（初始）', !WebBox.caps.includes('lanMirror'));
  check('caps 不含 speed', !WebBox.caps.includes('speed'));
  check('caps 不含 media', !WebBox.caps.includes('media'));
  check('caps 不含 logs', !WebBox.caps.includes('logs'));
  check('caps 不含 link', !WebBox.caps.includes('link'));
  check('caps 不含 topbar', !WebBox.caps.includes('topbar'));
  eq('platform 为 ios', WebBox.platform, 'ios');
  eq('version 为 1.1.1', WebBox.version, '1.1.1');
  eq('key 初始为空串（RN 注入前）', WebBox.key, '');
  check(
    '安装时上报门禁探测（gate=false）',
    a.posted.some((m) => m.type === 'webbox:gate' && m.gate === false),
  );

  // 2. __setCaps 下发 + localStorage 持久化 + 换页恢复
  WebBox.__setCaps(['notify', 'biometric']);
  eq('__setCaps 后 caps 更新', WebBox.caps, ['notify', 'biometric']);
  eq(
    'caps 持久化到 localStorage',
    JSON.parse(a.lsStore.__webbox_caps || 'null'),
    ['notify', 'biometric'],
  );
  const b = makeContext(a.lsStore);
  vm.runInContext(shimSource, b.ctx);
  eq('新上下文启动时从 localStorage 恢复 caps', b.window.WebBox.caps, [
    'notify',
    'biometric',
  ]);
  // 非法持久化值不采信
  const c = makeContext({ __webbox_caps: JSON.stringify(['notify', 'nope']) });
  vm.runInContext(shimSource, c.ctx);
  check(
    '持久化 caps 含非法项时回落到初始 caps',
    !c.window.WebBox.caps.includes('nope') &&
      c.window.WebBox.caps.includes('pickImage'),
  );

  // 3. faceAuth 参数校验（shim 侧先拦，不发 postMessage）
  const beforeCount = apiCalls(a.posted).length;
  eq(
    'faceAuth 缺 challenge 报 invalid-arg',
    await rejectsWithCode(WebBox.faceAuth({})),
    'invalid-arg',
  );
  eq(
    'faceAuth 缺 challenge 不发 postMessage',
    apiCalls(a.posted).length,
    beforeCount,
  );

  // 4. faceAuth 成功路径
  const authP = WebBox.faceAuth({ challenge: 'c1', scope: 'admin' });
  const authCall = lastApiCall(a.posted);
  eq('faceAuth 发 postMessage 方法名', authCall && authCall.method, 'faceAuth');
  eq('faceAuth 参数透传 challenge', authCall && authCall.args.challenge, 'c1');
  check('faceAuth 调用带 id', typeof authCall.id === 'string' && !!authCall.id);
  WebBox.__resolve(authCall.id, {
    ok: true,
    mode: 'device',
    token: 'tok-123',
    deviceId: 'dev-1',
  });
  const authR = await authP;
  eq('faceAuth 成功回填 token', authR.token, 'tok-123');

  // 5. faceAuth 取消路径
  const cancelP = WebBox.faceAuth({ challenge: 'c2' });
  const cancelCall = lastApiCall(a.posted);
  WebBox.__reject(cancelCall.id, 'user-cancel', '用户取消了验证');
  eq('faceAuth 取消报 user-cancel', await rejectsWithCode(cancelP), 'user-cancel');

  // 6. pickImage 成功 / 取消
  const pickP = WebBox.pickImage({ source: 'library', maxWidth: 2048, quality: 0.8 });
  const pickCall = lastApiCall(a.posted);
  eq('pickImage 发 postMessage 方法名', pickCall.method, 'pickImage');
  WebBox.__resolve(pickCall.id, {
    ok: true,
    uri: 'file:///tmp/x.jpg',
    width: 1024,
    height: 768,
    bytes: 12345,
  });
  const pickR = await pickP;
  eq('pickImage 成功回填 uri', pickR.uri, 'file:///tmp/x.jpg');
  eq('pickImage 成功回填 bytes', pickR.bytes, 12345);
  const pickCancelP = WebBox.pickImage({ source: 'camera' });
  const pickCancelCall = lastApiCall(a.posted);
  eq('pickImage camera 透传 source', pickCancelCall.args.source, 'camera');
  WebBox.__reject(pickCancelCall.id, 'user-cancel', '用户取消了选择');
  eq('pickImage 取消报 user-cancel', await rejectsWithCode(pickCancelP), 'user-cancel');

  // 7. ocr 成功 / 取消
  const ocrP = WebBox.ocr({ uri: 'file:///tmp/t.jpg' });
  const ocrCall = lastApiCall(a.posted);
  eq('ocr 发 postMessage 方法名', ocrCall.method, 'ocr');
  WebBox.__resolve(ocrCall.id, {
    ok: true,
    text: '第一行\n第二行',
    lines: [],
    width: 800,
    height: 600,
  });
  const ocrR = await ocrP;
  eq('ocr 成功回填 text', ocrR.text, '第一行\n第二行');
  const ocrCancelP = WebBox.ocr({ source: 'camera' });
  const ocrCancelCall = lastApiCall(a.posted);
  WebBox.__reject(ocrCancelCall.id, 'user-cancel', '用户取消了拍照');
  eq('ocr 取消报 user-cancel', await rejectsWithCode(ocrCancelP), 'user-cancel');

  // 8. compressImage 参数校验与透传
  const cBefore = apiCalls(a.posted).length;
  eq(
    'compressImage 既无 uri 又无 data 报 invalid-arg',
    await rejectsWithCode(WebBox.compressImage({})),
    'invalid-arg',
  );
  eq('compressImage 参数非法不发 postMessage', apiCalls(a.posted).length, cBefore);
  const compP = WebBox.compressImage({ data: 'data:image/jpeg;base64,AAA', maxWidth: 1600 });
  const compCall = lastApiCall(a.posted);
  eq('compressImage 发 postMessage 方法名', compCall.method, 'compressImage');
  WebBox.__resolve(compCall.id, { ok: true, uri: 'file:///tmp/s.jpg', width: 800, height: 600 });
  eq('compressImage 成功回填 uri', (await compP).uri, 'file:///tmp/s.jpg');

  // 9. onForeground 订阅 / 退订 / DOM 事件
  let n1 = 0;
  let n2 = 0;
  let domN = 0;
  const off1 = WebBox.onForeground(() => n1++);
  WebBox.onForeground(() => n2++);
  a.window.addEventListener('webbox:foreground', () => domN++);
  WebBox.__foreground();
  eq('onForeground 首次派发 cb1 被调', n1, 1);
  eq('onForeground 首次派发 cb2 被调', n2, 1);
  eq('__foreground 同时派发 DOM 事件', domN, 1);
  off1();
  WebBox.__foreground();
  eq('off() 后 cb1 不再被调', n1, 1);
  eq('off() 后 cb2 继续被调', n2, 2);
  eq('onForeground 非函数抛 invalid-arg', (() => {
    try {
      WebBox.onForeground('x');
      return 'no-throw';
    } catch (e) {
      return e.code;
    }
  })(), 'invalid-arg');

  // 10. 文本类方法接受字符串参数
  const copyP = WebBox.copy('hello');
  const copyCall = lastApiCall(a.posted);
  eq('copy(text) 归一化为 {text}', copyCall.args, { text: 'hello' });
  WebBox.__resolve(copyCall.id, { ok: true });
  eq('copy 成功回填 ok', (await copyP).ok, true);
  const toastP = WebBox.toast('hi');
  const toastCall = lastApiCall(a.posted);
  eq('toast(msg) 归一化为 {text}', toastCall.args, { text: 'hi' });
  WebBox.__resolve(toastCall.id, { ok: true });
  await toastP;

  // 11. storage 两种写法
  const sGetP = WebBox.storage.get('k1');
  eq('storage.get 发 op=get', lastApiCall(a.posted).args, { op: 'get', key: 'k1' });
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true, value: 'v1' });
  eq('storage.get 回填 value', (await sGetP).value, 'v1');
  const sSetP = WebBox.storage.set('k2', { a: 1 });
  eq('storage.set 发 op=set', lastApiCall(a.posted).args, {
    op: 'set',
    key: 'k2',
    value: { a: 1 },
  });
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await sSetP;
  const sFnP = WebBox.storage({ op: 'remove', key: 'k2' });
  eq('storage({op}) 函数式调用透传', lastApiCall(a.posted).args, {
    op: 'remove',
    key: 'k2',
  });
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await sFnP;
  const sClearP = WebBox.storage.clear();
  eq('storage.clear 发 op=clear', lastApiCall(a.posted).args, { op: 'clear' });
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await sClearP;

  // 12. 未知方法：shim 照常发往原生，原生回 unknown-api
  const mediaP = WebBox.media({});
  eq('media 发 postMessage 方法名', lastApiCall(a.posted).method, 'media');
  WebBox.__reject(lastApiCall(a.posted).id, 'unknown-api', '未知方法: media');
  eq('未知方法报 unknown-api', await rejectsWithCode(mediaP), 'unknown-api');

  // 13. goBack / reload（调后回填，避免 120 秒兜底定时器拖住进程）
  const backP = WebBox.goBack();
  eq('goBack 发 postMessage 方法名', lastApiCall(a.posted).method, 'goBack');
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true, navigated: true });
  await backP;
  const reloadP = WebBox.reload();
  eq('reload 发 postMessage 方法名', lastApiCall(a.posted).method, 'reload');
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await reloadP;

  // 14. 超时（测试钩子 window.__webboxTimeoutMs）
  a.window.__webboxTimeoutMs = 30;
  const timeoutP = WebBox.device();
  eq('超时报 timeout', await rejectsWithCode(timeoutP), 'timeout');
  delete a.window.__webboxTimeoutMs;

  // 15. 重复安装守卫 + key 可写（RN 注入 key 的等价操作）
  const first = a.window.WebBox;
  vm.runInContext(shimSource, a.ctx);
  check('重复执行 shim 不重建 WebBox', a.window.WebBox === first);
  a.window.WebBox.key = 'K-TEST';
  eq('key 属性可写可读', a.window.WebBox.key, 'K-TEST');

  // 16. 局域网直连（D 项）：方法名透传 + 成功回填
  const lanP = WebBox.lanConnect({
    ip: '192.168.1.10',
    port: 18771,
    token: 'tok-test',
  });
  const lanCall = lastApiCall(a.posted);
  eq('lanConnect 发 postMessage 方法名', lanCall.method, 'lanConnect');
  eq('lanConnect 参数透传', lanCall.args, {
    ip: '192.168.1.10',
    port: 18771,
    token: 'tok-test',
  });
  WebBox.__resolve(lanCall.id, { ok: true, transport: 'lan' });
  eq('lanConnect 成功回填 transport', (await lanP).transport, 'lan');
  const lanSendP = WebBox.lanSend({ type: 'command', action: 'stop' });
  eq('lanSend 发 postMessage 方法名', lastApiCall(a.posted).method, 'lanSend');
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await lanSendP;
  const lanStatusP = WebBox.lanStatus();
  eq('lanStatus 发 postMessage 方法名', lastApiCall(a.posted).method, 'lanStatus');
  WebBox.__resolve(lastApiCall(a.posted).id, {
    ok: true,
    available: true,
    connected: true,
  });
  eq('lanStatus 回填 connected', (await lanStatusP).connected, true);
  const lanDisP = WebBox.lanDisconnect();
  eq('lanDisconnect 发 postMessage 方法名', lastApiCall(a.posted).method, 'lanDisconnect');
  WebBox.__resolve(lastApiCall(a.posted).id, { ok: true });
  await lanDisP;

  // 17. 在线更新（E 项）：方法名透传 + 成功回填
  const updP = WebBox.checkUpdate();
  const updCall = lastApiCall(a.posted);
  eq('checkUpdate 发 postMessage 方法名', updCall.method, 'checkUpdate');
  WebBox.__resolve(updCall.id, {
    ok: true,
    updateAvailable: false,
    currentVersion: '1.1.1',
    latestVersion: '1.1.1',
    downloadStatus: 'idle',
    downloadProgress: 0,
  });
  eq('checkUpdate 回填 updateAvailable', (await updP).updateAvailable, false);
  const startP = WebBox.startUpdate();
  const startCall = lastApiCall(a.posted);
  eq('startUpdate 发 postMessage 方法名', startCall.method, 'startUpdate');
  WebBox.__resolve(startCall.id, { ok: true, started: true });
  eq('startUpdate 回填 started', (await startP).started, true);

  // 18. compareVersionStrings 纯逻辑（从 src/bridge/update.ts 抽取后在 node 里测）
  const updateTs = fs.readFileSync(
    path.join(ROOT, 'src', 'bridge', 'update.ts'),
    'utf8',
  );
  const fnSrc = extractPureFunction(updateTs, 'compareVersionStrings');
  check('compareVersionStrings 能从 update.ts 抽取', typeof fnSrc === 'string' && fnSrc.length > 0);
  if (fnSrc) {
    const fnCtx = vm.createContext({});
    const cmp = vm.runInContext(fnSrc + '\ncompareVersionStrings;', fnCtx);
    eq("compareVersionStrings('1.0.0','1.1.0') 为 -1", cmp('1.0.0', '1.1.0'), -1);
    eq("compareVersionStrings('1.1.0','1.0.0') 为 1", cmp('1.1.0', '1.0.0'), 1);
    eq("compareVersionStrings('1.1.0','1.1.0') 为 0", cmp('1.1.0', '1.1.0'), 0);
    eq("compareVersionStrings('1.0.10','1.0.9') 为 1（按数字比）", cmp('1.0.10', '1.0.9'), 1);
    eq("compareVersionStrings('1.0','1.0.0') 为 0", cmp('1.0', '1.0.0'), 0);
    eq("compareVersionStrings('2.0.0','1.9.9') 为 1", cmp('2.0.0', '1.9.9'), 1);
    eq("compareVersionStrings('1.0.0','1.0.1') 为 -1", cmp('1.0.0', '1.0.1'), -1);
    eq("compareVersionStrings('v1.1.0','1.1.0') 为 0（v 前缀不影响）", cmp('v1.1.0', '1.1.0'), 0);
    eq("compareVersionStrings('V1.1.1','1.1.0') 为 1", cmp('V1.1.1', '1.1.0'), 1);
    eq("compareVersionStrings(' 1.1.0 ','1.1.0') 为 0（空白不影响）", cmp(' 1.1.0 ', '1.1.0'), 0);
  }

  console.log('\nshim-harness: ' + pass + ' 通过，' + fail + ' 失败');
  if (fail > 0) {
    console.error('失败项：\n- ' + failures.join('\n- '));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('harness 异常：', e);
  process.exit(1);
});

/* WebBox iOS 壳 · JS 桥 shim（B lane）
 *
 * 两种用法（同一份源码，单一事实源）：
 *   1. 被 `src/bridge/index.ts` require 时：导出 shim 源码字符串（SHIM_SOURCE），
 *      由 RN 经 WebView 的 injectedJavaScript 注入页面，并在其后追加
 *      `window.WebBox.key = <wbkKey>`（key 是构建时注入的站点密钥，不进仓库）。
 *   2. 被直接当 JS 注入页面 / 在 node vm 里执行时：立即自执行，安装 window.WebBox。
 *
 * 协议（与安卓版 webbox.js、iOS 1.10 同名同形、Promise 风格）：
 *   页面调原生：window.ReactNativeWebView.postMessage(JSON.stringify(
 *     { type: 'webbox:api', id, method, args }))
 *   原生回填：window.WebBox.__resolve(id, value) / __reject(id, code, message)
 *   caps 下发：window.WebBox.__setCaps([...])（RN 在启动时按本机真实能力精修后下发，
 *     并持久化到 localStorage，换页后新上下文启动时自动恢复）。
 *   回前台：原生调 window.WebBox.__foreground()，依次执行 onForeground 回调，
 *     再派发 webbox:foreground DOM 事件（两种接法都可用，与 1.10 一致）。
 *
 * 注意：SHIM_SOURCE 是模板字符串，shim 源码内部不得出现反引号、`${` 与反斜杠
 * 转义（换行用 String.fromCharCode(10)），否则模板字符串求值时会改写源码。
 * 初始 caps 必须与 src/bridge/index.ts 的 WEBBOX_CAPS 保持一致
 *（shim-harness 里有同步断言）。
 */
var SHIM_SOURCE = `(function () {
  'use strict';
  if (window.WebBox) return;

  var INITIAL_CAPS = ['notify', 'badge', 'haptic', 'vibrate', 'copy', 'share', 'toast', 'device', 'keepAwake', 'location', 'openExternal', 'openInApp', 'settings', 'reload', 'clearCache', 'storage', 'key', 'pickImage', 'compressImage', 'nav', 'lifecycle', 'update'];
  var CONDITIONAL_CAPS = ['biometric', 'ocr', 'lanMirror'];
  var STORAGE_KEY = '__webbox_caps';
  var pending = {};
  var nextId = 1;
  var foregroundCbs = [];
  var capsList = INITIAL_CAPS.slice();

  function loadStoredCaps() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || !parsed.length) return;
      for (var i = 0; i < parsed.length; i++) {
        if (typeof parsed[i] !== 'string') return;
        if (INITIAL_CAPS.indexOf(parsed[i]) === -1 && CONDITIONAL_CAPS.indexOf(parsed[i]) === -1) return;
      }
      capsList = parsed.slice();
    } catch (e) {}
  }
  loadStoredCaps();

  // --- 内部：滚动位置上报（白屏恢复用，A lane 逻辑，B lane 保留）---
  var lastReport = 0;
  function reportScroll() {
    var now = Date.now();
    if (now - lastReport < 300) return;
    lastReport = now;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'webbox:scroll',
        y: window.scrollY || document.documentElement.scrollTop || 0
      }));
    } catch (e) {}
  }
  window.addEventListener('scroll', reportScroll, { passive: true });
  window.addEventListener('resize', reportScroll);

  // --- 内部：门禁页探测（App 首次鉴权用，A lane 逻辑，B lane 保留）---
  function reportGate() {
    var text = '';
    try { text = (document.title || '') + String.fromCharCode(10) + (document.body ? document.body.innerText || '' : ''); } catch (e) {}
    var gate = text.indexOf('请使用 APP 打开') !== -1;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'webbox:gate', gate: gate }));
    } catch (e) {}
  }
  if (document.readyState === 'complete') { reportGate(); }
  else { window.addEventListener('load', reportGate); }

  function mkErr(code, message) {
    var e = new Error(message || code);
    e.code = code;
    return e;
  }

  function timeoutMs() {
    if (typeof window.__webboxTimeoutMs === 'number' && window.__webboxTimeoutMs > 0) return window.__webboxTimeoutMs;
    return 120000;
  }

  function callNative(method, args) {
    return new Promise(function (resolve, reject) {
      var id = 'p' + (++nextId) + '_' + Date.now();
      var timer = setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(mkErr('timeout', 'WebBox.' + method + ' 超时未应答'));
        }
      }, timeoutMs());
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      try {
        JSON.stringify(args || {});
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        reject(mkErr('invalid-arg', '参数无法序列化'));
        return;
      }
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'webbox:api', id: id, method: method, args: args || {}
        }));
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        reject(mkErr('internal', String((e && e.message) || e)));
      }
    });
  }

  function asTextOpts(v) {
    if (typeof v === 'string') return { text: v };
    return v || {};
  }

  var WebBox = {
    caps: capsList.slice(),
    platform: 'ios',
    version: '1.1.2',
    key: '',

    __setCaps: function (list) {
      if (!Array.isArray(list)) return;
      capsList = list.slice();
      WebBox.caps = capsList.slice();
      try {
        if (window.localStorage) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(capsList));
      } catch (e) {}
    },

    __resolve: function (id, value) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      clearTimeout(p.timer);
      var v = value;
      if (typeof v === 'string') {
        try { v = JSON.parse(v); } catch (e) {}
      }
      p.resolve(v);
    },

    __reject: function (id, code, message) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      clearTimeout(p.timer);
      p.reject(mkErr(code || 'internal', message || code || 'internal'));
    },

    __foreground: function () {
      var list = foregroundCbs.slice();
      for (var i = 0; i < list.length; i++) {
        try { list[i](); } catch (e) {}
      }
      try { window.dispatchEvent(new Event('webbox:foreground')); } catch (e) {}
    },

    biometricStatus: function () { return callNative('biometricStatus', {}); },
    faceAuth: function (opts) {
      if (!opts || typeof opts.challenge !== 'string' || !opts.challenge.trim()) {
        return Promise.reject(mkErr('invalid-arg', 'faceAuth 需要 challenge'));
      }
      return callNative('faceAuth', opts);
    },
    facePair: function (opts) { return callNative('facePair', opts || {}); },
    faceUnpair: function () { return callNative('faceUnpair', {}); },

    pickImage: function (opts) { return callNative('pickImage', opts || {}); },
    compressImage: function (opts) {
      if (!opts || (!opts.uri && !opts.data)) {
        return Promise.reject(mkErr('invalid-arg', 'compressImage 需要 uri 或 data'));
      }
      return callNative('compressImage', opts);
    },
    ocr: function (opts) { return callNative('ocr', opts || {}); },

    /* 局域网直连投屏（cap 'lanMirror'，D 项）：HTTPS 页面不能直接 ws://
       连局域网地址，由原生代连手机的局域网服务。连上后帧以 base64 回调
       window.__webboxLanFrame，状态回调 window.__webboxLanState；
       连不上 / 超时则 reject（错误码 lan-unavailable），调用方回落服务器中转。 */
    lanConnect: function (opts) { return callNative('lanConnect', opts || {}); },
    lanSend: function (opts) { return callNative('lanSend', opts || {}); },
    lanDisconnect: function () { return callNative('lanDisconnect', {}); },
    lanStatus: function () { return callNative('lanStatus', {}); },

    /* 在线更新（cap 'update'）：checkUpdate 拉清单比对并返回下载状态；
       startUpdate 立即返回、后台下载，进度靠反复调 checkUpdate 轮询；
       下载完再调一次 startUpdate 弹出保存/分享（系统分享单）。 */
    checkUpdate: function () { return callNative('checkUpdate', {}); },
    startUpdate: function () { return callNative('startUpdate', {}); },

    notify: function (opts) { return callNative('notify', asTextOpts(opts)); },
    badge: function (opts) { return callNative('badge', opts || {}); },
    haptic: function (opts) { return callNative('haptic', opts || {}); },
    vibrate: function (opts) { return callNative('vibrate', opts || {}); },
    copy: function (opts) { return callNative('copy', asTextOpts(opts)); },
    share: function (opts) { return callNative('share', asTextOpts(opts)); },
    toast: function (opts) { return callNative('toast', asTextOpts(opts)); },
    device: function () { return callNative('device', {}); },
    speed: function () { return callNative('speed', {}); },
    keepAwake: function (opts) { return callNative('keepAwake', opts || {}); },
    location: function (opts) { return callNative('location', opts || {}); },
    openExternal: function (opts) { return callNative('openExternal', opts || {}); },
    openInApp: function (opts) { return callNative('openInApp', opts || {}); },
    settings: function () { return callNative('settings', {}); },
    reload: function () { return callNative('reload', {}); },
    clearCache: function () { return callNative('clearCache', {}); },
    goBack: function () { return callNative('goBack', {}); },

    media: function (opts) { return callNative('media', opts || {}); },
    logs: function (opts) { return callNative('logs', opts || {}); },
    link: function (opts) { return callNative('link', opts || {}); },
    topbar: function (opts) { return callNative('topbar', opts || {}); },

    onForeground: function (cb) {
      if (typeof cb !== 'function') throw mkErr('invalid-arg', 'onForeground 需要一个回调函数');
      foregroundCbs.push(cb);
      return function off() {
        var i = foregroundCbs.indexOf(cb);
        if (i >= 0) foregroundCbs.splice(i, 1);
      };
    }
  };

  // storage：函数式调用 storage({op, key, value}) 与 storage.get/set/remove/clear 两种写法都支持
  function storageFn(opts) { return callNative('storage', opts || {}); }
  storageFn.get = function (key) { return callNative('storage', { op: 'get', key: key }); };
  storageFn.set = function (key, value) { return callNative('storage', { op: 'set', key: key, value: value }); };
  storageFn.remove = function (key) { return callNative('storage', { op: 'remove', key: key }); };
  storageFn.clear = function () { return callNative('storage', { op: 'clear' }); };
  WebBox.storage = storageFn;

  window.__webboxForeground = function () { WebBox.__foreground(); };
  window.WebBox = WebBox;
})();`;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = SHIM_SOURCE;
} else {
  // 直接注入页面时立即执行安装 window.WebBox
  (0, eval)(SHIM_SOURCE);
}

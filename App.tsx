/**
 * WebBox iOS 壳 · 单 WebView 入口
 *
 * 设计要点（与 1.10 文档 §1/§2 一致，流程细节见 README §与 1.10 的偏离）：
 * - 全 App 只有一个 WebView，永不重建；默认持久化数据存储，
 *   cookie / localStorage 跨启动保留。
 * - 首次鉴权（A lane 自定流程，替代 1.10 的“每次首载都带 ?wbk=”）：
 *   SecureStore 里记 `wbk_seeded=1`。未种过 cookie 时只用
 *   `/?wbk=<key>` 载入一次（服务端种 cookie 后 302 回 `/`），
 *   成功后记旗，之后启动直接载 `/`、凭 cookie 进站，不再拼密钥。
 *   若某次启动撞上门禁页（标题/内容含「请使用 APP 打开」），自动重种
 *   一次 cookie；重种仍失败则显示原生重试页，不静默白屏、不死循环。
 *   密钥缺失（构建时没注入）时直接显示原生缺密钥提示页。
 * - 白屏四层修复：
 *   1. onContentProcessDidTerminate → reload 当前 URL + 恢复滚动位置
 *   2. 回前台探活：注入 JS 探针，1.6s 内无回复或 body 为空 → reload；
 *      页面活着只派发 webbox:foreground 事件，不 reload
 *   3. 顶部透明双击区（高度 = 顶部安全区）→ 立即 reload 当前页
 *   4. 单实例：WebView 只创建一次，reload 不重建
 * - 返回：iOS 无系统返回键，WebBox.goBack 由桥处理；
 *   onShouldStartLoadWithRequest 不拦截站内导航。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type AppStateStatus,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import WebView from 'react-native-webview';
import type { WebViewMessageEvent } from 'react-native-webview';
import { createBridgeHandlers, type WebViewHandle } from './src/bridge/index';

const SITE_URL = 'https://113.44.75.227';
const GATE_MARKER = '请使用 APP 打开';
const PROBE_TIMEOUT_MS = 1600;
const SEEDED_FLAG_KEY = 'wbk_seeded';
const DOUBLE_TAP_WINDOW_MS = 350;

type Phase = 'booting' | 'ready' | 'no-key' | 'gate-stuck';

function getWbkKey(): string {
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  return typeof extra.wbkKey === 'string' ? extra.wbkKey : '';
}

function Shell() {
  const insets = useSafeAreaInsets();
  const webViewRef = useRef<WebViewHandle | null>(null);
  const bridgeRef = useRef(createBridgeHandlers(webViewRef));
  const scrollYRef = useRef(0);
  const pendingRestoreRef = useRef(false);
  const probeResolverRef = useRef<((alive: boolean) => void) | null>(null);
  const probeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef(0);
  const seedRetryDoneRef = useRef(false);
  const updateCheckedRef = useRef(false);
  const updatePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const appStateRef = useRef<AppStateStatus>(
    (AppState.currentState as AppStateStatus | null) ?? 'active',
  );

  const [phase, setPhase] = useState<Phase>('booting');
  const [sourceUri, setSourceUri] = useState(SITE_URL);
  /** null = 不显示下载浮层；数字 0–1 = 正在下载新版本（进度）。 */
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [updateVersionLabel, setUpdateVersionLabel] = useState('');
  const wbkKey = getWbkKey();

  /** 重载当前页；needRestore 时在 load 完成后回到重载前的滚动位置。 */
  const reloadCurrent = useCallback((needRestore: boolean) => {
    pendingRestoreRef.current = needRestore;
    webViewRef.current?.reload();
  }, []);

  /** 用 ?wbk= 重新种 cookie（只在未种过、或撞上门禁页时走这条路）。 */
  const reseed = useCallback(() => {
    if (!wbkKey) {
      setPhase('no-key');
      return;
    }
    setSourceUri(`${SITE_URL}/?wbk=${encodeURIComponent(wbkKey)}`);
    setPhase('ready');
  }, [wbkKey]);

  // ---- 启动：按 seeded 旗决定首载 URL ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!wbkKey) {
        if (!cancelled) setPhase('no-key');
        return;
      }
      const seeded = await SecureStore.getItemAsync(SEEDED_FLAG_KEY).catch(
        () => null,
      );
      if (cancelled) return;
      if (seeded === '1') {
        setSourceUri(SITE_URL);
      } else {
        // 首次启动（或曾清过数据）：只这一次带 ?wbk= 种 cookie。
        setSourceUri(`${SITE_URL}/?wbk=${encodeURIComponent(wbkKey)}`);
      }
      setPhase('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [wbkKey]);

  // ---- 在线更新：启动后检查一次（E 项；失败静默，不打扰用户） ----
  const rec = useCallback(
    (v: unknown): Record<string, unknown> =>
      v && typeof v === 'object' ? (v as Record<string, unknown>) : {},
    [],
  );

  const stopUpdatePoll = useCallback(() => {
    if (updatePollRef.current) {
      clearInterval(updatePollRef.current);
      updatePollRef.current = null;
    }
  }, []);

  const startAppUpdate = useCallback(async () => {
    try {
      const res = rec(await bridgeRef.current.startUpdate());
      if (res.updateAvailable === false) return;
      setUpdateProgress(0);
      stopUpdatePoll();
      updatePollRef.current = setInterval(() => {
        void (async () => {
          try {
            const st = rec(await bridgeRef.current.checkUpdate());
            const status = st.downloadStatus as string | undefined;
            if (status === 'downloading') {
              setUpdateProgress(
                typeof st.downloadProgress === 'number'
                  ? st.downloadProgress
                  : 0,
              );
            } else {
              stopUpdatePoll();
              setUpdateProgress(null);
              if (status === 'downloaded') {
                // 再调一次 startUpdate：弹出保存/分享（系统分享单）。
                await bridgeRef.current.startUpdate();
              } else if (status === 'error') {
                Alert.alert(
                  '下载失败',
                  '安装包下载失败，请稍后重试。',
                );
              }
            }
          } catch {
            stopUpdatePoll();
            setUpdateProgress(null);
          }
        })();
      }, 500);
    } catch (e) {
      stopUpdatePoll();
      setUpdateProgress(null);
      Alert.alert('更新失败', String((e as Error)?.message ?? e));
    }
  }, [rec, stopUpdatePoll]);

  useEffect(() => {
    if (phase !== 'ready' || updateCheckedRef.current) return;
    updateCheckedRef.current = true;
    void (async () => {
      try {
        const res = rec(await bridgeRef.current.checkUpdate());
        if (res.updateAvailable !== true) return;
        const latest =
          typeof res.latestVersion === 'string' ? res.latestVersion : '';
        const label =
          typeof res.label === 'string' && res.label ? res.label : '';
        const notes =
          typeof res.notes === 'string' ? res.notes : '';
        const curVer =
          typeof res.currentVersion === 'string' ? res.currentVersion : '';
        const curBuild =
          typeof res.currentBuild === 'string' ? res.currentBuild : '';
        setUpdateVersionLabel(latest);
        Alert.alert(
          '发现新版本' + (latest ? ' ' + latest : '') + (label ? '（' + label + '）' : ''),
          // 把当前版本写进提示：用户一眼就能看到自己装的是旧版、
          // 为什么会提示（2026-12-11：装 1.0.0 的用户以为自己已是最新版）。
          (curVer
            ? '当前版本 ' + curVer + (curBuild ? '（build ' + curBuild + '）' : '') + '\n\n'
            : '') +
            (notes ? notes + '\n\n' : '') +
            '未签名 IPA：下载后需用 AltStore / Sideloadly + 免费 Apple ID 签名安装，有效期 7 天。',
          [
            { text: '稍后', style: 'cancel' },
            { text: '立即更新', onPress: () => void startAppUpdate() },
          ],
        );
      } catch {
        // 检查失败（没网/清单异常）就静默，下次启动再查。
      }
    })();
  }, [phase, rec, startAppUpdate]);

  // 卸载时停掉更新轮询。
  useEffect(
    () => () => {
      if (updatePollRef.current) clearInterval(updatePollRef.current);
    },
    [],
  );

  // ---- 回前台探活 ----
  const probeOnForeground = useCallback(() => {
    if (probeResolverRef.current) return; // 已有一次探活在跑，不叠加
    const verdict = new Promise<boolean>((resolve) => {
      probeResolverRef.current = resolve;
      probeTimerRef.current = setTimeout(() => {
        probeResolverRef.current = null;
        resolve(false);
      }, PROBE_TIMEOUT_MS);
    });
    webViewRef.current?.injectJavaScript(
      `(function(){try{window.ReactNativeWebView.postMessage(JSON.stringify({type:'webbox:probe-reply',alive:!!(document.body&&document.body.innerHTML.trim())}));}catch(e){}})();true;`,
    );
    verdict.then((alive) => {
      if (alive) {
        // 页面活着：只派发事件，不 reload（不闪白）。
        bridgeRef.current.dispatchForeground();
      } else {
        reloadCurrent(true);
      }
    });
  }, [reloadCurrent]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      const prev = appStateRef.current;
      appStateRef.current = next;
      if (prev !== 'active' && next === 'active' && phase === 'ready') {
        probeOnForeground();
      }
    });
    return () => {
      sub.remove();
      if (probeTimerRef.current) clearTimeout(probeTimerRef.current);
    };
  }, [phase, probeOnForeground]);

  // ---- WebView 消息：内部类型自己处理，其余交给桥 ----
  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: { type?: string; y?: number; gate?: boolean; alive?: boolean };
      try {
        msg = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          y?: number;
          gate?: boolean;
          alive?: boolean;
        };
      } catch {
        bridgeRef.current.onMessage(event);
        return;
      }
      switch (msg.type) {
        case 'webbox:scroll':
          if (typeof msg.y === 'number') scrollYRef.current = msg.y;
          return;
        case 'webbox:probe-reply': {
          if (probeTimerRef.current) clearTimeout(probeTimerRef.current);
          const resolve = probeResolverRef.current;
          probeResolverRef.current = null;
          if (resolve) resolve(msg.alive === true);
          return;
        }
        case 'webbox:gate': {
          if (msg.gate === true) {
            // 撞上门禁页：cookie 失效或未种上。先重种一次；仍失败则停在重试页。
            if (!seedRetryDoneRef.current) {
              seedRetryDoneRef.current = true;
              SecureStore.deleteItemAsync(SEEDED_FLAG_KEY).catch(() => {});
              reseed();
            } else {
              setPhase('gate-stuck');
            }
          } else if (sourceUri.includes('?wbk=')) {
            // 首载 ?wbk= 成功进站（非门禁页）：记旗，以后启动不再拼密钥。
            seedRetryDoneRef.current = false;
            SecureStore.setItemAsync(SEEDED_FLAG_KEY, '1').catch(() => {});
          }
          return;
        }
        default:
          bridgeRef.current.onMessage(event);
      }
    },
    [reseed, sourceUri],
  );

  // ---- 顶部双击重载 ----
  const handleTopZoneTap = useCallback(() => {
    const now = Date.now();
    if (now - lastTapRef.current < DOUBLE_TAP_WINDOW_MS) {
      lastTapRef.current = 0;
      reloadCurrent(true);
    } else {
      lastTapRef.current = now;
    }
  }, [reloadCurrent]);

  if (phase === 'booting') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
        <Text style={styles.hint}>正在打开 WebBox…</Text>
      </View>
    );
  }

  if (phase === 'no-key') {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>未配置站点密钥</Text>
        <Text style={styles.body}>
          本次构建没有注入站点密钥（wbk key），无法自动进入网站。
          请用正确的 WBK_KEY 重新构建后再安装。
        </Text>
      </View>
    );
  }

  if (phase === 'gate-stuck') {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>验证未通过</Text>
        <Text style={styles.body}>
          服务器没有认出本站点密钥，页面停在门禁页。
          可能是密钥已更换或网络异常，点下面重试，或重新构建安装。
        </Text>
        <TouchableOpacity
          style={styles.button}
          onPress={() => {
            seedRetryDoneRef.current = false;
            reseed();
          }}
        >
          <Text style={styles.buttonText}>重新验证</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar style="dark" />
      <WebView
        ref={(el) => {
          webViewRef.current = el as unknown as WebViewHandle | null;
        }}
        source={{ uri: sourceUri }}
        style={styles.webview}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        allowsBackForwardNavigationGestures
        injectedJavaScript={bridgeRef.current.injectShim()}
        onMessage={handleMessage}
        onNavigationStateChange={() => {
          /* 只跟踪不拦截：站内导航全部放行 */
        }}
        onShouldStartLoadWithRequest={() => true}
        onContentProcessDidTerminate={() => {
          // 网页进程被系统回收：重载当前 URL 并恢复滚动位置。
          reloadCurrent(true);
        }}
        onLoadEnd={() => {
          if (pendingRestoreRef.current) {
            pendingRestoreRef.current = false;
            const y = scrollYRef.current;
            if (y > 0) {
              webViewRef.current?.injectJavaScript(
                `window.scrollTo(0, ${Math.floor(y)});true;`,
              );
            }
          }
        }}
      />
      {/* 顶部透明双击区：高度 = 顶部安全区，双击立即重载当前页 */}
      <View
        style={[styles.topZone, { height: Math.max(insets.top, 20) }]}
        onTouchStart={handleTopZoneTap}
      />
      {/* 在线更新下载进度浮层 */}
      {updateProgress !== null && (
        <View style={styles.updateOverlay}>
          <Text style={styles.updateTitle}>
            正在下载新版本{updateVersionLabel ? ' ' + updateVersionLabel : ''}…
          </Text>
          <View style={styles.updateBar}>
            <View
              style={[
                styles.updateBarFill,
                { width: `${Math.round(updateProgress * 100)}%` },
              ]}
            />
          </View>
          <Text style={styles.updatePct}>
            {Math.round(updateProgress * 100)}%
          </Text>
        </View>
      )}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Shell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f2f5f8' },
  webview: { flex: 1, backgroundColor: '#f2f5f8' },
  topZone: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: 'transparent',
  },
  center: {
    flex: 1,
    backgroundColor: '#f2f5f8',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  title: { fontSize: 20, fontWeight: '600', color: '#0f172a', marginBottom: 12 },
  body: {
    fontSize: 15,
    lineHeight: 22,
    color: '#475569',
    textAlign: 'center',
    marginBottom: 20,
  },
  hint: { marginTop: 12, fontSize: 14, color: '#64748b' },
  button: {
    backgroundColor: '#2563eb',
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 28,
    minHeight: 44,
    justifyContent: 'center',
  },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  updateOverlay: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 32,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    shadowColor: '#0f172a',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  updateTitle: { fontSize: 15, fontWeight: '600', color: '#0f172a' },
  updateBar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#e2e8f0',
    marginTop: 10,
    overflow: 'hidden',
  },
  updateBarFill: { height: 6, borderRadius: 3, backgroundColor: '#2563eb' },
  updatePct: { fontSize: 13, color: '#64748b', marginTop: 8 },
});

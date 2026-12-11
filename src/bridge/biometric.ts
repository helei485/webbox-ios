/**
 * WebBox JS 桥 · 面容三件套（B lane）
 *
 * 与 WebBox 1.9 文档、安卓版同名同形：
 *   token = sha256_hex(secret + '|' + challenge + '|' + scope)
 *   device 模式 secret = 构建时注入的 wbk key（extra.wbkKey）
 *   paired 模式 secret = facePair() 生成、存 SecureStore 的本机随机密钥
 *   scope 不传默认 'admin'；challenge 必填否则 invalid-arg
 *
 * 与 1.9 的偏离（见 docs/BRIDGE.md）：
 *   facePair() 先弹一次面容验证再发密钥（1.9 没明说；安卓版同样做法）。
 *   发密钥前不验身份，任何拿到页面的脚本都能替这台设备配对一把新密钥。
 */

import * as Application from 'expo-application';
import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { BridgeError, asRecord, optString, toHex } from './types';

const PAIR_KEY = 'webbox_face_pair_secret';
const DEVICE_ID_KEY = 'webbox_device_id';

let cachedDeviceId: string | null = null;

/** iOS identifierForVendor；取不到时生成一把随机 id 存 SecureStore 兜底。 */
export async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const vendor = await Application.getIosIdForVendorAsync();
    if (vendor) {
      cachedDeviceId = vendor;
      return vendor;
    }
  } catch {
    // 取不到就走兜底
  }
  const stored = await SecureStore.getItemAsync(DEVICE_ID_KEY).catch(() => null);
  if (stored) {
    cachedDeviceId = stored;
    return stored;
  }
  const bytes = await Crypto.getRandomBytesAsync(16);
  const id = toHex(bytes);
  await SecureStore.setItemAsync(DEVICE_ID_KEY, id).catch(() => {});
  cachedDeviceId = id;
  return id;
}

/** token 口径：sha256(secret|challenge|scope)，与服务端 PHP hash() 一致。 */
export async function computeToken(
  secret: string,
  challenge: string,
  scope: string,
): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    secret + '|' + challenge + '|' + scope,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

async function pairedSecret(): Promise<string | null> {
  return SecureStore.getItemAsync(PAIR_KEY).catch(() => null);
}

type BioKind = 'faceID' | 'touchID' | 'none';

async function bioType(): Promise<BioKind> {
  try {
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
      return 'faceID';
    }
    if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
      return 'touchID';
    }
  } catch {
    // 查不到就当没有
  }
  return 'none';
}

/** 本机有没有生物识别硬件（caps 精修用，不弹窗）。 */
export async function biometricAvailable(): Promise<boolean> {
  try {
    return await LocalAuthentication.hasHardwareAsync();
  } catch {
    return false;
  }
}

/** biometricStatus()：不弹窗，{available, enrolled, type, paired}。 */
export async function biometricStatus(): Promise<Record<string, unknown>> {
  const [available, enrolled, type, paired] = await Promise.all([
    LocalAuthentication.hasHardwareAsync().catch(() => false),
    LocalAuthentication.isEnrolledAsync().catch(() => false),
    bioType(),
    pairedSecret().then((s) => s !== null),
  ]);
  return { ok: true, available, enrolled, type, paired };
}

function mapAuthError(error: string, fallback: string): BridgeError {
  switch (error) {
    case 'user_cancel':
    case 'app_cancel':
    case 'system_cancel':
    case 'user_fallback':
      return new BridgeError('user-cancel', '用户取消了验证');
    case 'not_enrolled':
    case 'passcode_not_set':
    case 'lockout':
      return new BridgeError(
        'permission-denied',
        '未录入面容或验证被锁定，请在系统设置里检查',
      );
    case 'not_available':
      return new BridgeError('unsupported', '此设备不支持生物识别');
    case 'timeout':
      return new BridgeError('timeout', '验证超时');
    default:
      return new BridgeError('internal', fallback || '验证失败');
  }
}

/** 弹 Face ID（可退设备密码），成功返回 true，失败按错误码抛 BridgeError。 */
async function authenticate(reason: string): Promise<void> {
  const hasHardware = await LocalAuthentication.hasHardwareAsync().catch(
    () => false,
  );
  if (!hasHardware) {
    throw new BridgeError('unsupported', '此设备不支持生物识别');
  }
  const enrolled = await LocalAuthentication.isEnrolledAsync().catch(
    () => false,
  );
  if (!enrolled) {
    throw new BridgeError(
      'permission-denied',
      '未录入面容且未设置设备密码，请先在系统设置里录入',
    );
  }
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: reason,
    fallbackLabel: '使用设备密码',
    cancelLabel: '取消',
    disableDeviceFallback: false,
  });
  if (!result.success) {
    throw mapAuthError(result.error, result.warning ?? '验证失败');
  }
}

/**
 * faceAuth({challenge, scope, reason})：
 * 弹 Face ID，通过后算 token。
 * 返回 {ok, mode:'device'|'paired', deviceId, token, ts, challenge, scope}。
 */
export async function faceAuth(
  args: unknown,
  deviceKey: string,
): Promise<Record<string, unknown>> {
  const rec = asRecord(args);
  const challenge =
    typeof rec.challenge === 'string' ? rec.challenge.trim() : '';
  if (!challenge) {
    throw new BridgeError('invalid-arg', 'faceAuth 需要 challenge');
  }
  const scope = optString(rec, 'scope', 'admin');
  const reason = optString(rec, 'reason', '验证身份后继续');
  await authenticate(reason);
  const paired = await pairedSecret();
  let mode: string;
  let secret: string;
  if (paired) {
    mode = 'paired';
    secret = paired;
  } else {
    if (!deviceKey) {
      throw new BridgeError('internal', '未注入设备密钥，无法使用 device 模式');
    }
    mode = 'device';
    secret = deviceKey;
  }
  const token = await computeToken(secret, challenge, scope);
  return {
    ok: true,
    mode,
    deviceId: await getDeviceId(),
    token,
    ts: Date.now(),
    challenge,
    scope,
  };
}

/**
 * facePair({reason})：先验面容，再生成 32 字节随机 hex 密钥存 SecureStore，
 * 一次性明文返回给网页送服务端（用完即弃，不要写 localStorage）。
 * 返回 {ok, mode:'paired', deviceId, secret, ts}。
 */
export async function facePair(
  args: unknown,
): Promise<Record<string, unknown>> {
  const rec = asRecord(args);
  const reason = optString(rec, 'reason', '为这台手机绑定面容登录');
  await authenticate(reason);
  const bytes = await Crypto.getRandomBytesAsync(32);
  const secret = toHex(bytes);
  await SecureStore.setItemAsync(PAIR_KEY, secret);
  return {
    ok: true,
    mode: 'paired',
    deviceId: await getDeviceId(),
    secret,
    ts: Date.now(),
  };
}

/** faceUnpair()：删掉本机配对密钥（没配对过也算成功）。 */
export async function faceUnpair(): Promise<Record<string, unknown>> {
  await SecureStore.deleteItemAsync(PAIR_KEY).catch(() => {});
  return { ok: true };
}

import ExpoModulesCore
import Foundation

/**
 * WebBoxLanMirror · 局域网直连投屏客户端（D 项，iOS 侧）
 *
 * Expo 原生模块名 `WebBoxLanMirror`，供 B lane 的 JS 桥调用：
 *   requireNativeModule('WebBoxLanMirror').connect(ip, port, token)
 *   requireNativeModule('WebBoxLanMirror').send(json)
 *   requireNativeModule('WebBoxLanMirror').disconnect()
 *   事件 onFrame {base64} / onState {json}
 *
 * 背景：控制页在 WebView 里以 HTTPS 打开，不能直接 ws:// 连局域网地址
 * （混合内容会被 WKWebView 拦截），所以由原生代连手机的局域网投屏服务
 * （ws://<lan-ip>:18771，与服务器中转同协议：viewer-auth / command /
 * control / capture / 二进制 JPEG 帧）。同一 Wi-Fi 时优先走它，
 * 不在同一 Wi-Fi / 连不上时控制页回落到服务器中转。
 * Info.plist 已有 NSAllowsLocalNetworking=true（ATS 局域网例外），
 * ws:// 到局域网地址不受 ATS 拦截。
 *
 * 约定：
 * - connect(ip, port, token)：连上并收到 {"type":"authed"} 后 resolve
 *   {ok:true, transport:"lan"}；连不上 / 握手失败 / 5 秒未鉴权通过则 reject
 *  （错误码 ERR_LAN_UNAVAILABLE，B lane 映射为 lan-unavailable，控制页回落中转）。
 * - 连上后：二进制 JPEG 帧 → 事件 onFrame {base64}（B lane 转调
 *   window.__webboxLanFrame）；文本消息（capture 状态等）→ 事件 onState {json}
 *   （B lane 转调 window.__webboxLanState）；连接断开/出错 → 事件 onState
 *   {json: '{"type":"lan-closed"}'}，B lane 回落中转。
 * - send(json)：发一条文本消息（command / control）；未连接时抛 ERR_NOT_CONNECTED。
 * - disconnect()：断开当前连接（幂等）。
 * - 同一时间只留一条连接：connect 时先断开旧连接。
 * - 不抛裸异常到 JS 侧：所有失败都以结构化错误 reject，错误码见 README.md。
 *
 * 注意：URLSession 回调在后台队列；事件发送与 promise 回填由 Expo 负责线程安全，
 * 这里只在主队列上 resolve/reject promise。
 */
public class WebBoxLanMirrorModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WebBoxLanMirror")

    Events("onFrame", "onState")

    AsyncFunction("connect") { (ip: String, port: Int, token: String, promise: Promise) in
      if ip.isEmpty || port < 1 || port > 65535 || token.isEmpty {
        promise.reject(LanMirrorFailureCode.invalidArgument.rawValue, "connect 需要 ip / port / token")
        return
      }
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        guard let self else {
          promise.reject(LanMirrorFailureCode.internalError.rawValue, "module released")
          return
        }
        self.startConnection(ip: ip, port: port, token: token, promise: promise)
      }
    }

    Function("send") { (json: String) in
      guard let conn = self.connection, conn.isConnected else {
        throw LanMirrorFailure(
          .notConnected, "局域网未连接（先调 connect）"
        )
      }
      conn.send(json)
    }

    Function("disconnect") {
      self.stopConnection()
    }
  }

  // MARK: - 连接管理（模块单例，只留一条连接）

  private var connection: LanConnection?

  private func startConnection(ip: String, port: Int, token: String, promise: Promise) {
    stopConnection()
    let conn = LanConnection()
    self.connection = conn
    conn.onFrame = { [weak self] base64 in
      self?.sendEvent("onFrame", ["base64": base64])
    }
    conn.onState = { [weak self] json in
      self?.sendEvent("onState", ["json": json])
    }
    conn.onClosed = { [weak self] in
      self?.sendEvent("onState", ["json": "{\"type\":\"lan-closed\"}"])
      if self?.connection === conn {
        self?.connection = nil
      }
    }
    conn.connect(ip: ip, port: port, token: token) { [weak self] result in
      DispatchQueue.main.async {
        switch result {
        case .success:
          promise.resolve(["ok": true, "transport": "lan"])
        case .failure(let failure):
          if self?.connection === conn {
            self?.connection = nil
          }
          promise.reject(failure.code, failure.message)
        }
      }
    }
  }

  private func stopConnection() {
    connection?.disconnect()
    connection = nil
  }
}

// MARK: - 错误码（B lane 映射参考）

enum LanMirrorFailureCode: String {
  /// 参数不合法（ip / port / token 缺失或越界）→ 映射 `invalid-arg`
  case invalidArgument = "ERR_INVALID_ARG"
  /// 未连接（send 时无连接）→ 映射 `lan-unavailable`
  case notConnected = "ERR_NOT_CONNECTED"
  /// 连不上 / 握手失败 / 鉴权失败 / 5 秒超时 → 映射 `lan-unavailable`
  case unavailable = "ERR_LAN_UNAVAILABLE"
  /// 其他内部错误 → 映射 `internal`
  case internalError = "ERR_INTERNAL"
}

struct LanMirrorFailure: Error {
  let code: String
  let message: String

  init(_ code: LanMirrorFailureCode, _ message: String) {
    self.code = code.rawValue
    self.message = message
  }
}

// MARK: - 单条局域网 WebSocket 连接

private final class LanConnection {
  var onFrame: ((String) -> Void)?
  var onState: ((String) -> Void)?
  var onClosed: (() -> Void)?

  private(set) var isConnected = false

  private var task: URLSessionWebSocketTask?
  private var session: URLSession?
  private var authed = false
  private var connectCompletion: ((Result<Void, LanMirrorFailure>) -> Void)?
  private var authTimeout: DispatchWorkItem?
  private var closed = false
  private let lock = NSLock()

  /// 连 ws://ip:port，发 viewer-auth，收到 authed 后 completion(.success)，
  /// 失败/超时 completion(.failure)。completion 只调用一次。
  func connect(ip: String, port: Int, token: String,
               completion: @escaping (Result<Void, LanMirrorFailure>) -> Void) {
    lock.lock()
    connectCompletion = completion
    lock.unlock()
    guard let url = URL(string: "ws://\(ip):\(port)/") else {
      finish(.failure(LanMirrorFailure(.invalidArgument, "局域网地址不合法：\(ip):\(port)")))
      return
    }
    let session = URLSession(configuration: .default)
    self.session = session
    let task = session.webSocketTask(with: url)
    self.task = task
    task.resume()
    // 5 秒未鉴权通过即失败（控制页回落中转，不干等）
    let timeout = DispatchWorkItem { [weak self] in
      guard let self else { return }
      if !self.authed {
        self.finish(.failure(LanMirrorFailure(
          .unavailable, "局域网连接超时（5 秒未鉴权通过）")))
        self.disconnect()
      }
    }
    authTimeout = timeout
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 5, execute: timeout)
    task.send(.string("{\"type\":\"viewer-auth\",\"token\":\"\(token)\"}")) { [weak self] error in
      if let error {
        self?.finish(.failure(LanMirrorFailure(
          .unavailable, "局域网鉴权发送失败：\(error.localizedDescription)")))
        self?.disconnect()
      }
    }
    receiveNext()
  }

  func send(_ json: String) {
    task?.send(.string(json)) { _ in /* 发送失败由接收循环的断开兜底 */ }
  }

  func disconnect() {
    lock.lock()
    let already = closed
    closed = true
    lock.unlock()
    if already { return }
    authTimeout?.cancel()
    authTimeout = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
    session?.invalidateAndCancel()
    session = nil
    isConnected = false
  }

  private func finish(_ result: Result<Void, LanMirrorFailure>) {
    lock.lock()
    let completion = connectCompletion
    connectCompletion = nil
    lock.unlock()
    completion?(result)
  }

  private func receiveNext() {
    task?.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        switch message {
        case .string(let text):
          if !self.authed {
            if text.contains("\"authed\"") {
              self.authed = true
              self.isConnected = true
              self.authTimeout?.cancel()
              self.authTimeout = nil
              self.finish(.success(()))
            } else {
              self.finish(.failure(LanMirrorFailure(
                .unavailable, "局域网鉴权失败（服务端未回 authed）")))
              self.disconnect()
              return
            }
          } else {
            self.onState?(text)
          }
        case .data(let data):
          if self.authed {
            self.onFrame?(data.base64EncodedString())
          }
        @unknown default:
          break
        }
        if !self.closed {
          self.receiveNext()
        }
      case .failure:
        // 出错或对端关闭：若还没鉴权通过，connect 失败；已鉴权则通知断开回落
        if !self.authed {
          self.finish(.failure(LanMirrorFailure(
            .unavailable, "局域网连接失败（手机不在同一 Wi-Fi 或服务未启动）")))
        } else {
          self.onClosed?()
        }
        self.disconnect()
      }
    }
  }
}

import CoreGraphics
import ExpoModulesCore
import ImageIO
import Vision

/**
 * WebBoxOCR · Apple Vision 本地文字识别（C lane）
 *
 * Expo 原生模块名 `WebBoxOCR`，供 B lane 的 JS 桥调用：
 *   requireNativeModule('WebBoxOCR').recognizeText(uri, languages)
 *
 * 约定（与 1.10 文档 §3.3 一致）：
 * - `recognitionLevel = .accurate`，语言默认 `['zh-Hans', 'en-US']`，
 *   可用 `languages` 参数覆盖；空数组也用默认值。
 * - 输入 `uri`：本地文件路径或 `file://` URL（`pickImage` /
 *   `compressImage` 出来的图与相册图都走这个口径）。
 * - 返回 `{ text, lines: [{ text, confidence, bbox }], width, height }`，
 *   `bbox` 为归一化坐标（0–1，原点左上——Vision 原生 bbox 原点左下，
 *   这里已翻转 y）；`lines` 已按阅读顺序排好（先上后下、先左后右）。
 * - 不抛裸异常到 JS 侧：所有失败都以结构化错误 reject，
 *   错误码见 README.md（B lane 再映射到 1.10 文档 §5 的错误码）。
 *
 * 注意：Vision 识别是同步耗时操作，放在后台队列跑，不占主线程；
 * 图片按 EXIF 方向纠正后再识别，横/竖拍的图都能认对。
 */
public class WebBoxOCRModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WebBoxOCR")

    AsyncFunction("recognizeText") { (uri: String, languages: [String], promise: Promise) in
      let effectiveLanguages = languages.isEmpty ? WebBoxOCR.defaultLanguages : languages
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let result = try WebBoxOCR.recognize(uri: uri, languages: effectiveLanguages)
          promise.resolve(result)
        } catch let failure as OCRFailure {
          promise.reject(failure.code, failure.message)
        } catch {
          promise.reject(
            OCRFailureCode.recognitionFailed.rawValue,
            "Vision request failed: \(error.localizedDescription)"
          )
        }
      }
    }
  }
}

// MARK: - 错误码（B lane 映射参考）

enum OCRFailureCode: String {
  /// 参数不合法（uri 为空、或是不支持的 scheme）→ 映射 `invalid-arg`
  case invalidArgument = "ERR_INVALID_ARG"
  /// 图片文件打不开 / 解不出像素 → 映射 `internal`
  case imageUnreadable = "ERR_IMAGE_UNREADABLE"
  /// 图里没有识别到任何文字 → 映射 `internal`
  case noText = "ERR_NO_TEXT"
  /// Vision 请求本身失败 → 映射 `internal`
  case recognitionFailed = "ERR_RECOGNITION_FAILED"
}

struct OCRFailure: Error {
  let code: String
  let message: String

  init(_ code: OCRFailureCode, _ message: String) {
    self.code = code.rawValue
    self.message = message
  }
}

// MARK: - 识别实现

private struct OCRLine {
  let text: String
  let confidence: Double
  /// 归一化坐标 0–1，原点左上
  let bbox: CGRect
}

private enum WebBoxOCR {
  static let defaultLanguages = ["zh-Hans", "en-US"]

  static func recognize(uri: String, languages: [String]) throws -> [String: Any] {
    let (cgImage, orientation) = try loadCGImage(from: uri)

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = languages
    request.usesLanguageCorrection = true

    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
    do {
      try handler.perform([request])
    } catch {
      throw OCRFailure(
        .recognitionFailed,
        "Vision request failed: \(error.localizedDescription)"
      )
    }

    guard let observations = request.results as? [VNRecognizedTextObservation] else {
      throw OCRFailure(.recognitionFailed, "Vision returned no results")
    }

    var lines: [OCRLine] = []
    for observation in observations {
      guard let candidate = observation.topCandidates(1).first else { continue }
      let text = candidate.string
      guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
      // Vision 的 boundingBox 原点在左下；翻转为左上原点。
      let raw = observation.boundingBox
      let flipped = CGRect(
        x: raw.origin.x,
        y: 1.0 - raw.origin.y - raw.size.height,
        width: raw.size.width,
        height: raw.size.height
      )
      lines.append(OCRLine(
        text: text,
        confidence: Double(observation.confidence),
        bbox: flipped
      ))
    }

    guard !lines.isEmpty else {
      throw OCRFailure(.noText, "No text recognized in image")
    }

    let ordered = sortReadingOrder(lines)
    let lineDicts: [[String: Any]] = ordered.map { line in
      [
        "text": line.text,
        "confidence": line.confidence,
        "bbox": [
          "x": Double(line.bbox.origin.x),
          "y": Double(line.bbox.origin.y),
          "width": Double(line.bbox.size.width),
          "height": Double(line.bbox.size.height),
        ] as [String: Any],
      ] as [String: Any]
    }

    return [
      "text": ordered.map { $0.text }.joined(separator: "\n"),
      "lines": lineDicts,
      "width": cgImage.width,
      "height": cgImage.height,
    ]
  }

  // MARK: 图片读取（带 EXIF 方向）

  private static func loadCGImage(from uri: String) throws -> (CGImage, CGImagePropertyOrientation) {
    let trimmed = uri.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw OCRFailure(.invalidArgument, "uri is empty")
    }

    let url: URL
    if trimmed.hasPrefix("file://") {
      guard let fileURL = URL(string: trimmed) else {
        throw OCRFailure(.invalidArgument, "Malformed file URL: \(trimmed)")
      }
      url = fileURL
    } else if trimmed.hasPrefix("/") {
      url = URL(fileURLWithPath: trimmed)
    } else if let parsed = URL(string: trimmed), let scheme = parsed.scheme {
      // ph://、assets-library://、http(s):// 等 scheme 不走本地文件读取。
      throw OCRFailure(.invalidArgument, "Unsupported uri scheme: \(scheme)")
    } else {
      url = URL(fileURLWithPath: trimmed)
    }

    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw OCRFailure(.imageUnreadable, "Cannot open image file: \(url.lastPathComponent)")
    }
    guard let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
      throw OCRFailure(.imageUnreadable, "Cannot decode image data: \(url.lastPathComponent)")
    }

    var orientation = CGImagePropertyOrientation.up
    if let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
       let rawValue = properties[kCGImagePropertyOrientation as String] as? UInt32,
       let parsed = CGImagePropertyOrientation(rawValue: rawValue) {
      orientation = parsed
    }
    return (cgImage, orientation)
  }

  // MARK: 阅读顺序排序（先上后下、先左后右）

  private static func sortReadingOrder(_ lines: [OCRLine]) -> [OCRLine] {
    let byTop = lines.sorted { $0.bbox.minY < $1.bbox.minY }
    // 行高容差：中位行高的 0.6 倍（下限 0.005），同一行的字顶边落在容差内即同行。
    let heights = byTop.map { $0.bbox.height }.sorted()
    let medianHeight = heights.isEmpty ? 0.02 : heights[heights.count / 2]
    let tolerance = max(medianHeight * 0.6, 0.005)

    var rows: [[OCRLine]] = []
    for line in byTop {
      if let lastRow = rows.last,
         let first = lastRow.first,
         abs(line.bbox.minY - first.bbox.minY) <= tolerance {
        rows[rows.count - 1].append(line)
      } else {
        rows.append([line])
      }
    }
    // 行内按左到右排；行与行之间已是上到下。
    return rows.flatMap { $0.sorted { $0.bbox.minX < $1.bbox.minX } }
  }
}

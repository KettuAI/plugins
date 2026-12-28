import AppKit
import SwiftUI

/// 屏幕顶部的物理挖孔形态：无挖孔、贴顶刘海、或悬空药丸挖孔。
enum CutoutStyle: String, Equatable {
  case none
  case notch
  case pill
}

/// 用户或调试环境指定的灵动岛形态偏好：自动识别、贴顶刘海、或悬空药丸。
enum IslandStylePreference: String, Codable, Equatable {
  case auto
  case notch
  case pill
}

/// 用户在插件设置中指定的灵动岛显示屏幕偏好：
/// - `follow`（默认）：跟随当前焦点屏幕；
/// - `cursor`：跟随鼠标指针所在屏幕；
/// - `fixed(displayID)`：固定在指定显示器（该屏断开时临时回退到 `follow`，重连后自动切回）。
enum IslandDisplayPreference: Equatable {
  case follow
  case cursor
  case fixed(displayID: UInt32)

  init(from message: IslandDisplayMessage?) {
    guard let message else {
      self = .follow
      return
    }
    switch message.mode {
    case "cursor":
      self = .cursor
    case "fixed":
      if let raw = message.displayId, raw > 0, let id = UInt32(exactly: raw) {
        self = .fixed(displayID: id)
      } else {
        self = .follow
      }
    default:
      self = .follow
    }
  }

  var logLabel: String {
    switch self {
    case .follow: return "follow"
    case .cursor: return "cursor"
    case .fixed(let id): return "fixed(\(id))"
    }
  }
}

/// 屏幕几何采样快照（纯值类型，便于脱离真实硬件对刘海屏、药丸屏与外接屏做单元测试）。
struct ScreenCutoutSnapshot: Equatable {
  let displayID: UInt32
  let frame: CGRect
  let visibleFrame: CGRect
  let safeAreaTop: CGFloat
  let auxiliaryTopLeft: CGRect?
  let auxiliaryTopRight: CGRect?
  let hasMultiTouch: Bool
  let isBuiltIn: Bool
  let hardwareModel: String?

  /// 菜单栏占用的高度；菜单栏自动隐藏或不在此屏时为 0。
  var menuBarHeight: CGFloat { max(0, frame.maxY - visibleFrame.maxY) }

  init(
    displayID: UInt32 = 0,
    frame: CGRect,
    visibleFrame: CGRect,
    safeAreaTop: CGFloat,
    auxiliaryTopLeft: CGRect?,
    auxiliaryTopRight: CGRect?,
    hasMultiTouch: Bool = false,
    isBuiltIn: Bool = false,
    hardwareModel: String? = nil
  ) {
    self.displayID = displayID
    self.frame = frame
    self.visibleFrame = visibleFrame
    self.safeAreaTop = safeAreaTop
    self.auxiliaryTopLeft = auxiliaryTopLeft
    self.auxiliaryTopRight = auxiliaryTopRight
    self.hasMultiTouch = hasMultiTouch
    self.isBuiltIn = isBuiltIn
    self.hardwareModel = hardwareModel
  }
}

/// 选择灵动岛所在屏幕（纯逻辑，便于独立单测）。
enum IslandScreenChoice {
  /// 按用户设置的显示屏幕偏好选择目标屏：
  /// - `follow`（默认）：优先使用 Kettu 前台窗口上报的屏幕 ID，其次活动屏幕，最后菜单栏主屏（列表首个）；
  /// - `cursor`：跟随鼠标指针所在屏幕，未知时回退到 `follow`；
  /// - `fixed(displayID)`：固定在指定显示器；该显示器断开时临时回退到 `follow`，重连后自动切回。
  static func index(
    in screens: [ScreenCutoutSnapshot],
    preference: IslandDisplayPreference = .follow,
    active: Int? = nil,
    cursor: Int? = nil,
    preferredHostDisplayID: UInt32? = nil
  ) -> Int? {
    guard !screens.isEmpty else { return nil }
    switch preference {
    case .fixed(let targetID):
      if let fixed = screens.firstIndex(where: { $0.displayID == targetID }) {
        return fixed
      }
      return followIndex(
        in: screens, active: active, preferredHostDisplayID: preferredHostDisplayID)
    case .cursor:
      if let cursor, screens.indices.contains(cursor) { return cursor }
      return followIndex(
        in: screens, active: active, preferredHostDisplayID: preferredHostDisplayID)
    case .follow:
      return followIndex(
        in: screens, active: active, preferredHostDisplayID: preferredHostDisplayID)
    }
  }

  /// 根据屏幕坐标系下的鼠标位置返回对应屏幕索引；落在边界外时取距离最近的屏幕。
  static func screenIndex(containing point: CGPoint, in screens: [ScreenCutoutSnapshot]) -> Int? {
    guard !screens.isEmpty else { return nil }
    if let exact = screens.firstIndex(where: { $0.frame.contains(point) }) {
      return exact
    }
    var bestIndex = 0
    var bestDistance = CGFloat.greatestFiniteMagnitude
    for (idx, screen) in screens.enumerated() {
      let rect = screen.frame
      let dx = max(rect.minX - point.x, 0, point.x - rect.maxX)
      let dy = max(rect.minY - point.y, 0, point.y - rect.maxY)
      let dist = dx * dx + dy * dy
      if dist < bestDistance {
        bestDistance = dist
        bestIndex = idx
      }
    }
    return bestIndex
  }

  /// 将 CoreGraphics 全局坐标（左上角原点，以主屏高度为基准）下的窗口矩形换算为 AppKit 屏幕坐标，
  /// 并返回与其交集面积最大的屏幕索引；无交集时按中心点取最近屏幕。
  static func screenIndex(forCGWindowBounds cgRect: CGRect, in screens: [ScreenCutoutSnapshot])
    -> Int?
  {
    guard !screens.isEmpty, cgRect.width > 0, cgRect.height > 0 else { return nil }
    let primaryHeight =
      (screens.first(where: { $0.frame.origin == .zero }) ?? screens[0]).frame.height
    let appKitRect = CGRect(
      x: cgRect.origin.x,
      y: primaryHeight - cgRect.maxY,
      width: cgRect.width,
      height: cgRect.height)
    var bestIndex: Int?
    var bestArea: CGFloat = 0
    for (idx, screen) in screens.enumerated() {
      let overlap = appKitRect.intersection(screen.frame)
      if !overlap.isNull && !overlap.isEmpty {
        let area = overlap.width * overlap.height
        if area > bestArea {
          bestArea = area
          bestIndex = idx
        }
      }
    }
    if let bestIndex { return bestIndex }
    return screenIndex(containing: CGPoint(x: appKitRect.midX, y: appKitRect.midY), in: screens)
  }

  private static func followIndex(
    in screens: [ScreenCutoutSnapshot],
    active: Int?,
    preferredHostDisplayID: UInt32?
  ) -> Int? {
    if let hostID = preferredHostDisplayID,
      let hostIndex = screens.firstIndex(where: { $0.displayID == hostID })
    {
      return hostIndex
    }
    if let active, screens.indices.contains(active) { return active }
    return screens.indices.first
  }
}

/// Where the island sits and how large it may grow, from the screen it is on.
struct IslandGeometry: Equatable {
  /// 屏幕顶部挖孔形态：无挖孔、贴顶刘海、或悬空药丸。
  var cutout: CutoutStyle = .notch
  /// 物理挖孔水平宽度（无物理挖孔时为 0；`KETTU_ISLAND_DEBUG=pill` 预览时为模拟药丸宽度）。
  var cutoutWidth: CGFloat = 196
  /// 顶部收起态岛体高度：刘海高度、药丸胶囊高度，或无挖孔屏幕的菜单栏高度。
  var bandHeight: CGFloat = 32
  /// 岛体顶边距离屏幕最顶边的悬空间隙：贴顶刘海与无挖孔模式为 0，药丸屏为正值（约 5–8pt）。
  var topInset: CGFloat = 0
  /// 展开态允许的最大岛体高度（不含顶部悬空间隙与底部阴影边距）。
  var maxHeight: CGFloat = 600

  /// 屏幕是否存在需要中段避让物理摄像头且在 `.rest` 态可悬停/点击唤醒的挖孔。
  var hasPhysicalCutout: Bool { cutout != .none && cutoutWidth > 0 }
  /// 是否采用悬空药丸形态（四周连续圆角、无顶部凹肩、与屏顶留出 `topInset` 间隙）。
  var isPill: Bool { cutout == .pill }
  /// 是否在顶部两侧绘制贴顶凹肩（仅贴顶刘海与无挖孔贴顶模式启用）。
  var hasShoulders: Bool { cutout != .pill }

  /// 已知配备内置药丸挖孔（PROLED XDR 触控屏）的 MacBook Pro `hw.model` 兜底列表。
  static let knownPillModels: Set<String> = [
    "Mac17,10",  // MacBook Pro 16-inch (PROLED XDR, 2026)
    "Mac17,11",  // MacBook Pro 14-inch (PROLED XDR, 2026)
    "Mac17,12",  // MacBook Pro 16-inch (PROLED XDR, 2026)
    "Mac17,13",  // MacBook Pro 14-inch (PROLED XDR, 2026)
  ]

  /// 综合多项信号判定当前带物理挖孔的屏幕是否为悬空药丸屏：
  /// 1) AppKit 辅助区顶边低于屏幕顶边（直接存在顶部间隙）；
  /// 2) macOS 27+ 内置多点触控屏（OLED 触控 MacBook Pro 独有）；
  /// 3) 尺度无关的挖孔宽高比（药丸约 1.4–3.2，传统刘海在各缩放档位均稳定在 4.5–6.0）；
  /// 4) 内置屏的已知药丸屏 `hw.model` 兜底。
  static func detectPillCutout(
    cutoutWidth: CGFloat,
    safeAreaTop: CGFloat,
    auxTopGap: CGFloat,
    screen: ScreenCutoutSnapshot
  ) -> Bool {
    if auxTopGap >= 2 { return true }
    if screen.hasMultiTouch && screen.isBuiltIn { return true }
    if safeAreaTop >= 24 && cutoutWidth / safeAreaTop <= Metrics.pillAspectThreshold {
      return true
    }
    if screen.isBuiltIn, let model = screen.hardwareModel, knownPillModels.contains(model) {
      return true
    }
    return false
  }

  /// 根据 `safeAreaTop` 与可选辅助区顶隙，推算药丸胶囊的顶部悬空间隙与胶囊高度，
  /// 确保胶囊完整覆盖 `[topInset, safeAreaTop]` 物理摄像头区域且高度不低于 `Metrics.pillMinHeight`。
  /// 内建屏菜单栏高于安全区时，胶囊下沿延伸到菜单栏下沿，避免露出系统灵动岛的下边缘；顶隙不受影响。
  static func pillBandMetrics(
    screen: ScreenCutoutSnapshot,
    auxTopGap: CGFloat
  ) -> (topInset: CGFloat, bandHeight: CGFloat) {
    let safeAreaTop = screen.safeAreaTop
    let maxAllowedInset = max(0, safeAreaTop - Metrics.pillMinHeight)
    let topInset: CGFloat
    if auxTopGap >= 2 {
      topInset = min(maxAllowedInset, auxTopGap.rounded())
    } else {
      let ideal = (safeAreaTop * Metrics.pillTopInsetShare).rounded()
      let clamped = max(Metrics.pillMinTopInset, min(Metrics.pillMaxTopInset, ideal))
      topInset = min(maxAllowedInset, clamped)
    }
    let bottom = screen.isBuiltIn ? max(safeAreaTop, screen.menuBarHeight) : safeAreaTop
    let bandHeight = max(Metrics.pillMinHeight, bottom - topInset)
    return (topInset, bandHeight)
  }

  /// 根据屏幕几何快照、用户样式偏好与开发调试开关，计算最终的灵动岛几何参数与屏幕顶部锚点。
  static func resolve(
    screen: ScreenCutoutSnapshot,
    preference: IslandStylePreference = .auto,
    floatingPreview: Bool = false,
    pillPreview: Bool = false
  ) -> (geometry: IslandGeometry, anchorTop: CGPoint) {
    let frame = screen.frame
    let menuBar = screen.menuBarHeight
    let rawPhysicalCutout: (width: CGFloat, centerX: CGFloat, auxTopGap: CGFloat)? = {
      guard screen.safeAreaTop > 0,
        let left = screen.auxiliaryTopLeft,
        let right = screen.auxiliaryTopRight
      else { return nil }
      let width = frame.width - left.width - right.width
      guard width > 0 else { return nil }
      let centerX = frame.minX + left.width + width / 2
      let auxTopGap = max(0, frame.maxY - max(left.maxY, right.maxY))
      return (width, centerX, auxTopGap)
    }()

    // 1. 开发调试开关 `KETTU_ISLAND_DEBUG=pill`：在任意屏幕模拟真实药丸屏（保留物理挖孔语义与静息唤醒）。
    if pillPreview {
      if let phys = rawPhysicalCutout {
        let (topInset, bandHeight) = pillBandMetrics(
          screen: screen, auxTopGap: phys.auxTopGap)
        let maxHeight = max(120, (frame.height * Metrics.maxHeightShare - topInset).rounded())
        let geometry = IslandGeometry(
          cutout: .pill, cutoutWidth: phys.width, bandHeight: bandHeight, topInset: topInset,
          maxHeight: maxHeight)
        return (geometry, CGPoint(x: phys.centerX, y: frame.maxY))
      }
      let topInset = Metrics.pillDefaultTopInset
      let maxHeight = max(120, (frame.height * Metrics.maxHeightShare - topInset).rounded())
      let geometry = IslandGeometry(
        cutout: .pill, cutoutWidth: Metrics.pillDefaultWidth, bandHeight: Metrics.pillDefaultHeight,
        topInset: topInset, maxHeight: maxHeight)
      return (geometry, CGPoint(x: frame.midX, y: frame.maxY))
    }

    // 2. 开发调试开关 `KETTU_ISLAND_DEBUG=floating`：按无挖孔屏幕贴顶形态绘制。
    if floatingPreview {
      let bandHeight = menuBar > 0 ? menuBar : Metrics.bandHeight
      let maxHeight = (frame.height * Metrics.maxHeightShare).rounded()
      let geometry = IslandGeometry(
        cutout: .none, cutoutWidth: 0, bandHeight: bandHeight, topInset: 0, maxHeight: maxHeight)
      return (geometry, CGPoint(x: frame.midX, y: frame.maxY))
    }

    // 3. 真实物理挖孔屏：结合用户偏好与多信号自动识别区分药丸屏与贴顶刘海屏。
    if let phys = rawPhysicalCutout {
      let isPill: Bool
      switch preference {
      case .pill:
        isPill = true
      case .notch:
        isPill = false
      case .auto:
        isPill = detectPillCutout(
          cutoutWidth: phys.width, safeAreaTop: screen.safeAreaTop, auxTopGap: phys.auxTopGap,
          screen: screen)
      }
      if isPill {
        let (topInset, bandHeight) = pillBandMetrics(
          screen: screen, auxTopGap: phys.auxTopGap)
        let maxHeight = max(120, (frame.height * Metrics.maxHeightShare - topInset).rounded())
        let geometry = IslandGeometry(
          cutout: .pill, cutoutWidth: phys.width, bandHeight: bandHeight, topInset: topInset,
          maxHeight: maxHeight)
        return (geometry, CGPoint(x: phys.centerX, y: frame.maxY))
      }
      let maxHeight = (frame.height * Metrics.maxHeightShare).rounded()
      let geometry = IslandGeometry(
        cutout: .notch, cutoutWidth: phys.width, bandHeight: screen.safeAreaTop, topInset: 0,
        maxHeight: maxHeight)
      return (geometry, CGPoint(x: phys.centerX, y: frame.maxY))
    }

    // 4. 无物理挖孔的外接显示器或旧款 Mac：
    //    若用户显式选择药丸样式，使用无物理摄像头避让的悬空圆角胶囊（中段仍展示会话标题）；
    //    否则保持传统贴顶无挖孔形态。
    if preference == .pill {
      let topInset = Metrics.pillDefaultTopInset
      let bandHeight = max(
        Metrics.pillMinHeight,
        menuBar > 0 ? min(menuBar, Metrics.pillDefaultHeight) : Metrics.pillDefaultHeight)
      let maxHeight = max(120, (frame.height * Metrics.maxHeightShare - topInset).rounded())
      let geometry = IslandGeometry(
        cutout: .pill, cutoutWidth: 0, bandHeight: bandHeight, topInset: topInset,
        maxHeight: maxHeight)
      return (geometry, CGPoint(x: frame.midX, y: frame.maxY))
    }

    let bandHeight = menuBar > 0 ? menuBar : Metrics.bandHeight
    let maxHeight = (frame.height * Metrics.maxHeightShare).rounded()
    let geometry = IslandGeometry(
      cutout: .none, cutoutWidth: 0, bandHeight: bandHeight, topInset: 0, maxHeight: maxHeight)
    return (geometry, CGPoint(x: frame.midX, y: frame.maxY))
  }
}

enum Mode: Equatable {
  case hidden
  /// Shrunk into the notch while nothing needs a mark; resting on the notch still opens it.
  case rest
  case collapsed
  case grown
  case open
}

/// What opened the island, which decides what closes it: the pointer leaving one the hover
/// opened, an answer to the last request one a request opened, and a click elsewhere any.
enum Opener {
  case hover
  case click
  case request
}

struct Pop: Equatable {
  let id: Int
  let row: String?
  let kind: String
  let title: String
  let body: String
  /// Its state in words where its kind's own does not fit, such as a turn whose tasks go on.
  let label: String?
  /// Whose mark leads a pop with no row; nil for Kettu's fox.
  let mark: IslandMark?
  /// A plan limit window's use, for its ring.
  let percent: Double?
  /// What a click on a pop with no row does, sent back as a notice.
  let action: String?
}

/// The one fact the collapsed island adds to its signal.
enum Fact: Equatable {
  /// How many sessions of its group.
  case count(Int)
  case plan(done: Int, step: Int, total: Int)
  /// The minutes stuck, or the day a used-up limit resets.
  case word(String)
}

/// What the collapsed island shows: who it is about, the marks of its most urgent group or Kettu's
/// fox for a task's request, that group's signal and one fact, and the title of the session it is
/// about where no notch is in the way.
struct Collapsed: Equatable {
  let agents: [IslandAgent]
  let signal: Signal?
  let fact: Fact?
  let title: String?
}

/// What came of an answer the user gave on the island, shown in place of its card for a moment.
struct Note: Equatable {
  let text: String
  let ok: Bool
}

/// The island's state: the view main sent, kept in `store`, and what the user is doing with it.
/// Everything here runs on the main thread.
final class IslandModel: ObservableObject {
  let store: Store
  private let send: (HelperMessage) -> Void

  @Published private(set) var mode: Mode = .hidden
  @Published private(set) var collapsed: Collapsed?
  @Published private(set) var pop: Pop?
  @Published private(set) var queued = 0
  @Published private(set) var note: Note?
  @Published private(set) var pending: Set<String> = []
  @Published private(set) var revision = 0
  @Published private(set) var now = Date()
  @Published var geometry = IslandGeometry()
  @Published var reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  @Published var selected: String?
  /// The expanded panel's content height, as last laid out.
  @Published var panelHeight: CGFloat = 0
  /// While set, the panel is laid out unseen, so the island opens straight to its height.
  @Published var measuring = false
  /// Whether the user asked for all of a text the card has no room for.
  @Published private(set) var showsWhole = false
  /// Whether all of the first request's text was on screen since it came up.
  @Published private(set) var readAll = false
  /// Set for a moment after the card changed to another request by itself, when a click or a key
  /// was still meant for the one before.
  @Published private(set) var holding = false
  private var reading = Reading()
  /// The request on the card, as it was after the last message.
  private var onCard: IslandRequest?
  private var holdTimer: Timer?
  private(set) var opener = Opener.hover
  var openedByClick: Bool { opener == .click }
  /// Whether the pointer is over the island, which the controller keeps.
  var pointerInside = false
  /// A request popped before main's view had it; the island opens to it once it has.
  private var requestPop: (pop: Pop, timer: Timer)?
  /// 模式切换前同步通知窗口控制器，确保展开动画开始前 NSPanel 已扩大到位。
  var onWillModeChange: ((Mode) -> Void)?
  var onModeChange: ((Mode) -> Void)?
  /// 收起态左右翼测量宽度更新后通知窗口控制器同步调整紧凑窗口宽度。
  var onLayoutChange: (() -> Void)?
  var onAnnounce: ((String) -> Void)?

  private var pops: [Pop] = []
  private var nextPop = 1
  private var popTimer: Timer?
  private var tick: Timer?
  private var noteTimer: Timer?
  private var stuckTimer: Timer?
  /// Failed, finished and limited rows the user saw on the open island, which stop marking the
  /// collapsed one.
  private var seen: Set<String> = []
  private var answers: [String: String] = [:]
  private var nextAnswer = 1

  init(store: Store, send: @escaping (HelperMessage) -> Void) {
    self.store = store
    self.send = send
  }

  // MARK: The view

  var rows: [IslandRow] { store.order.compactMap { store.rows[$0] } }

  /// The sessions the list shows, in main's order; the rest fold into one line that opens Kettu.
  var listRows: [IslandRow] { Array(rows.prefix(Metrics.listRows)) }

  /// While a request waits, or the word on one just answered shows, the panel is that card alone.
  var asking: Bool { note != nil || !requests.isEmpty }


  var requests: [IslandRequest] { store.requestOrder.compactMap { store.requests[$0] } }

  /// Kettu's update, the agents' updates and the fullest plan limit, under the sessions.
  var notices: [IslandNotice] { store.notices }

  func row(_ key: String?) -> IslandRow? { key.flatMap { store.rows[$0] } }

  func text(_ key: String, _ values: [String: String] = [:]) -> String { store.text(key, values) }

  /// A counted string, with i18next's `_one` and `_other` suffixes. Chinese, Japanese and Korean
  /// have no singular, so English's `_one`, which the strings fall back to, never applies there.
  func counted(_ key: String, _ count: Int) -> String {
    let values = ["count": "\(count)"]
    let language = store.locale.split(separator: "-").first.map(String.init) ?? store.locale
    let singular = !["zh", "ja", "ko"].contains(language)
    if count == 1, singular, store.strings["\(key)_one"] != nil {
      return text("\(key)_one", values)
    }
    if store.strings["\(key)_other"] != nil { return text("\(key)_other", values) }
    return text(key, values)
  }

  func duration(since ms: Double?) -> String? {
    guard let ms else { return nil }
    let seconds = max(0, Int(now.timeIntervalSince1970 - ms / 1000))
    if seconds < 60 { return text("duration.seconds", ["s": "\(seconds)"]) }
    let minutes = seconds / 60
    if minutes < 60 { return text("duration.minutes", ["m": "\(minutes)"]) }
    if minutes < 24 * 60 {
      return text("duration.hoursMinutes", ["h": "\(minutes / 60)", "m": "\(minutes % 60)"])
    }
    return text("duration.days", ["d": "\(minutes / (24 * 60))"])
  }

  /// How long ago, in its largest unit only: "3 minutes ago", "1 hour ago".
  func ago(since ms: Double?) -> String? {
    guard let ms else { return nil }
    let seconds = max(0, Int(now.timeIntervalSince1970 - ms / 1000))
    let time: String
    if seconds < 60 {
      time = text("duration.seconds", ["s": "\(seconds)"])
    } else if seconds < 3600 {
      time = text("duration.minutes", ["m": "\(seconds / 60)"])
    } else if seconds < 24 * 3600 {
      time = text("duration.hours", ["h": "\(seconds / 3600)"])
    } else {
      time = text("duration.days", ["d": "\(seconds / (24 * 3600))"])
    }
    return text("ago", ["time": time])
  }

  /// The collapsed island's parts as last laid out, which its width follows.
  @Published private(set) var parts: [String: CGFloat] = [:]

  func setPart(_ name: String, _ width: CGFloat) {
    guard abs((parts[name] ?? -1) - width) > 0.5 else { return }
    parts[name] = width
    onLayoutChange?()
  }

  func status(of row: IslandRow) -> String { store.status(of: row, now: now) }

  func signal(of row: IslandRow) -> Signal? {
    switch status(of: row) {
    case "waiting", "sign_in": return .waiting
    case "failed": return .failed
    case "running": return .running(TurnDots.Pattern(phase: row.phase))
    case "starting": return .running(.think)
    case "stuck": return .stuck
    case "limited": return .limited
    case "unread": return .unread
    default: return nil
    }
  }

  /// The task requests, which wait for the user like a session's.
  var taskRequests: Int { requests.filter { $0.task != nil }.count }

  var summaryText: String {
    let s = store.summary
    var parts: [String] = []
    if s.waiting > 0 { parts.append(text("summary.waiting", ["count": "\(s.waiting)"])) }
    if s.running > 0 { parts.append(text("summary.running", ["count": "\(s.running)"])) }
    if s.failed > 0 { parts.append(text("summary.failed", ["count": "\(s.failed)"])) }
    let done = rows.filter { $0.status == "unread" }.count
    if done > 0 { parts.append(text("summary.done", ["count": "\(done)"])) }
    if parts.isEmpty, let today = s.today, today > 0 {
      parts.append(text("today", ["count": "\(today)"]))
    }
    return parts.joined(separator: " · ")
  }

  // MARK: The prompt cache

  /// How long a cache stays warm, as the island writes it, and whether it is in its last stretch;
  /// nil once it expired. The last stretch counts seconds.
  func cacheLeft(_ cache: IslandCache?) -> (text: String, ending: Bool)? {
    guard let cache else { return nil }
    let left = cache.expiresAt - now.timeIntervalSince1970 * 1000
    guard left > 0 else { return nil }
    let ending = left <= cache.endingMs
    var time: String
    if ending {
      let seconds = Int((left / 1000).rounded(.up))
      time = String(format: "%d:%02d", seconds / 60, seconds % 60)
    } else if left >= 3_600_000 {
      time = text("duration.hours", ["h": "\(Int(left / 3_600_000))"])
    } else {
      time = text("duration.minutes", ["m": "\(max(1, Int(left / 60_000)))"])
    }
    if cache.estimate { time = text("cache.about", ["time": time]) }
    return (time, ending)
  }

  /// A cache that expired within the last half hour, whose cost the focus card says once.
  func justExpired(_ cache: IslandCache?) -> Bool {
    guard let cache else { return false }
    let past = now.timeIntervalSince1970 * 1000 - cache.expiresAt
    return past >= 0 && past < 30 * 60_000
  }

  // MARK: Changes from main

  /// Called after every view or change main sent.
  func refresh() {
    now = Date()
    followCard()
    let all = rows
    let live = Set(all.filter { Self.marksUntilSeen($0) }.map(seenKey))
    seen.formIntersection(live)
    collapsed = Self.collapse(all, model: self)
    if let selected, store.rows[selected] == nil { self.selected = nil }
    revision += 1
    if [.hidden, .rest, .collapsed].contains(mode) { setMode(resting) }
    scheduleStuckCheck(all)
    if let waiting = requestPop, !requests.isEmpty {
      waiting.timer.invalidate()
      requestPop = nil
      expand(by: .request)
    }
    settleRequest()
  }

  // MARK: The request on the card

  /// How long a request that came up by itself takes no answer.
  static let holdSeconds: TimeInterval = 0.6

  /// Starts over with what was read when the card is about another request or another text, and
  /// holds its answers when the user did not bring that about.
  private func followCard() {
    let next = requests.first
    defer { onCard = next }
    guard let last = onCard, last.key != next?.key || !last.asks(sameAs: next) else {
      if onCard == nil { forgetReading() }
      return
    }
    forgetReading()
    guard mode == .open, note == nil, !pending.contains(last.key), let next else { return }
    holding = true
    holdTimer?.invalidate()
    holdTimer = Timer.scheduledTimer(withTimeInterval: Self.holdSeconds, repeats: false) {
      [weak self] _ in self?.holding = false
    }
    onAnnounce?(next.title)
  }

  private func forgetReading() {
    reading = Reading()
    if readAll { readAll = false }
    if showsWhole { showsWhole = false }
  }

  /// A part of the first request's text that is on screen now.
  func saw(_ part: ClosedRange<CGFloat>, of height: CGFloat, in request: IslandRequest) {
    guard mode == .open, note == nil, request.whole != nil, requests.first == request else { return }
    reading.saw(part, of: height)
    if readAll != reading.all { readAll = reading.all }
  }

  func showWhole() { showsWhole = true }

  /// Whether an option may be chosen now: none for a moment after the card changed by itself, and
  /// only a denial until all of the text was on screen. An older Kettu offers no allowing of a text
  /// that may not show whole, so without `whole` every option it sent may be chosen.
  func mayAnswer(_ request: IslandRequest, option: IslandOption) -> Bool {
    guard !holding, note == nil, !pending.contains(request.key), requests.first == request else {
      return false
    }
    return request.whole == nil || option.style == "deny" || readAll
  }

  /// An island a request opened closes once nothing is left to answer, unless the pointer is on
  /// it, which keeps it open as a hover would.
  private func settleRequest() {
    guard mode == .open, opener == .request, !asking else { return }
    if pointerInside {
      opener = .hover
    } else {
      collapse()
    }
  }

  /// A call turns stuck with no message from main, so the island looks again when the next one
  /// would, and each minute after that while one is stuck. With nothing running, no timer runs.
  private func scheduleStuckCheck(_ rows: [IslandRow]) {
    stuckTimer?.invalidate()
    let nowMs = now.timeIntervalSince1970 * 1000
    var wait: Double?
    for row in rows where row.status == "running" {
      guard let since = row.toolSince else { continue }
      let due = since + store.stuckAfterMs
      let next =
        due > nowMs ? due - nowMs : 60_000 - (nowMs - due).truncatingRemainder(dividingBy: 60_000)
      wait = min(wait ?? next, next)
    }
    guard let wait else { return }
    stuckTimer = Timer.scheduledTimer(withTimeInterval: max(1, wait / 1000), repeats: false) {
      [weak self] _ in self?.refresh()
    }
  }

  private func seenKey(_ row: IslandRow) -> String {
    // A used-up window is seen once, however many of its agent's sessions it holds back.
    if row.status == "limited", let limit = row.limit {
      return "limit:\(row.agent.id)@\(limit.label)@\(limit.resetsAt ?? 0)"
    }
    return "\(row.key)@\(row.status)@\(row.since ?? 0)"
  }

  /// A turn that ended, failed or done, or a used-up limit, which the user has not seen yet.
  private static func marksUntilSeen(_ row: IslandRow) -> Bool {
    row.status == "failed" || row.status == "unread" || row.status == "limited"
  }

  /// Where the island goes when it is neither grown nor open: collapsed while something needs a
  /// mark, else back into the notch.
  private var resting: Mode { collapsed == nil ? .rest : .collapsed }

  /// The most urgent group decides what the collapsed island shows: waiting, failed, running,
  /// done, limited, and with none of them nil, so the island shrinks into the notch. Failed, done
  /// and limited rows mark it until the user opens the island, or reads a turn in Kettu, so a turn
  /// that ended while a Kettu window was in front, which pops nothing, still shows. The fact beside
  /// the signal: a count past one, the running session's plan, the minutes stuck or the reset.
  private static func collapse(_ rows: [IslandRow], model: IslandModel) -> Collapsed? {
    func agents(_ list: [IslandRow]) -> [IslandAgent] {
      var seen = Set<String>()
      return list.map(\.agent).filter { seen.insert("\($0.harness)/\($0.color ?? "")").inserted }
    }
    func title(_ row: IslandRow?) -> String? {
      row.map { $0.title.isEmpty ? model.text("untitled") : $0.title }
    }
    func counted(_ count: Int) -> Fact? { count > 1 ? .count(count) : nil }
    let waiting = rows.filter { $0.status == "waiting" || $0.status == "sign_in" }
    if !waiting.isEmpty || model.taskRequests > 0 {
      let count = max(model.store.summary.waiting, waiting.count + model.taskRequests)
      // It names what opening it shows: the first request's session, or a task's fox and title.
      let first = model.requests.first
      let lead = first.map { model.row($0.row) } ?? waiting.first
      return Collapsed(
        agents: lead.map { [$0.agent] } ?? [], signal: .waiting, fact: counted(count),
        title: title(lead) ?? first?.task?.title)
    }
    let unseen = rows.filter { marksUntilSeen($0) && !model.seen.contains(model.seenKey($0)) }
    let failed = unseen.filter { $0.status == "failed" }
    if !failed.isEmpty {
      return Collapsed(
        agents: agents(failed), signal: .failed, fact: counted(failed.count),
        title: title(failed.first))
    }
    let running = rows.filter { $0.status == "running" || $0.status == "starting" }
    if !running.isEmpty {
      let moving = running.filter { model.status(of: $0) != "stuck" }
      if moving.isEmpty {
        let longest = running.compactMap(\.toolSince).min()
        let minutes = longest.map { max(1, Int(model.now.timeIntervalSince1970 - $0 / 1000) / 60) }
        return Collapsed(
          agents: agents(running), signal: .stuck,
          fact: minutes.map { .word(model.text("duration.minutes", ["m": "\($0)"])) },
          title: title(running.first))
      }
      let lead = moving[0]
      let signal: Signal =
        lead.status == "starting" ? .running(.think) : .running(TurnDots.Pattern(phase: lead.phase))
      let fact: Fact? =
        lead.plan.map { .plan(done: $0.done, step: $0.step, total: $0.total) } ?? counted(moving.count)
      return Collapsed(agents: agents(moving), signal: signal, fact: fact, title: title(lead))
    }
    let done = unseen.filter { $0.status == "unread" }
    if !done.isEmpty {
      return Collapsed(
        agents: agents(done), signal: .unread, fact: counted(done.count), title: title(done.first))
    }
    let limited = unseen.filter { $0.status == "limited" }
    if !limited.isEmpty {
      let reset = limited.compactMap { $0.limit?.resetsAt }.min()
      return Collapsed(
        agents: agents(limited), signal: .limited, fact: reset.map { .word(model.resetDay($0)) },
        title: title(limited.first))
    }
    return nil
  }

  /// When a limit resets, as short as the collapsed island needs: a time today, else a weekday.
  func resetDay(_ ms: Double) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: store.locale)
    let soon = date.timeIntervalSince(now) < 20 * 3600
    formatter.setLocalizedDateFormatFromTemplate(soon ? "jmm" : "EEE")
    return formatter.string(from: date)
  }

  func pop(_ message: MainMessage) {
    guard let kind = message.kind else { return }
    let item = Pop(
      id: nextPop, row: message.row, kind: kind, title: message.title ?? "",
      body: message.body ?? "", label: message.label, mark: message.mark,
      percent: message.percent, action: message.action)
    nextPop += 1
    onAnnounce?([item.title, item.body].filter { !$0.isEmpty }.joined(separator: ", "))
    // What needs an answer opens the island at its card, without a hint to hover first, and keeps
    // an island the pointer opened open until it is answered.
    if kind == "permission" {
      if mode == .open {
        if opener == .hover { opener = .request }
      } else {
        openForRequest(item)
      }
      return
    }
    if mode == .open { return }
    // A newer pop of the session showing takes its place, as a used-up limit does the failed turn
    // it stopped.
    if mode == .grown, let showing = pop, showing.row != nil, showing.row == item.row {
      pops[0] = item
      pop = item
      holdPop()
      return
    }
    // A newer pop of the same session replaces the one waiting in line.
    pops.removeAll { $0.row != nil && $0.row == item.row && $0.id != pop?.id }
    pops.append(item)
    let rank = [
      "permission": 0, "error": 1, "limit-reached": 1, "routine-paused": 2, "limit-near": 2,
      "turn-ended": 3, "routine-ended": 4, "limit-reset": 4, "update": 5, "update-manual": 5,
    ]
    let showing = pops.first { $0.id == pop?.id }
    let rest = pops.filter { $0.id != pop?.id }.sorted {
      (rank[$0.kind] ?? 5) < (rank[$1.kind] ?? 5)
    }
    pops = (showing.map { [$0] } ?? []) + rest
    queued = max(0, pops.count - 1)
    if mode != .grown { showNextPop() }
  }

  /// Opens at the request once main's view has it; if it never comes, as for a request it could
  /// not read, the pop grows out as any other.
  private func openForRequest(_ item: Pop) {
    if !requests.isEmpty {
      expand(by: .request)
      return
    }
    requestPop?.timer.invalidate()
    let timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in
      guard let self, let waiting = self.requestPop else { return }
      self.requestPop = nil
      self.pops.append(waiting.pop)
      if self.mode != .grown && self.mode != .open { self.showNextPop() }
    }
    requestPop = (item, timer)
  }

  private func showNextPop() {
    popTimer?.invalidate()
    guard let next = pops.first else {
      pop = nil
      queued = 0
      setMode(resting)
      return
    }
    pop = next
    queued = pops.count - 1
    setMode(.grown)
    holdPop()
  }

  /// Starts the shown pop's time; the pointer resting on the island stops it.
  func holdPop(paused: Bool = false) {
    popTimer?.invalidate()
    guard mode == .grown, let pop, !paused else { return }
    // A finished turn says so and goes; an update or a filling limit a little longer; an error
    // or a used-up limit longest.
    let seconds: Double =
      ["turn-ended", "routine-ended", "limit-reset"].contains(pop.kind)
      ? 2 : ["limit-near", "update", "update-manual"].contains(pop.kind) ? 4 : 6
    popTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
      guard let self else { return }
      self.pops.removeFirst()
      self.showNextPop()
    }
  }

  func answered(_ message: MainMessage) {
    guard let id = message.id, let key = answers.removeValue(forKey: id) else { return }
    pending.remove(key)
    switch message.result {
    case "answered":
      show(Note(text: text("answered"), ok: true))
    case "elsewhere":
      show(Note(text: text("answeredElsewhere"), ok: true))
    default:
      show(Note(text: text("answerFailed", ["message": message.message ?? ""]), ok: false))
    }
  }

  private func show(_ next: Note) {
    note = next
    noteTimer?.invalidate()
    noteTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
      self?.note = nil
      self?.settleRequest()
    }
  }

  // MARK: What the user does

  /// Lays the panel out unseen ahead of opening, as when the pointer comes onto the island.
  func prepare() {
    if !measuring { measuring = true }
  }

  func expand(byClick: Bool) {
    expand(by: byClick ? .click : .hover)
  }

  func expand(by cause: Opener) {
    guard mode != .open else {
      if cause == .click {
        opener = .click
        onModeChange?(.open)
      }
      return
    }
    // The panel's height is measured first, so the island grows to it in one move.
    if !measuring {
      measuring = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in
        self?.expand(by: cause)
      }
      return
    }
    opener = cause
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    queued = 0
    // Opening shows every ended turn and used-up limit, so the collapsed island stops pointing at
    // them.
    for row in rows where Self.marksUntilSeen(row) { seen.insert(seenKey(row)) }
    collapsed = Self.collapse(rows, model: self)
    now = Date()
    tick?.invalidate()
    tick = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.now = Date()
    }
    setMode(.open)
    send(.expanded)
  }

  func collapse() {
    tick?.invalidate()
    tick = nil
    opener = .hover
    selected = nil
    measuring = false
    forgetReading()
    guard mode == .open || mode == .grown else { return }
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    setMode(resting)
  }

  /// Shrinks back into the notch, as before the island first showed, when the helper is to quit.
  func leave() {
    tick?.invalidate()
    tick = nil
    popTimer?.invalidate()
    pops.removeAll()
    pop = nil
    measuring = false
    setMode(.hidden)
  }

  func open(row: String?) {
    send(.open(row: row))
    collapse()
  }

  /// A notice's button or row: main restarts into the update or opens the page it is about.
  func act(_ notice: String) {
    send(.notice(notice))
    collapse()
  }

  /// A pop of Kettu's own goes where it is about; a session's opens the island at its list.
  func tapPop() {
    if let action = pop?.action {
      act(action)
    } else {
      expand(byClick: true)
    }
  }

  func open(request: IslandRequest) {
    send(.openRequest(request.key))
    collapse()
  }

  func newSession() {
    send(.newSession)
    collapse()
  }

  func answer(_ request: IslandRequest, option: IslandOption) {
    guard mayAnswer(request, option: option) else { return }
    let id = "a\(nextAnswer)"
    nextAnswer += 1
    answers[id] = request.key
    pending.insert(request.key)
    send(
      .answer(
        id: id, request: request.key, option: option.id, seen: readAll ? request.whole : nil))
  }

  func setPanelHeight(_ height: CGFloat) {
    guard abs(height - panelHeight) > 0.5 else { return }
    panelHeight = height
  }

  /// Moves the keyboard's row up or down through the rows the panel lists.
  func moveSelection(_ step: Int) {
    guard !asking else { return }
    let keys = listRows.map(\.key)
    guard !keys.isEmpty else { return }
    let index = selected.flatMap { keys.firstIndex(of: $0) } ?? (step > 0 ? -1 : keys.count)
    selected = keys[max(0, min(keys.count - 1, index + step))]
  }

  /// The view animates the change itself, keyed to the mode: a `withAnimation` here first flushes
  /// the changes made just before it, such as the pop cleared, and SwiftUI can read the old mode
  /// in that flush and never draw the new one.
  private func setMode(_ next: Mode) {
    guard next != mode else { return }
    onWillModeChange?(next)
    mode = next
    onModeChange?(next)
  }

  /// The hi-fi's springs, critically damped so nothing overshoots, or a short fade when the
  /// system asks for less motion.
  func animation(to: Mode) -> Animation {
    if reduceMotion { return .easeInOut(duration: 0.2) }
    switch to {
    case .open: return .spring(response: 0.3, dampingFraction: 1)
    case .grown: return .spring(response: 0.38, dampingFraction: 1)
    case .collapsed, .rest, .hidden: return .spring(response: 0.3, dampingFraction: 1)
    }
  }
}

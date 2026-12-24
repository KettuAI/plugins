import AppKit
import Darwin
import QuartzCore
import SwiftUI

/// The island's window: borderless, above the menu bar, on every Space and over full-screen apps.
/// It never activates Kettu, and takes the keyboard only while the user opened it with a click.
final class IslandPanel: NSPanel {
  var keyable = false

  override var canBecomeKey: Bool { keyable }
  override var canBecomeMain: Bool { false }

  // The island sits over the menu bar, where AppKit would otherwise push a window down.
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    frameRect
  }
}

/// 将灵动岛锚定在内建挖孔屏（没有时为活动屏幕）顶部并处理指针、点击与键盘交互。
/// 收起与通知态下动态将 NSPanel 紧贴可见胶囊尺寸，仅在展开态扩展至完整大窗，避免常驻超大透明合成层。
final class IslandController {
  private let model: IslandModel
  private let panel: IslandPanel
  /// 灵动岛顶边中点（按当前屏幕缩放倍率对齐后的屏幕坐标）。
  private var top = CGPoint.zero
  /// 当前所在屏幕的像素缩放倍率，用于像素级锁定顶部锚点。
  private var screenScale: CGFloat = 2
  private var monitors: [Any] = []
  private var moveMonitors: [Any] = []
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private var hoverTimer: Timer?
  private var leaveTimer: Timer?
  private var pollTimer: Timer?
  private var inside = false
  /// The pointer's latest place and time, and its speed in points per ms, smoothed.
  private var lastPoint: CGPoint?
  private var lastMove: TimeInterval = 0
  private var speed: Double = 0
  private var hideWork: DispatchWorkItem?
  /// 收起/收窄动画收敛后再将 NSPanel 缩回紧凑尺寸的延迟任务。
  private var shrinkWork: DispatchWorkItem?
  private let floating: Bool
  private let notchScreen: Bool
  private let pillPreview: Bool
  /// 用户在插件设置中指定的挖孔样式偏好（auto / notch / pill）。
  private var stylePreference: IslandStylePreference = .auto

  /// 缓存本机 `hw.model`，避免切屏时重复调用 sysctl。
  private static let hardwareModel: String? = {
    var size = 0
    guard sysctlbyname("hw.model", nil, &size, nil, 0) == 0, size > 1 else { return nil }
    var buffer = [CChar](repeating: 0, count: size)
    guard sysctlbyname("hw.model", &buffer, &size, nil, 0) == 0 else { return nil }
    return String(cString: buffer)
  }()

  /// 鼠标进入屏幕顶部预热区时挂载原生移动监听，离开迟滞带后退回低频坐标轮询，避免全局每像素唤醒。
  private static let warmZoneEnter: CGFloat = 160
  private static let warmZoneExit: CGFloat = 200
  private static let warmPollInterval: TimeInterval = 0.18
  private static let warmPollTolerance: TimeInterval = 0.04

  /// `floating`, `notchScreen`, and `pillPreview` are development switches: draw as on a screen
  /// without a cutout, keep to the screen with a cutout, or preview the floating pill cutout.
  init(
    model: IslandModel,
    floating: Bool = false,
    notchScreen: Bool = false,
    pillPreview: Bool = false
  ) {
    self.model = model
    self.floating = floating
    self.notchScreen = notchScreen
    self.pillPreview = pillPreview
    panel = IslandPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: true)
    panel.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
    panel.collectionBehavior = [
      .canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle,
    ]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.isMovable = false
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = true
    panel.acceptsMouseMovedEvents = true
    panel.becomesKeyOnlyIfNeeded = true
    panel.animationBehavior = .none
    let host = NSHostingView(rootView: IslandRoot(model: model))
    host.sizingOptions = []
    panel.contentView = host

    model.onWillModeChange = { [weak self] next in self?.willModeChange(next) }
    model.onModeChange = { [weak self] mode in self?.modeChanged(mode) }
    model.onLayoutChange = { [weak self] in
      self?.syncPanelFrame(for: nil, anchorChanged: false, allowImmediateShrink: false)
    }
    model.onAnnounce = { [weak self] text in self?.announce(text) }
    place()
    watch()
    syncPointerTracking()
  }

  deinit {
    hoverTimer?.invalidate()
    leaveTimer?.invalidate()
    pollTimer?.invalidate()
    hideWork?.cancel()
    shrinkWork?.cancel()
    for m in moveMonitors { NSEvent.removeMonitor(m) }
    for m in monitors { NSEvent.removeMonitor(m) }
    for (center, token) in observers { center.removeObserver(token) }
  }

  // MARK: Placement

  /// 更新用户设置的挖孔形态偏好并立即刷新当前屏幕的几何与布局。
  func setStyle(_ preference: IslandStylePreference) {
    guard stylePreference != preference else { return }
    stylePreference = preference
    place()
  }

  /// 通过运行期选择器探测 macOS 27+ `NSScreen.touchCapabilities`（兼容旧版 SDK 编译）。
  private static func screenSupportsMultiTouch(_ screen: NSScreen) -> Bool {
    let selector = Selector(("touchCapabilities"))
    guard screen.responds(to: selector),
      let raw = (screen.value(forKey: "touchCapabilities") as? NSNumber)?.uintValue
    else { return false }
    // NSScreenTouchCapabilitiesMultiTouch = 0x1 << 0
    return (raw & 0x1) != 0
  }

  private static func displayID(of screen: NSScreen) -> CGDirectDisplayID? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
  }

  private static func screenIsBuiltIn(_ screen: NSScreen) -> Bool {
    guard let id = displayID(of: screen) else { return false }
    return CGDisplayIsBuiltin(id) != 0
  }

  private static func snapshot(of screen: NSScreen) -> ScreenCutoutSnapshot {
    ScreenCutoutSnapshot(
      frame: screen.frame,
      visibleFrame: screen.visibleFrame,
      safeAreaTop: screen.safeAreaInsets.top,
      auxiliaryTopLeft: screen.auxiliaryTopLeftArea,
      auxiliaryTopRight: screen.auxiliaryTopRightArea,
      hasMultiTouch: screenSupportsMultiTouch(screen),
      isBuiltIn: screenIsBuiltIn(screen),
      hardwareModel: hardwareModel)
  }

  /// The built-in screen with a cutout while it is on; without one, the screen with the menu bar,
  /// or the one in use when every display has a menu bar.
  private func screen() -> (screen: NSScreen, snapshot: ScreenCutoutSnapshot)? {
    let screens = NSScreen.screens
    let snapshots = screens.map(Self.snapshot(of:))
    if notchScreen, let notched = snapshots.firstIndex(where: { $0.safeAreaTop > 0 }) {
      return (screens[notched], snapshots[notched])
    }
    var active: Int?
    if NSScreen.screensHaveSeparateSpaces, let main = NSScreen.main {
      let id = Self.displayID(of: main)
      active = screens.firstIndex { Self.displayID(of: $0) == id }
    }
    guard let index = IslandScreenChoice.index(in: snapshots, active: active) else { return nil }
    return (screens[index], snapshots[index])
  }

  func place(for modeOverride: Mode? = nil) {
    guard let (screen, snapshot) = screen() else { return }
    let nextScale = max(screen.backingScaleFactor, 1)
    let resolved = IslandGeometry.resolve(
      screen: snapshot,
      preference: stylePreference,
      floatingPreview: floating,
      pillPreview: pillPreview)
    let g = resolved.geometry
    let rawTop = resolved.anchorTop
    let nextTop = IslandPanelLayout.alignedAnchor(rawTop, backingScale: nextScale)
    let anchorChanged =
      abs(nextTop.x - top.x) > 0.01
      || abs(nextTop.y - top.y) > 0.01
      || abs(nextScale - screenScale) > 0.01
    let geometryChanged = model.geometry != g
    top = nextTop
    screenScale = nextScale
    if geometryChanged { model.geometry = g }
    let activeMode = modeOverride ?? model.mode
    syncPanelFrame(
      for: activeMode,
      anchorChanged: anchorChanged || geometryChanged,
      allowImmediateShrink: anchorChanged || geometryChanged || !panel.isVisible)
    // 切换屏幕或形态后，若处于静息可达态且窗口此前已隐藏，需重新挂回以便悬停预测量；反之则移出窗口列表。
    if modeOverride == nil {
      if isReachable(), !panel.isVisible {
        panel.orderFrontRegardless()
      } else if !isReachable(), panel.isVisible, model.mode == .rest {
        panel.orderOut(nil)
      }
    }
    syncPointerTracking()
  }

  /// 计算指定模式下的目标窗口帧：增大维度同步即刻扩展，缩小维度等待动画完全静止后再缩回。
  private func syncPanelFrame(
    for modeOverride: Mode?,
    anchorChanged: Bool,
    allowImmediateShrink: Bool
  ) {
    let activeMode = modeOverride ?? model.mode
    let targetSize = IslandPanelLayout.targetSize(
      mode: activeMode,
      geometry: model.geometry,
      contentSize: model.frameSize(for: activeMode))
    let targetFrame = IslandPanelLayout.panelFrame(
      anchorTop: top,
      targetSize: targetSize,
      backingScale: screenScale)
    let plan = IslandPanelLayout.planTransition(
      current: panel.frame,
      target: targetFrame,
      anchorTop: top,
      backingScale: screenScale,
      anchorChanged: anchorChanged,
      allowImmediateShrink: allowImmediateShrink)

    shrinkWork?.cancel()
    shrinkWork = nil

    if let immediate = plan.immediate {
      applyPanelFrame(immediate)
    }
    if plan.deferred != nil {
      schedulePanelShrink()
    }
  }

  /// 延迟到当前过渡动画收尾后，再按实时模式与内容尺寸将 NSPanel 精确缩回紧凑矩形。
  private func schedulePanelShrink() {
    shrinkWork?.cancel()
    let delay = IslandPanelLayout.shrinkDelay(reduceMotion: model.reduceMotion)
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.shrinkWork = nil
      // 若期间重新切回展开态，保持大窗不收缩。
      guard self.model.mode != .open else { return }
      self.syncPanelFrame(for: self.model.mode, anchorChanged: false, allowImmediateShrink: true)
    }
    shrinkWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  /// 在单次无隐式动画的 CoreAnimation 事务中更新窗口尺寸，并同步刷新子视图布局与 hover 跟踪区域。
  private func applyPanelFrame(_ frame: NSRect) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    panel.setFrame(frame, display: true, animate: false)
    panel.contentView?.layoutSubtreeIfNeeded()
    panel.contentView?.updateTrackingAreas()
    CATransaction.commit()
  }

  private func watch() {
    let center = NotificationCenter.default
    let workspace = NSWorkspace.shared.notificationCenter
    observers.append(
      (
        center,
        center.addObserver(
          forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.place() }
      ))
    // With a menu bar on every display, the one in use changes with the active app and Space.
    // Waking checks again, for a display that came or went during sleep.
    for name in [
      NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didActivateApplicationNotification,
      NSWorkspace.screensDidWakeNotification,
    ] {
      observers.append(
        (
          workspace,
          workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.model.mode != .open else { return }
            self.place()
          }
        ))
    }
    observers.append(
      (
        workspace,
        workspace.addObserver(
          forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil,
          queue: .main
        ) { [weak self] _ in
          self?.model.reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        }
      ))

    // 点击与按键监听事件频率极低，常驻注册；高频鼠标移动监听按需在顶部预热区或展开态挂载。
    if let m = NSEvent.addGlobalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown],
      handler: { [weak self] event in
        guard let self else { return }
        if self.model.mode == .open {
          self.model.collapse()
        } else if self.model.mode == .rest, self.inside, event.type == .leftMouseDown {
          // The island in the notch lets clicks through, so a click on the notch comes here.
          self.model.expand(byClick: true)
        }
      })
    {
      monitors.append(m)
    }
    if let m = NSEvent.addLocalMonitorForEvents(
      matching: .keyDown,
      handler: { [weak self] event in
        guard let self, self.panel.isKeyWindow else { return event }
        return self.key(event) ? nil : event
      })
    {
      monitors.append(m)
    }
  }

  // MARK: Pointer and keys

  private func isReachable() -> Bool {
    model.mode != .hidden && (model.mode != .rest || model.geometry.hasPhysicalCutout)
  }

  private func inWarmZone(_ point: CGPoint, margin: CGFloat) -> Bool {
    IslandPanelLayout.inWarmZone(point, anchorTop: top, geometry: model.geometry, margin: margin)
  }

  private func mountMoveMonitors() {
    guard moveMonitors.isEmpty else { return }
    let moves: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]
    if let m = NSEvent.addGlobalMonitorForEvents(
      matching: moves,
      handler: { [weak self] _ in
        self?.pointerMoved()
      })
    {
      moveMonitors.append(m)
    }
    if let m = NSEvent.addLocalMonitorForEvents(
      matching: moves,
      handler: { [weak self] event in
        self?.pointerMoved()
        return event
      })
    {
      moveMonitors.append(m)
    }
  }

  private func unmountMoveMonitors() {
    guard !moveMonitors.isEmpty else { return }
    for m in moveMonitors { NSEvent.removeMonitor(m) }
    moveMonitors.removeAll()
    lastPoint = nil
    speed = 0
  }

  private func startWarmPoll() {
    guard pollTimer == nil else { return }
    let timer = Timer(
      timeInterval: Self.warmPollInterval,
      repeats: true,
      block: { [weak self] _ in
        self?.pollWarmZone()
      })
    timer.tolerance = Self.warmPollTolerance
    RunLoop.main.add(timer, forMode: .common)
    pollTimer = timer
  }

  private func stopWarmPoll() {
    pollTimer?.invalidate()
    pollTimer = nil
  }

  private func pollWarmZone() {
    guard isReachable() else {
      stopWarmPoll()
      unmountMoveMonitors()
      return
    }
    let point = NSEvent.mouseLocation
    if inWarmZone(point, margin: Self.warmZoneEnter) {
      stopWarmPoll()
      mountMoveMonitors()
      pointerMoved(at: point)
    }
  }

  /// 根据当前岛状态与指针区域动态切换监听策略：不可达时全休眠，远离顶部时退回低频轮询。
  private func syncPointerTracking(at point: CGPoint? = nil) {
    guard isReachable() else {
      stopWarmPoll()
      unmountMoveMonitors()
      return
    }
    if model.mode == .open || inside {
      stopWarmPoll()
      mountMoveMonitors()
      return
    }
    let current = point ?? NSEvent.mouseLocation
    if moveMonitors.isEmpty {
      if inWarmZone(current, margin: Self.warmZoneEnter) {
        stopWarmPoll()
        mountMoveMonitors()
      } else {
        startWarmPoll()
      }
    } else if !inWarmZone(current, margin: Self.warmZoneExit) {
      unmountMoveMonitors()
      startWarmPoll()
    }
  }

  private func islandRect() -> NSRect {
    IslandPanelLayout.islandRect(
      anchorTop: top, geometry: model.geometry, contentSize: model.frameSize())
  }

  private func pointerMoved(at givenPoint: CGPoint? = nil) {
    let point = givenPoint ?? NSEvent.mouseLocation
    let reachable = isReachable()
    let rect = reachable ? islandRect().insetBy(dx: -1, dy: -1) : .zero
    let over = reachable && rect.contains(point)
    if over || inside || inWarmZone(point, margin: Self.warmZoneEnter) {
      let time = ProcessInfo.processInfo.systemUptime
      if let last = lastPoint, time > lastMove {
        let now = hypot(point.x - last.x, point.y - last.y) / ((time - lastMove) * 1000)
        speed = 0.6 * now + 0.4 * speed
      }
      lastPoint = point
      lastMove = time
    }
    let catches = over && model.mode != .rest
    if panel.ignoresMouseEvents == catches { panel.ignoresMouseEvents = !catches }
    model.pointerInside = over
    if over != inside {
      inside = over
      if over { entered() } else { left() }
    }
    syncPointerTracking(at: point)
  }

  /// The pointer rests on the island for 120 ms and moves slower than 1.2 pt per ms before it
  /// opens, so passing over it on the way to the menu bar opens nothing.
  private static let dwell: TimeInterval = 0.12
  private static let slow = 1.2
  /// How long the pointer may be off an island it opened before it closes.
  private static let grace: TimeInterval = 0.4

  private func entered() {
    leaveTimer?.invalidate()
    guard [.rest, .collapsed, .grown].contains(model.mode) else { return }
    model.holdPop(paused: true)
    // Laid out now, so the island opens straight to the panel's height.
    model.prepare()
    armHover(after: Self.dwell)
  }

  private func armHover(after seconds: TimeInterval) {
    hoverTimer?.invalidate()
    hoverTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) {
      [weak self] _ in
      guard let self, self.inside else { return }
      let still = ProcessInfo.processInfo.systemUptime - self.lastMove > 0.05
      if still || self.speed < Self.slow {
        self.model.expand(byClick: false)
      } else {
        self.armHover(after: 0.04)
      }
    }
  }

  private func left() {
    hoverTimer?.invalidate()
    if model.mode == .grown { model.holdPop() }
    if model.mode == .collapsed || model.mode == .rest { model.measuring = false }
    // An island a request opened stays until it is answered or dismissed with a click elsewhere.
    if model.mode == .open && model.opener == .hover {
      leaveTimer = Timer.scheduledTimer(withTimeInterval: Self.grace, repeats: false) {
        [weak self] _ in self?.model.collapse()
      }
    }
  }

  /// The keys of an island opened by a click: Esc closes it, the arrows move through the rows,
  /// Return opens one, and a digit answers the request on top with that option.
  private func key(_ event: NSEvent) -> Bool {
    switch event.keyCode {
    case 53:
      model.collapse()
      return true
    case 125:
      model.moveSelection(1)
      return true
    case 126:
      model.moveSelection(-1)
      return true
    case 36, 76:
      if let row = model.selected {
        model.open(row: row)
        return true
      }
      if let request = model.requests.first {
        model.open(request: request)
        return true
      }
      return false
    default:
      guard !event.modifierFlags.contains(.command),
        let digit = event.charactersIgnoringModifiers.flatMap(Int.init), (1...9).contains(digit),
        let request = model.requests.first, digit <= request.options.count
      else { return false }
      model.answer(request, option: request.options[digit - 1])
      return true
    }
  }

  /// Moves an opened text most of a page on, for the development switch `drive`.
  func scrollText() {
    func find(_ view: NSView?) -> WholeTextScrollView? {
      (view as? WholeTextScrollView) ?? view?.subviews.lazy.compactMap(find).first
    }
    guard let text = find(panel.contentView), let document = text.documentView else { return }
    let page = text.contentView.bounds.height
    let y = min(text.contentView.bounds.minY + page * 0.8, document.frame.height - page)
    text.contentView.scroll(to: NSPoint(x: 0, y: max(0, y)))
    text.reflectScrolledClipView(text.contentView)
  }

  // MARK: Showing

  /// 模式切换前优先扩展窗口（如进入 .grown 或 .open），保证动画首帧就有充足画布而不被裁切。
  private func willModeChange(_ next: Mode) {
    hideWork?.cancel()
    shrinkWork?.cancel()
    shrinkWork = nil
    guard next != .hidden else { return }
    if !panel.isVisible {
      place(for: next)
    } else {
      syncPanelFrame(for: next, anchorChanged: false, allowImmediateShrink: false)
    }
  }

  private func modeChanged(_ mode: Mode) {
    // 窗口初始化完成后才会收到主进程 hello 带来的本地化文案。
    panel.setAccessibilityLabel(model.text("label"))
    hideWork?.cancel()
    let shouldOrderOut = mode == .hidden || (mode == .rest && !isReachable())
    if shouldOrderOut {
      // 收起淡出完成后将窗口移出窗口列表，彻底释放 WindowServer 合成开销。
      let delay = IslandPanelLayout.shrinkDelay(reduceMotion: model.reduceMotion)
      let work = DispatchWorkItem { [weak self] in
        guard let self else { return }
        let stillOffscreen =
          self.model.mode == .hidden || (self.model.mode == .rest && !self.isReachable())
        guard stillOffscreen else { return }
        self.shrinkWork?.cancel()
        self.shrinkWork = nil
        self.panel.orderOut(nil)
      }
      hideWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    } else if !panel.isVisible {
      place(for: mode)
      panel.orderFrontRegardless()
    }
    if mode == .open && model.openedByClick {
      panel.keyable = true
      panel.makeKey()
    } else if mode != .open {
      panel.keyable = false
      if panel.isKeyWindow { panel.resignKey() }
    }
    if !shouldOrderOut {
      syncPanelFrame(for: mode, anchorChanged: false, allowImmediateShrink: false)
    }
    pointerMoved()
  }

  private func announce(_ text: String) {
    guard !text.isEmpty else { return }
    NSAccessibility.post(
      element: panel, notification: .announcementRequested,
      userInfo: [
        .announcement: text,
        .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
  }
}

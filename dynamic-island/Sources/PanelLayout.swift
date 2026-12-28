import Foundation

/// 灵动岛原生 NSPanel 的动态窗口尺寸、顶部像素对齐锚点与扩缩过渡规划（纯逻辑，便于独立单测）。
enum IslandPanelLayout {
  /// 贴顶形态收起与通知态左右安全边距：覆盖顶部凹肩（7pt）以及抗锯齿和 1pt 鼠标命中容差。
  static let compactHorizontalMargin: CGFloat = Metrics.shoulder + 2
  /// 药丸屏悬空形态收起与通知态左右安全边距：无凹肩，覆盖 0.5pt 描边、抗锯齿与 1pt 鼠标命中容差。
  static let pillCompactHorizontalMargin: CGFloat = Metrics.pillCompactHorizontalMargin
  /// 收起与通知态底部安全边距：覆盖底部圆角抗锯齿与 1pt 鼠标命中容差。
  static let compactBottomMargin: CGFloat = 4
  /// 展开态水平边距：覆盖阴影的完整扩散，使其在窗口边缘之前淡出。
  static let openHorizontalMargin: CGFloat = Metrics.openShadowReach
  /// 展开态底部边距：阴影完整扩散再加向下偏移。
  static let openBottomMargin: CGFloat = Metrics.openShadowReach + Metrics.openShadowOffset

  /// 根据挖孔形态返回收起与通知态所需的水平安全边距。
  static func compactHorizontalMargin(for geometry: IslandGeometry) -> CGFloat {
    geometry.hasShoulders ? compactHorizontalMargin : pillCompactHorizontalMargin
  }

  /// 窗口收缩过渡计划：增大维度立刻扩展，缩小维度待弹簧动画收敛后再延时缩回。
  struct FramePlan: Equatable {
    /// 需要立即提交给 NSPanel 的新 frame（nil 表示当前尺寸已足够）。
    let immediate: NSRect?
    /// 动画收尾后需要缩回的目标 frame（nil 表示无需延迟缩窗）。
    let deferred: NSRect?
  }

  /// 收起/收窄后等待 SwiftUI 弹簧或降动效淡出完全静止的延时（秒）。
  static func shrinkDelay(reduceMotion: Bool) -> TimeInterval {
    reduceMotion ? 0.28 : 0.6
  }

  /// 按当前屏幕缩放倍率对齐顶边中点，确保窗口帧与指针命中区域共用完全一致的物理像素锚点。
  static func alignedAnchor(_ top: CGPoint, backingScale: CGFloat) -> CGPoint {
    let scale = max(backingScale, 1)
    return CGPoint(
      x: (top.x * scale).rounded() / scale,
      y: (top.y * scale).rounded() / scale)
  }

  /// 计算指定模式下 NSPanel 所需最小尺寸：
  /// - 窗口顶边始终锚定在屏幕最顶边 `anchorTop.y`，药丸屏的 `topInset` 留白位于窗口顶部内部，
  ///   保证展开态向上扩散的阴影与悬停容差不被裁切且跨模式零跳动；
  /// - 收起/通知态紧贴可见胶囊，仅展开态使用完整大尺寸。
  static func targetSize(mode: Mode, geometry: IslandGeometry, contentSize: CGSize) -> CGSize {
    switch mode {
    case .open:
      let cutoutWidth = geometry.hasPhysicalCutout ? geometry.cutoutWidth : 0
      let width =
        max(Metrics.openWidth, cutoutWidth + Metrics.openWings, Metrics.grownWidth)
        + 2 * openHorizontalMargin
      let height = geometry.topInset + geometry.maxHeight + openBottomMargin
      return CGSize(width: width, height: height)
    case .grown, .collapsed, .rest, .hidden:
      let hMargin = compactHorizontalMargin(for: geometry)
      let width = max(contentSize.width, 1) + 2 * hMargin
      let height = geometry.topInset + max(contentSize.height, geometry.bandHeight) + compactBottomMargin
      return CGSize(width: width, height: height)
    }
  }

  /// 计算可见灵动岛（或静息态物理挖孔唤醒区）在屏幕坐标系中的精确包围矩形（与视觉轮廓严格一致）。
  static func islandRect(
    anchorTop: CGPoint,
    geometry: IslandGeometry,
    contentSize: CGSize
  ) -> NSRect {
    NSRect(
      x: anchorTop.x - contentSize.width / 2,
      y: anchorTop.y - geometry.topInset - contentSize.height,
      width: contentSize.width,
      height: contentSize.height)
  }

  /// 计算静息态（`.rest`）下的顶边悬停唤醒热区：
  /// - 带物理挖孔的内建屏命中物理挖孔区域；
  /// - 无物理挖孔的外接屏在顶边居中保留 160pt 宽悬停唤醒带（有菜单栏时匹配菜单栏高度，无菜单栏时仅占最顶边 8pt 防误触窗口标签栏）。
  static func restHitRect(
    anchorTop: CGPoint,
    geometry: IslandGeometry,
    menuBarHeight: CGFloat
  ) -> NSRect {
    if geometry.hasPhysicalCutout {
      return islandRect(
        anchorTop: anchorTop,
        geometry: geometry,
        contentSize: CGSize(width: geometry.cutoutWidth, height: geometry.bandHeight))
    }
    let height: CGFloat = menuBarHeight > 0 ? min(menuBarHeight, geometry.bandHeight) : 8
    return NSRect(
      x: anchorTop.x - Metrics.plainMiddle / 2,
      y: anchorTop.y - height,
      width: Metrics.plainMiddle,
      height: height)
  }

  /// 判断指针是否位于顶部预热区（包含药丸屏顶部悬空间隙偏移，并限定在当前屏幕水平与顶边范围内，避免上下/左右双屏误触发）。
  static func inWarmZone(
    _ point: CGPoint,
    anchorTop: CGPoint,
    geometry: IslandGeometry,
    margin: CGFloat,
    screenFrame: CGRect? = nil
  ) -> Bool {
    guard point.y >= anchorTop.y - geometry.topInset - margin else { return false }
    if let screenFrame {
      guard point.y <= screenFrame.maxY + 2 else { return false }
      guard point.x >= screenFrame.minX - margin && point.x <= screenFrame.maxX + margin else {
        return false
      }
    }
    return true
  }

  /// 围绕屏幕顶部锚点生成 NSPanel 的屏幕坐标矩形。
  /// 宽度始终向上取整为偶数整点，确保 `width / 2` 为精确整数，使各模式缩放时胶囊水平中点与顶边像素级零跳动。
  static func panelFrame(anchorTop: CGPoint, targetSize: CGSize, backingScale: CGFloat) -> NSRect {
    let anchor = alignedAnchor(anchorTop, backingScale: backingScale)
    let evenWidth = ceil(max(targetSize.width, 2) / 2) * 2
    let alignedHeight = ceil(max(targetSize.height, 1))
    return NSRect(
      x: anchor.x - evenWidth / 2,
      y: anchor.y - alignedHeight,
      width: evenWidth,
      height: alignedHeight)
  }

  /// 根据当前 frame 与目标 frame 规划过渡策略：
  /// - 切换屏幕/锚点变化/不可见窗口直接一步到位；
  /// - 同锚点内若任意维度扩大，立刻扩到包住新旧两者的联合包络，避免裁切展开动画；
  /// - 同锚点内若有维度缩小，延后到动画收敛后再缩回紧凑尺寸。
  static func planTransition(
    current: NSRect,
    target: NSRect,
    anchorTop: CGPoint,
    backingScale: CGFloat,
    anchorChanged: Bool,
    allowImmediateShrink: Bool
  ) -> FramePlan {
    if current.isEmpty || anchorChanged || allowImmediateShrink {
      return FramePlan(immediate: framesEqual(current, target) ? nil : target, deferred: nil)
    }

    let eps: CGFloat = 0.01
    let needsGrowWidth = target.width > current.width + eps
    let needsGrowHeight = target.height > current.height + eps
    let needsShrinkWidth = target.width < current.width - eps
    let needsShrinkHeight = target.height < current.height - eps

    if needsGrowWidth || needsGrowHeight {
      let envelopeSize = CGSize(
        width: max(current.width, target.width),
        height: max(current.height, target.height))
      let envelopeFrame = panelFrame(
        anchorTop: anchorTop, targetSize: envelopeSize, backingScale: backingScale)
      return FramePlan(
        immediate: framesEqual(current, envelopeFrame) ? nil : envelopeFrame,
        deferred: (needsShrinkWidth || needsShrinkHeight) ? target : nil)
    }

    if needsShrinkWidth || needsShrinkHeight {
      return FramePlan(immediate: nil, deferred: target)
    }

    return FramePlan(immediate: framesEqual(current, target) ? nil : target, deferred: nil)
  }

  private static func framesEqual(_ lhs: NSRect, _ rhs: NSRect) -> Bool {
    let eps: CGFloat = 0.01
    return abs(lhs.origin.x - rhs.origin.x) <= eps
      && abs(lhs.origin.y - rhs.origin.y) <= eps
      && abs(lhs.size.width - rhs.size.width) <= eps
      && abs(lhs.size.height - rhs.size.height) <= eps
  }
}

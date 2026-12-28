import AppKit
import Foundation
import QuartzCore
import SwiftUI

// 测试桩：替代 build.mjs 在打包阶段由 generate.mjs 生成的图标与色板常量，避免依赖 Electron 与渲染层编译。
let markSVG: [String: String] = [:]
let markPNG: [String: String] = [:]
let agentDotHex: [String: String] = [:]
let tokenHex: [String: String] = [
  "attention-dot": "#f5a623",
  "attention": "#f5a623",
  "danger": "#f87171",
  "success": "#3ec27a",
  "warning": "#fbbf24",
  "usage-red": "#f87171",
  "usage-green": "#3ec27a",
  "send": "#f2581b",
  "shell-accent": "#4f8eff",
  "merged": "#a855f7",
]
let brandFoxPNG = ""

@main
struct IslandTestRunner {
  private static var passed = 0
  private static var failed = 0

  static func expect(
    _ condition: @autoclosure () -> Bool, _ message: String, line: Int = #line
  ) {
    if condition() {
      passed += 1
    } else {
      failed += 1
      fputs("FAIL [line \(line)]: \(message)\n", stderr)
    }
  }

  private static func expectApprox(
    _ a: CGFloat, _ b: CGFloat, tol: CGFloat = 1e-6, _ message: String, line: Int = #line
  ) {
    expect(abs(a - b) <= tol, "\(message) (got \(a), expected \(b))", line: line)
  }

  static func main() {
    testCompactAndOpenSizing()
    testTopAnchorPixelAlignment()
    testHitAreaAndShoulderContainment()
    testTransitionPlan()
    testModelHookOrdering()
    testSignalAnimationFrameRateAndReduceMotion()
    testCompactWindowPremeasurement()
    testLimitNoticeMeterAndTrailingToneDecoding()
    testCutoutDetectionAndResolution()
    testPillBandReachesMenuBar()
    testScreenChoice()
    testPillSizingTopInsetAndShadowMargins()
    testOpenShadowFadesInsideWindow()
    testPillHitAreaWarmZoneAndTransitions()
    testPillShapeAndStyleProtocol()
    testPopLabel()
    testWholeText()

    if failed > 0 {
      fputs("kettu-island tests failed: \(failed) failed, \(passed) passed\n", stderr)
      exit(1)
    }
    print("kettu-island tests passed: \(passed) assertions")
  }

  /// 1. 验证收起与通知态紧贴胶囊尺寸，面积显著收敛，展开态保留完整阴影边距。
  private static func testCompactAndOpenSizing() {
    let plain4K = IslandGeometry(
      cutout: .none, cutoutWidth: 0, bandHeight: 32, topInset: 0, maxHeight: 1008)
    let model = IslandModel(store: Store(), send: { _ in })
    model.geometry = plain4K
    model.setPart("left", 16.5)
    model.setPart("right", 28)

    let collapsedContent = model.frameSize(for: .collapsed)
    let collapsedSize = IslandPanelLayout.targetSize(
      mode: .collapsed, geometry: plain4K, contentSize: collapsedContent)
    let grownContent = model.frameSize(for: .grown)
    let grownSize = IslandPanelLayout.targetSize(
      mode: .grown, geometry: plain4K, contentSize: grownContent)
    let openSize = IslandPanelLayout.targetSize(
      mode: .open, geometry: plain4K, contentSize: model.frameSize(for: .open))

    expectApprox(
      collapsedSize.width, collapsedContent.width + 2 * IslandPanelLayout.compactHorizontalMargin,
      "收起态窗口宽度应紧贴胶囊与凹肩边距")
    expectApprox(
      collapsedSize.height, collapsedContent.height + IslandPanelLayout.compactBottomMargin,
      "收起态窗口高度应紧贴胶囊高度")
    expect(collapsedSize.height <= 40, "收起态窗口高度不应超过 40pt（实际 \(collapsedSize.height)）")

    let openArea = openSize.width * openSize.height
    let collapsedArea = collapsedSize.width * collapsedSize.height
    expect(
      openArea / collapsedArea > 40,
      "收起态面积相对展开态应缩小 40 倍以上（实际 \(openArea / collapsedArea)x）")

    expectApprox(
      grownSize.width, grownContent.width + 2 * IslandPanelLayout.compactHorizontalMargin,
      "通知态窗口宽度应紧贴通知胶囊")
    expectApprox(
      grownSize.height, grownContent.height + IslandPanelLayout.compactBottomMargin,
      "通知态窗口高度应紧贴通知胶囊")
    expect(openArea / (grownSize.width * grownSize.height) > 12, "通知态面积应远小于展开态")

    expectApprox(openSize.width, Metrics.openWidth + 2 * IslandPanelLayout.openHorizontalMargin, "展开态宽度应保留阴影边距")
    expectApprox(
      openSize.height, plain4K.maxHeight + IslandPanelLayout.openBottomMargin, "展开态高度应保留最大面板与阴影边距")
  }

  /// 2. 验证顶部锚点像素级对齐：跨模式、奇偶宽、多屏负坐标、1x/2x 缩放均零跳动。
  private static func testTopAnchorPixelAlignment() {
    let anchors: [(CGPoint, CGFloat)] = [
      (CGPoint(x: 1280, y: 1440), 2.0),       // 4K 2x 主屏
      (CGPoint(x: 756.5, y: 982), 2.0),       // 半点物理像素对齐刘海中心
      (CGPoint(x: -960, y: 1080), 1.0),       // 左侧 1x 副屏负 X 坐标
      (CGPoint(x: 1920.3, y: 1200.4), 1.0),   // 1x 屏小数坐标归一化
    ]
    let widths: [CGFloat] = [213.3, 257.5, 275, 299.1, 398, 488]
    let heights: [CGFloat] = [36, 36.2, 80, 1036]

    for (rawAnchor, scale) in anchors {
      let expectedAnchor = IslandPanelLayout.alignedAnchor(rawAnchor, backingScale: scale)
      var baselineMidX: CGFloat?
      var baselineMaxY: CGFloat?
      for w in widths {
        for h in heights {
          let rect = IslandPanelLayout.panelFrame(
            anchorTop: rawAnchor, targetSize: CGSize(width: w, height: h), backingScale: scale)
          expect(Int(rect.width) % 2 == 0, "窗口宽度必须为偶数整点（got \(rect.width)）")
          expect(rect.width >= w, "窗口宽度不能小于目标宽")
          expect(rect.height >= h, "窗口高度不能小于目标高")
          expectApprox(rect.midX, expectedAnchor.x, "所有尺寸下窗口水平中点必须精确锁定锚点 X")
          expectApprox(rect.maxY, expectedAnchor.y, "所有尺寸下窗口顶边必须精确锁定锚点 Y")
          if let mx = baselineMidX {
            expectApprox(rect.midX, mx, "不同模式之间切换时胶囊水平中点必须零跳动")
          } else {
            baselineMidX = rect.midX
          }
          if let my = baselineMaxY {
            expectApprox(rect.maxY, my, "不同模式之间切换时胶囊顶边必须零跳动")
          } else {
            baselineMaxY = rect.maxY
          }
        }
      }
    }
  }

  /// 3. 验证紧凑窗口严格包裹 1pt 指针命中扩展区域与左右 7pt 凹肩。
  private static func testHitAreaAndShoulderContainment() {
    let notch = IslandGeometry(
      cutout: .notch, cutoutWidth: 196, bandHeight: 37, topInset: 0, maxHeight: 687)
    let anchor = CGPoint(x: 756, y: 982)
    let contentSize = CGSize(width: 267.5, height: notch.bandHeight)
    let targetSize = IslandPanelLayout.targetSize(
      mode: .collapsed, geometry: notch, contentSize: contentSize)
    let panelRect = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: targetSize, backingScale: 2)
    let hitRect = IslandPanelLayout.islandRect(
      anchorTop: anchor, geometry: notch, contentSize: contentSize
    ).insetBy(dx: -1, dy: -1)
    let clampedHitRect = NSRect(
      x: hitRect.minX,
      y: hitRect.minY,
      width: hitRect.width,
      height: min(hitRect.maxY, anchor.y) - hitRect.minY)
    expect(panelRect.contains(clampedHitRect), "收起态窗口必须完整包裹屏幕内的指针命中热区")
    expect(
      panelRect.minX <= anchor.x - contentSize.width / 2 - Metrics.shoulder,
      "收起态窗口左边界必须完整容纳 7pt 凹肩")
    expect(
      panelRect.maxX >= anchor.x + contentSize.width / 2 + Metrics.shoulder,
      "收起态窗口右边界必须完整容纳 7pt 凹肩")
  }

  /// 4. 验证扩缩过渡状态机：扩立即、缩延时、交叉维度联合包络、切屏与冷启动一步到位。
  private static func testTransitionPlan() {
    let anchor = CGPoint(x: 1280, y: 1440)
    let collapsed = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: CGSize(width: 276, height: 36), backingScale: 2)
    let grown = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: CGSize(width: 398, height: 80), backingScale: 2)
    let open = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: CGSize(width: 488, height: 1036), backingScale: 2)

    let expandPlan = IslandPanelLayout.planTransition(
      current: collapsed, target: open, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    expect(expandPlan.immediate == open, "收起切展开必须同步立刻扩窗")
    expect(expandPlan.deferred == nil, "收起切展开不应安排延迟缩窗")

    let collapsePlan = IslandPanelLayout.planTransition(
      current: open, target: collapsed, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    expect(collapsePlan.immediate == nil, "展开切收起时动画未完不得立刻缩窗")
    expect(collapsePlan.deferred == collapsed, "展开切收起应安排延迟缩窗至紧凑尺寸")

    let wideCollapsed = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: CGSize(width: 420, height: 36), backingScale: 2)
    let crossPlan = IslandPanelLayout.planTransition(
      current: grown, target: wideCollapsed, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    let expectedEnvelope = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: CGSize(width: 420, height: 80), backingScale: 2)
    expect(crossPlan.immediate == expectedEnvelope, "宽增高减过渡应先立刻扩到联合包络避免裁切")
    expect(crossPlan.deferred == wideCollapsed, "宽增高减过渡应在动画收敛后缩回目标高度")

    let otherAnchor = CGPoint(x: 756, y: 982)
    let otherCollapsed = IslandPanelLayout.panelFrame(
      anchorTop: otherAnchor, targetSize: CGSize(width: 276, height: 36), backingScale: 2)
    let moveScreenPlan = IslandPanelLayout.planTransition(
      current: open, target: otherCollapsed, anchorTop: otherAnchor, backingScale: 2,
      anchorChanged: true, allowImmediateShrink: false)
    expect(moveScreenPlan.immediate == otherCollapsed, "屏幕或锚点变更时必须立即迁移窗口")
    expect(moveScreenPlan.deferred == nil, "屏幕迁移后不应残留旧延迟缩窗")

    let coldPlan = IslandPanelLayout.planTransition(
      current: .zero, target: collapsed, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    expect(coldPlan.immediate == collapsed, "首次创建窗口应直接按当前模式紧贴尺寸设置")
    expect(coldPlan.deferred == nil, "首次创建窗口不应安排延迟缩窗")

    expect(
      IslandPanelLayout.shrinkDelay(reduceMotion: true)
        < IslandPanelLayout.shrinkDelay(reduceMotion: false),
      "降动效时的缩窗延时应短于默认弹簧动画延时")
  }

  /// 5. 验证 Model 回调时序：onWillModeChange 必须在 mode 更新前同步触发。
  private static func testModelHookOrdering() {
    let model = IslandModel(store: Store(), send: { _ in })
    var events: [String] = []
    model.onWillModeChange = { next in
      events.append("will:\(next):current=\(model.mode)")
    }
    model.onModeChange = { next in
      events.append("did:\(next):current=\(model.mode)")
    }
    model.prepare()
    model.expand(by: .click)
    expect(
      events == ["will:open:current=hidden", "did:open:current=open"],
      "onWillModeChange 必须在 mode 更新前同步触发，保证先扩窗再进入展开态（实际 \(events)）")

    var layoutCallbacks = 0
    model.onLayoutChange = { layoutCallbacks += 1 }
    model.setPart("left", 24)
    model.setPart("left", 24.1)
    model.setPart("right", 38)
    expect(layoutCallbacks == 2, "左右翼宽度有效变化时应触发 onLayoutChange（实际 \(layoutCallbacks)）")
  }

  /// 6. 验证 Signals.swift CoreAnimation 帧率上限与 reduceMotion 停播逻辑。
  private static func testSignalAnimationFrameRateAndReduceMotion() {
    let dots = DotsView(frame: NSRect(x: 0, y: 0, width: 12, height: 12))
    dots.configure(pattern: .chase, size: 12, reduceMotion: false)
    let activeDotAnims = (dots.layer?.sublayers ?? []).compactMap { $0.animation(forKey: "opacity") }
    expect(activeDotAnims.count == 8, "chase 模式应有 8 个活跃圆点动画（实际 \(activeDotAnims.count)）")
    if #available(macOS 12.0, *) {
      let expected = CAFrameRateRange(minimum: 24, maximum: 60, preferred: 30)
      for anim in activeDotAnims {
        expect(
          anim.preferredFrameRateRange == expected,
          "DotsView 动画必须限帧为 (24, 60, preferred: 30)（实际 \(anim.preferredFrameRateRange)）")
      }
    }

    dots.configure(pattern: .chase, size: 12, reduceMotion: true)
    let reducedDotAnims = (dots.layer?.sublayers ?? []).compactMap { $0.animation(forKey: "opacity") }
    expect(reducedDotAnims.isEmpty, "DotsView 在 reduceMotion 下不得运行任何 CAAnimation")

    dots.configure(pattern: .think, size: 12, reduceMotion: false)
    dots.stopAnimations()
    expect((dots.layer?.sublayers ?? []).isEmpty, "DotsView.stopAnimations 应清空子图层与循环动画")

    let spinner = SpinnerView(frame: NSRect(x: 0, y: 0, width: 10, height: 10))
    spinner.configure(size: 10, reduceMotion: false)
    let spinAnims = (spinner.layer?.sublayers ?? []).compactMap { $0.animation(forKey: "spin") }
    expect(spinAnims.count == 1, "SpinnerView 非降动效下应有 1 个旋转动画（实际 \(spinAnims.count)）")
    if #available(macOS 12.0, *) {
      let expected = CAFrameRateRange(minimum: 24, maximum: 60, preferred: 30)
      for anim in spinAnims {
        expect(
          anim.preferredFrameRateRange == expected,
          "SpinnerView 动画必须限帧为 (24, 60, preferred: 30)（实际 \(anim.preferredFrameRateRange)）")
      }
    }

    spinner.configure(size: 10, reduceMotion: true)
    let reducedSpinAnims = (spinner.layer?.sublayers ?? []).compactMap { $0.animation(forKey: "spin") }
    expect(reducedSpinAnims.isEmpty, "SpinnerView 在 reduceMotion 下不得运行任何 CAAnimation")

    spinner.configure(size: 10, reduceMotion: false)
    spinner.stopAnimations()
    expect((spinner.layer?.sublayers ?? []).isEmpty, "SpinnerView.stopAnimations 应清空子图层与旋转动画")
  }

  /// 7. 验证在紧凑 NSHostingView（276×36pt）内启用 measuring 时，SwiftUI 仍能准确测出展开面板高度。
  private static func testCompactWindowPremeasurement() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)

    let model = IslandModel(store: Store(), send: { _ in })
    model.geometry = IslandGeometry(
      cutout: .none, cutoutWidth: 0, bandHeight: 32, topInset: 0, maxHeight: 1008)
    let host = NSHostingView(rootView: IslandRoot(model: model))
    host.sizingOptions = []
    host.frame = NSRect(x: 0, y: 0, width: 276, height: 36)
    model.prepare()
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    host.layoutSubtreeIfNeeded()
    expect(
      model.panelHeight > 60,
      "紧凑 276×36 宿主视图内预测量展开面板高度应大于 60pt（实际 \(model.panelHeight)）")
  }

  /// 8. Verify IslandNotice decodes optional meter.level and trailingTone with backwards compatibility.
  private static func testLimitNoticeMeterAndTrailingToneDecoding() {
    let modernJSON = """
    {
      "key": "limit",
      "kind": "limit",
      "marks": [{ "harness": "antigravity", "color": null }],
      "title": "Google AI Pro",
      "detail": "5-hour · Gemini",
      "meter": { "percent": 82, "reached": false, "text": "82%", "level": "ok" },
      "trailing": "Claude and GPT weekly used up",
      "trailingTone": "warn",
      "button": null,
      "link": null
    }
    """
    let modern = try? JSONDecoder().decode(IslandNotice.self, from: Data(modernJSON.utf8))
    expect(modern != nil, "Modern limit notice JSON should decode")
    expect(modern?.meter?.level == "ok", "meter.level should decode as ok")
    expect(modern?.meter?.reached == false, "meter.reached should decode as false")
    expect(modern?.trailingTone == "warn", "trailingTone should decode as warn")

    let legacyJSON = """
    {
      "key": "limit",
      "kind": "limit",
      "marks": [{ "harness": "claude-code", "color": null }],
      "title": "Claude Max",
      "detail": "5-hour",
      "meter": { "percent": 95, "reached": false, "text": "95%" },
      "trailing": "Resets 5:00 PM",
      "button": null,
      "link": null
    }
    """
    let legacy = try? JSONDecoder().decode(IslandNotice.self, from: Data(legacyJSON.utf8))
    expect(legacy != nil, "Legacy limit notice JSON without level/trailingTone should decode")
    expect(legacy?.meter?.level == nil, "Legacy meter.level should default to nil")
    expect(legacy?.trailingTone == nil, "Legacy trailingTone should default to nil")
  }

  /// 9. 验证挖孔识别与形态解析：药丸屏（多信号）、传统刘海屏、无挖孔外接屏、偏好覆盖与调试开关。
  private static func testCutoutDetectionAndResolution() {
    // (a) 传统 14" 刘海屏（1512×982, 196×37 刘海，无触控）
    let mbp14Notch = ScreenCutoutSnapshot(
      frame: CGRect(x: 0, y: 0, width: 1512, height: 982),
      visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 945),
      safeAreaTop: 37,
      auxiliaryTopLeft: CGRect(x: 0, y: 945, width: 658, height: 37),
      auxiliaryTopRight: CGRect(x: 854, y: 945, width: 658, height: 37),
      hasMultiTouch: false,
      isBuiltIn: true,
      hardwareModel: "Mac16,8")
    let notchResolved = IslandGeometry.resolve(screen: mbp14Notch, preference: .auto)
    expect(notchResolved.geometry.cutout == .notch, "传统 14 寸刘海屏应识别为 .notch")
    expect(notchResolved.geometry.hasPhysicalCutout, "传统刘海屏应标记存在物理挖孔")
    expect(notchResolved.geometry.hasShoulders, "传统刘海屏应启用顶部凹肩")
    expectApprox(notchResolved.geometry.topInset, 0, "传统刘海屏顶部悬空间隙应为 0")
    expectApprox(notchResolved.geometry.cutoutWidth, 196, "传统刘海屏宽应为 196pt")
    expectApprox(notchResolved.geometry.bandHeight, 37, "传统刘海屏高应等于 safeAreaTop")
    expectApprox(notchResolved.anchorTop.x, 756, "传统刘海屏水平锚点应居中")
    expectApprox(notchResolved.anchorTop.y, 982, "传统刘海屏顶部锚点应为 frame.maxY")

    // (b) 新款 OLED MacBook Pro 药丸屏（宽 59pt × 高 40pt，宽高比 1.475，带多点触控）
    let mbp14Pill = ScreenCutoutSnapshot(
      frame: CGRect(x: 0, y: 0, width: 1512, height: 993),
      visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 953),
      safeAreaTop: 40,
      auxiliaryTopLeft: CGRect(x: 0, y: 953, width: 726.5, height: 40),
      auxiliaryTopRight: CGRect(x: 785.5, y: 953, width: 726.5, height: 40),
      hasMultiTouch: true,
      isBuiltIn: true,
      hardwareModel: "Mac17,13")
    let pillResolved = IslandGeometry.resolve(screen: mbp14Pill, preference: .auto)
    expect(pillResolved.geometry.cutout == .pill, "新款 OLED MacBook Pro 应自动识别为 .pill")
    expect(pillResolved.geometry.isPill, "药丸屏应标记 isPill = true")
    expect(pillResolved.geometry.hasPhysicalCutout, "药丸屏应标记存在物理挖孔")
    expect(!pillResolved.geometry.hasShoulders, "药丸屏必须关闭顶部凹肩")
    expectApprox(pillResolved.geometry.cutoutWidth, 59, "药丸屏挖孔宽度应取实测值 59pt")
    expectApprox(pillResolved.geometry.topInset, 6, "40pt 安全区下的药丸顶隙应为 6pt")
    expectApprox(pillResolved.geometry.bandHeight, 34, "40pt 安全区下的药丸胶囊高度应为 34pt")
    expectApprox(
      pillResolved.geometry.topInset + pillResolved.geometry.bandHeight, 40,
      "药丸顶部留白与胶囊高度之和应完整覆盖 safeAreaTop")
    expectApprox(pillResolved.anchorTop.x, 756, "药丸屏水平锚点应对齐挖孔中心")
    expectApprox(pillResolved.anchorTop.y, 993, "药丸屏窗口锚点仍应锁定屏幕顶边 frame.maxY")

    // (c) 仅凭挖孔宽高比（无触控、未知新型号 hw.model）仍应自动识别为 .pill
    let futurePill = ScreenCutoutSnapshot(
      frame: CGRect(x: 0, y: 0, width: 1736, height: 1133),
      visibleFrame: CGRect(x: 0, y: 0, width: 1736, height: 1089),
      safeAreaTop: 44,
      auxiliaryTopLeft: CGRect(x: 0, y: 1089, width: 814, height: 44),
      auxiliaryTopRight: CGRect(x: 922, y: 1089, width: 814, height: 44),
      hasMultiTouch: false,
      isBuiltIn: true,
      hardwareModel: "Mac19,1")
    let futureResolved = IslandGeometry.resolve(screen: futurePill, preference: .auto)
    expect(futureResolved.geometry.cutout == .pill, "未来未知药丸屏应通过尺度无关宽高比识别为 .pill")
    expectApprox(futureResolved.geometry.topInset, 7, "44pt 安全区下的药丸顶隙应为 7pt")
    expectApprox(futureResolved.geometry.bandHeight, 37, "44pt 安全区下的药丸胶囊高度应为 37pt")

    // (d) AppKit 辅助区自带顶隙时直接采用辅助区顶隙
    let auxGapPill = ScreenCutoutSnapshot(
      frame: CGRect(x: 0, y: 0, width: 1512, height: 993),
      visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 953),
      safeAreaTop: 40,
      auxiliaryTopLeft: CGRect(x: 0, y: 953, width: 658, height: 32),
      auxiliaryTopRight: CGRect(x: 854, y: 953, width: 658, height: 32),
      hasMultiTouch: false,
      isBuiltIn: true,
      hardwareModel: nil)
    let auxGapResolved = IslandGeometry.resolve(screen: auxGapPill, preference: .auto)
    expect(auxGapResolved.geometry.cutout == .pill, "辅助区 maxY < frame.maxY 时应识别为 .pill")
    expectApprox(auxGapResolved.geometry.topInset, 8, "辅助区自带 8pt 顶隙时应直接采用 8pt")
    expectApprox(auxGapResolved.geometry.bandHeight, 32, "胶囊高度应为 40 - 8 = 32pt")

    // (e) 无挖孔 4K 外接屏在自动、手动刘海、手动药丸与 KETTU_ISLAND_DEBUG=pill 下的行为
    let external4K = ScreenCutoutSnapshot(
      frame: CGRect(x: 0, y: 0, width: 2560, height: 1440),
      visibleFrame: CGRect(x: 0, y: 0, width: 2560, height: 1408),
      safeAreaTop: 0,
      auxiliaryTopLeft: nil,
      auxiliaryTopRight: nil,
      hasMultiTouch: false,
      isBuiltIn: false,
      hardwareModel: "Mac17,13")
    let extAuto = IslandGeometry.resolve(screen: external4K, preference: .auto)
    expect(extAuto.geometry.cutout == .none, "即使宿主是药丸屏 MacBook，外接无挖孔屏自动模式也必须保持 .none")
    expect(!extAuto.geometry.hasPhysicalCutout, "外接屏不应有物理挖孔")
    expectApprox(extAuto.geometry.topInset, 0, "外接屏自动模式无顶部留白")

    let extUserPill = IslandGeometry.resolve(screen: external4K, preference: .pill)
    expect(extUserPill.geometry.cutout == .pill, "用户在外接屏手动选择药丸时应切换为悬空药丸外观")
    expect(!extUserPill.geometry.hasPhysicalCutout, "外接屏手动药丸不应凭空隐藏中段标题（cutoutWidth = 0）")
    expectApprox(extUserPill.geometry.topInset, Metrics.pillDefaultTopInset, "外接屏药丸应有默认顶部悬空间隙")

    let extDebugPill = IslandGeometry.resolve(screen: external4K, pillPreview: true)
    expect(extDebugPill.geometry.cutout == .pill, "KETTU_ISLAND_DEBUG=pill 在无挖孔屏上应强制预览药丸形态")
    expect(extDebugPill.geometry.hasPhysicalCutout, "KETTU_ISLAND_DEBUG=pill 应模拟物理药丸以支持静息唤醒与避让预览")
    expectApprox(extDebugPill.geometry.cutoutWidth, Metrics.pillDefaultWidth, "调试预览药丸宽应为默认值")
    expectApprox(extDebugPill.geometry.topInset, Metrics.pillDefaultTopInset, "调试预览药丸顶隙应为默认值")
    expectApprox(extDebugPill.geometry.bandHeight, Metrics.pillDefaultHeight, "调试预览药丸高应为默认值")

    // (f) 用户在真实药丸屏上手动切换为刘海，以及在刘海屏上手动切换为药丸
    let pillForcedNotch = IslandGeometry.resolve(screen: mbp14Pill, preference: .notch)
    expect(pillForcedNotch.geometry.cutout == .notch, "药丸屏手动切换为 notch 时应退回贴顶刘海形态")
    expectApprox(pillForcedNotch.geometry.topInset, 0, "强制刘海形态顶隙应为 0")

    let notchForcedPill = IslandGeometry.resolve(screen: mbp14Notch, preference: .pill)
    expect(notchForcedPill.geometry.cutout == .pill, "刘海屏手动切换为 pill 时应切换为悬空药丸形态")
    expectApprox(notchForcedPill.geometry.cutoutWidth, 196, "带真实刘海的屏幕强制药丸时应保留实测宽避免被硬件遮挡")
    expect(notchForcedPill.geometry.topInset > 0, "强制药丸时应保留顶部悬空间隙")

    // (g) KETTU_ISLAND_DEBUG=floating 回归
    let pillFloating = IslandGeometry.resolve(screen: mbp14Pill, floatingPreview: true)
    expect(pillFloating.geometry.cutout == .none, "KETTU_ISLAND_DEBUG=floating 应继续回归为无挖孔模式")
    expectApprox(pillFloating.geometry.topInset, 0, "floating 模式下顶隙应为 0")
  }

  /// 验证内建药丸屏菜单栏高于安全区时，胶囊下沿延伸到菜单栏下沿（数值取自 16 寸 Mac17,12 实测）。
  private static func testPillBandReachesMenuBar() {
    func snapshot(visibleMaxY: CGFloat, isBuiltIn: Bool = true) -> ScreenCutoutSnapshot {
      ScreenCutoutSnapshot(
        frame: CGRect(x: 0, y: 0, width: 2064, height: 1347),
        visibleFrame: CGRect(x: 0, y: 77, width: 2064, height: visibleMaxY - 77),
        safeAreaTop: 47.5,
        auxiliaryTopLeft: CGRect(x: 0, y: 1299.5, width: 997, height: 47.5),
        auxiliaryTopRight: CGRect(x: 1067, y: 1299.5, width: 997, height: 47.5),
        hasMultiTouch: true,
        isBuiltIn: isBuiltIn,
        hardwareModel: "Mac17,12")
    }

    let resolved = IslandGeometry.resolve(screen: snapshot(visibleMaxY: 1293))
    let g = resolved.geometry
    expect(g.cutout == .pill, "Mac17,12 内建屏应识别为 .pill")
    expectApprox(g.cutoutWidth, 70, "挖孔宽度应为 2064 - 997 - 997 = 70pt")
    expectApprox(g.topInset, 8, "菜单栏高度不应影响 8pt 顶隙")
    expectApprox(g.bandHeight, 46, "胶囊高度应为 54 - 8 = 46pt")
    let rect = IslandPanelLayout.islandRect(
      anchorTop: resolved.anchorTop, geometry: g,
      contentSize: CGSize(width: 160, height: g.bandHeight))
    expectApprox(rect.minY, 1293, "胶囊下沿应与菜单栏下沿 visibleFrame.maxY 对齐")

    let hidden = IslandGeometry.resolve(screen: snapshot(visibleMaxY: 1347)).geometry
    expectApprox(hidden.topInset + hidden.bandHeight, 47.5, "菜单栏自动隐藏时下沿应保持在安全区下沿")

    let external = IslandGeometry.resolve(
      screen: snapshot(visibleMaxY: 1293, isBuiltIn: false)
    ).geometry
    expectApprox(external.topInset + external.bandHeight, 47.5, "非内建屏不应按菜单栏延伸")
  }

  /// 验证屏幕选择：默认跟随窗口焦点、支持跟随鼠标指针与固定指定显示器（断开临时回退、重连自动切回）。
  private static func testScreenChoice() {
    func screen(
      id: UInt32, x: CGFloat, safeAreaTop: CGFloat = 0, isBuiltIn: Bool = false
    ) -> ScreenCutoutSnapshot {
      let frame = CGRect(x: x, y: 0, width: 1512, height: 982)
      return ScreenCutoutSnapshot(
        displayID: id, frame: frame, visibleFrame: frame, safeAreaTop: safeAreaTop,
        auxiliaryTopLeft: nil, auxiliaryTopRight: nil, isBuiltIn: isBuiltIn)
    }
    let notched = screen(id: 1, x: 0, safeAreaTop: 37, isBuiltIn: true)
    let externalA = screen(id: 2, x: 1512)
    let externalB = screen(id: 3, x: 3024)

    // 1. 默认跟随窗口焦点：内建刘海屏在线时，焦点切到外接屏也会跟随过去。
    expect(
      IslandScreenChoice.index(in: [notched, externalA], preference: .follow, active: 1) == 1,
      "默认跟随焦点时，外接屏处于活动状态应移动到外接屏")
    expect(
      IslandScreenChoice.index(in: [externalA, notched], preference: .follow, active: 1) == 1,
      "默认跟随焦点时，切回内建刘海屏应回到内建屏")
    expect(
      IslandScreenChoice.index(
        in: [notched, externalA], preference: .follow, active: 0, preferredHostDisplayID: 2) == 1,
      "Kettu 主窗口跨屏拖动时应优先跟随上报的窗口所在屏幕")
    expect(
      IslandScreenChoice.index(in: [externalA, externalB], preference: .follow, active: nil) == 0,
      "活动屏幕未知时应回退到主屏")

    // 2. 跟随鼠标指针：按指针所在屏幕切换，指针未知时回退焦点屏。
    expect(
      IslandScreenChoice.index(
        in: [notched, externalA, externalB], preference: .cursor, active: 0, cursor: 2) == 2,
      "鼠标指针模式应跟随指针所在屏幕")
    expect(
      IslandScreenChoice.index(
        in: [notched, externalA], preference: .cursor, active: 1, cursor: nil) == 1,
      "鼠标指针位置未知时应回退到焦点屏幕")
    expect(
      IslandScreenChoice.screenIndex(
        containing: CGPoint(x: 1800, y: 500), in: [notched, externalA]) == 1,
      "坐标落在外接屏内应命中外接屏索引")
    expect(
      IslandScreenChoice.screenIndex(
        containing: CGPoint(x: 3024, y: 500), in: [notched, externalA]) == 1,
      "坐标落在最右边缘 1pt 时应就近归属相邻屏幕")

    // 3. 固定到指定显示器：在线时无视焦点/鼠标，断开时临时回退焦点，重连后自动切回。
    expect(
      IslandScreenChoice.index(
        in: [notched, externalA], preference: .fixed(displayID: 1), active: 1, cursor: 1) == 0,
      "固定在内建屏时不应随焦点或鼠标离开")
    expect(
      IslandScreenChoice.index(
        in: [notched, externalA], preference: .fixed(displayID: 2), active: 0, cursor: 0) == 1,
      "固定在外接屏时不应随焦点或鼠标离开")
    expect(
      IslandScreenChoice.index(
        in: [notched, externalB], preference: .fixed(displayID: 2), active: 1) == 1,
      "固定的外接屏断开时应临时回退跟随焦点屏")
    expect(
      IslandScreenChoice.index(
        in: [notched, externalB, externalA], preference: .fixed(displayID: 2), active: 0) == 2,
      "固定的外接屏重新接入后应自动切回该屏幕")

    // 4. 协议解码：缺省与非法值安全回退为 follow。
    let followMsg = try? JSONDecoder().decode(
      MainMessage.self, from: Data(#"{"type":"display","display":{"mode":"follow"}}"#.utf8))
    let cursorMsg = try? JSONDecoder().decode(
      MainMessage.self, from: Data(#"{"type":"display","display":{"mode":"cursor"}}"#.utf8))
    let fixedMsg = try? JSONDecoder().decode(
      MainMessage.self,
      from: Data(#"{"type":"display","display":{"mode":"fixed","displayId":69734400}}"#.utf8))
    let badFixedMsg = try? JSONDecoder().decode(
      MainMessage.self, from: Data(#"{"type":"display","display":{"mode":"fixed","displayId":0}}"#.utf8))
    expect(
      IslandDisplayPreference(from: followMsg?.display) == .follow,
      "follow 协议消息应解码为 .follow")
    expect(
      IslandDisplayPreference(from: cursorMsg?.display) == .cursor,
      "cursor 协议消息应解码为 .cursor")
    expect(
      IslandDisplayPreference(from: fixedMsg?.display) == .fixed(displayID: 69734400),
      "fixed 协议消息应保留 displayId")
    expect(
      IslandDisplayPreference(from: badFixedMsg?.display) == .follow,
      "无效 displayId 的 fixed 消息应安全回退为 .follow")
    expect(IslandScreenChoice.index(in: [], preference: .follow, active: nil) == nil, "没有屏幕时应返回 nil")

    // 5. CGWindowBounds（左上角原点）跨屏归属：支持上下叠屏、左右排屏与跨屏最大交集面积。
    let stackedTop = ScreenCutoutSnapshot(
      displayID: 10,
      frame: CGRect(x: -190, y: 982, width: 1920, height: 1080),
      visibleFrame: CGRect(x: -190, y: 982, width: 1920, height: 1080),
      safeAreaTop: 0,
      auxiliaryTopLeft: nil,
      auxiliaryTopRight: nil)
    let stackedBottom = ScreenCutoutSnapshot(
      displayID: 11,
      frame: CGRect(x: 0, y: -1080, width: 1920, height: 1080),
      visibleFrame: CGRect(x: 0, y: -1080, width: 1920, height: 1080),
      safeAreaTop: 0,
      auxiliaryTopLeft: nil,
      auxiliaryTopRight: nil)
    expect(
      IslandScreenChoice.screenIndex(
        forCGWindowBounds: CGRect(x: -190, y: -1050, width: 1920, height: 1050),
        in: [notched, stackedTop]) == 1,
      "位于上方外接屏的 CGWindow 坐标应精准命中上方外接屏")
    expect(
      IslandScreenChoice.screenIndex(
        forCGWindowBounds: CGRect(x: 475, y: 147, width: 560, height: 720),
        in: [notched, stackedTop]) == 0,
      "位于主屏的 CGWindow 坐标应精准命中主屏")
    expect(
      IslandScreenChoice.screenIndex(
        forCGWindowBounds: CGRect(x: 100, y: 1082, width: 800, height: 600),
        in: [notched, stackedBottom]) == 1,
      "位于下方外接屏的 CGWindow 坐标应精准命中下方外接屏")
    expect(
      IslandScreenChoice.screenIndex(
        forCGWindowBounds: CGRect(x: 1300, y: 100, width: 900, height: 600),
        in: [notched, externalA]) == 1,
      "跨双屏窗口应归属交集面积更大的右侧外接屏")

    // 6. 上下叠屏与左右双屏的顶部预热区边界不应被另一块屏幕误触发。
    let notchGeometry = IslandGeometry(
      cutout: .notch, cutoutWidth: 185, bandHeight: 32, topInset: 0, maxHeight: 600)
    let builtInAnchor = CGPoint(x: 756, y: 982)
    expect(
      IslandPanelLayout.inWarmZone(
        CGPoint(x: 756, y: 900), anchorTop: builtInAnchor, geometry: notchGeometry,
        margin: 160, screenFrame: notched.frame),
      "鼠标位于内建屏顶部 160pt 内应命中预热区")
    expect(
      !IslandPanelLayout.inWarmZone(
        CGPoint(x: 756, y: 1200), anchorTop: builtInAnchor, geometry: notchGeometry,
        margin: 160, screenFrame: notched.frame),
      "鼠标位于正上方外接屏内不应误触发内建屏的顶部预热区")
    expect(
      !IslandPanelLayout.inWarmZone(
        CGPoint(x: 2000, y: 950), anchorTop: builtInAnchor, geometry: notchGeometry,
        margin: 160, screenFrame: notched.frame),
      "鼠标位于右侧外接屏顶部不应误触发内建屏的顶部预热区")

    // 7. 静息态唤醒热区：带挖孔内建屏命中挖孔，外接无挖孔屏按是否有菜单栏取顶边居中细条。
    let notchRest = IslandPanelLayout.restHitRect(
      anchorTop: builtInAnchor, geometry: notchGeometry, menuBarHeight: 33)
    expectApprox(notchRest.width, 185, "刘海屏静息唤醒区宽度应等于刘海宽度")
    expectApprox(notchRest.height, 32, "刘海屏静息唤醒区高度应等于刘海高度")

    let externalGeometry = IslandGeometry(
      cutout: .none, cutoutWidth: 0, bandHeight: 32, topInset: 0, maxHeight: 600)
    let externalAnchor = CGPoint(x: 770, y: 2062)
    let extWithMenuBar = IslandPanelLayout.restHitRect(
      anchorTop: externalAnchor, geometry: externalGeometry, menuBarHeight: 24)
    expectApprox(extWithMenuBar.width, Metrics.plainMiddle, "有菜单栏的外接屏静息唤醒区宽度应为 plainMiddle")
    expectApprox(extWithMenuBar.height, 24, "有菜单栏的外接屏静息唤醒区高度应贴合菜单栏高度")
    expectApprox(extWithMenuBar.maxY, 2062, "外接屏静息唤醒区应紧贴屏幕顶边")

    let extWithoutMenuBar = IslandPanelLayout.restHitRect(
      anchorTop: externalAnchor, geometry: externalGeometry, menuBarHeight: 0)
    expectApprox(extWithoutMenuBar.width, Metrics.plainMiddle, "无菜单栏的外接屏静息唤醒区宽度应为 plainMiddle")
    expectApprox(extWithoutMenuBar.height, 8, "无菜单栏的外接屏静息唤醒区应仅占最顶边 8pt 细条")
    expectApprox(extWithoutMenuBar.maxY, 2062, "无菜单栏的外接屏静息唤醒区顶边应紧贴屏幕顶边")
  }

  /// 10. 验证药丸屏窗口尺寸、顶部留白、展开态阴影边距与圆角/内边距计算。
  private static func testPillSizingTopInsetAndShadowMargins() {
    let pill = IslandGeometry(
      cutout: .pill, cutoutWidth: 59, bandHeight: 34, topInset: 6, maxHeight: 689)
    let model = IslandModel(store: Store(), send: { _ in })
    model.geometry = pill
    model.setPart("left", 16.5)
    model.setPart("right", 28)

    expectApprox(model.middleWidth, 59, "药丸屏收起态中段宽度应精确等于物理药丸宽")
    expectApprox(model.radius(), 17, "药丸屏收起态圆角应为高度一半（全圆角胶囊）")
    expect(model.headerMaxBadges == 2, "窄药丸两侧空间充足时展开态顶栏允许最多 2 个徽章")

    let collapsedContent = model.frameSize(for: .collapsed)
    let collapsedTarget = IslandPanelLayout.targetSize(
      mode: .collapsed, geometry: pill, contentSize: collapsedContent)
    expectApprox(
      collapsedTarget.width, collapsedContent.width + 2 * IslandPanelLayout.pillCompactHorizontalMargin,
      "药丸屏收起态窗口不应额外加 7pt 凹肩宽度")
    expectApprox(
      collapsedTarget.height, pill.topInset + pill.bandHeight + IslandPanelLayout.compactBottomMargin,
      "药丸屏收起态窗口高度应包含 topInset + 胶囊高度 + 底部安全边距")

    let grownContent = model.frameSize(for: .grown)
    expectApprox(grownContent.height, pill.bandHeight + Metrics.grownBody, "通知态内容高度应由药丸顶带加正文组成")
    let grownTarget = IslandPanelLayout.targetSize(
      mode: .grown, geometry: pill, contentSize: grownContent)
    expectApprox(
      grownTarget.height, pill.topInset + grownContent.height + IslandPanelLayout.compactBottomMargin,
      "药丸屏通知态窗口高度应包含 topInset 与底部边距")

    let openContent = model.frameSize(for: .open)
    let openTarget = IslandPanelLayout.targetSize(
      mode: .open, geometry: pill, contentSize: openContent)
    expectApprox(
      openTarget.width, Metrics.openWidth + 2 * IslandPanelLayout.openHorizontalMargin,
      "药丸屏展开态窗口宽度应保留完整水平阴影边距")
    expectApprox(
      openTarget.height, pill.topInset + pill.maxHeight + IslandPanelLayout.openBottomMargin,
      "药丸屏展开态窗口高度应包含 topInset、最大内容高度与底部阴影边距，避免上下阴影裁切")
  }

  /// 验证展开态阴影在窗口左右与底边之前完全淡出：按最大高度实际渲染，量出阴影扩散（含向下偏移）后与留白比较。
  private static func testOpenShadowFadesInsideWindow() {
    // 上限取展开态的最小高度，内容重新测量后岛体仍恰好顶满窗口高度，底部留白最紧。
    let maxHeight: CGFloat = 97
    let geometries: [(String, IslandGeometry)] = [
      (
        "刘海屏",
        IslandGeometry(cutout: .notch, cutoutWidth: 196, bandHeight: 37, topInset: 0, maxHeight: maxHeight)
      ),
      (
        "无刘海屏",
        IslandGeometry(cutout: .none, cutoutWidth: 0, bandHeight: 32, topInset: 0, maxHeight: maxHeight)
      ),
      (
        "药丸屏",
        IslandGeometry(cutout: .pill, cutoutWidth: 64, bandHeight: 34, topInset: 6, maxHeight: maxHeight)
      ),
    ]
    // 渲染画布四周留足空间，量到的扩散不受画布裁切影响。
    let room: CGFloat = 120

    for (name, geometry) in geometries {
      let model = IslandModel(store: Store(), send: { _ in })
      model.geometry = geometry
      model.measuring = true
      model.expand(byClick: false)
      let island = model.frameSize()
      expect(model.mode == .open, "\(name)应已展开")
      expectApprox(island.height, geometry.maxHeight, "\(name)应按最大高度渲染")

      let canvas = CGSize(
        width: island.width + 2 * room, height: geometry.topInset + island.height + room)
      let image = MainActor.assumeIsolated {
        ImageRenderer(
          content: IslandRoot(model: model).frame(width: canvas.width, height: canvas.height)
        ).cgImage
      }
      guard let image, let painted = paintedBounds(of: image) else {
        expect(false, "\(name)展开态应能离屏渲染")
        continue
      }
      let left = room - painted.minX
      let right = painted.maxX - (room + island.width)
      let bottom = painted.maxY - (geometry.topInset + island.height)
      expect(min(left, right, bottom) > Metrics.shoulder, "\(name)应渲染出阴影")
      expect(max(left, right, bottom) < room, "\(name)渲染画布应容得下整个阴影")
      expect(
        IslandPanelLayout.openHorizontalMargin > max(left, right),
        "\(name)左右留白 \(IslandPanelLayout.openHorizontalMargin) 应大于阴影扩散 \(max(left, right))")
      expect(
        IslandPanelLayout.openBottomMargin > bottom,
        "\(name)底部留白 \(IslandPanelLayout.openBottomMargin) 应大于阴影扩散 \(bottom)")
    }
  }

  /// 图像中非全透明像素的包围矩形（左上角为原点）。
  private static func paintedBounds(of image: CGImage) -> CGRect? {
    let width = image.width
    let height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    guard
      let context = CGContext(
        data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    var minX = width, minY = height, maxX = -1, maxY = -1
    for y in 0..<height {
      for x in 0..<width where pixels[(y * width + x) * 4 + 3] > 0 {
        minX = min(minX, x)
        maxX = max(maxX, x)
        minY = min(minY, y)
        maxY = max(maxY, y)
      }
    }
    guard maxX >= 0 else { return nil }
    return CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
  }

  /// 11. 验证药丸屏命中矩形、预热区、跨模式过渡规划与像素对齐零跳动。
  private static func testPillHitAreaWarmZoneAndTransitions() {
    let pill = IslandGeometry(
      cutout: .pill, cutoutWidth: 64, bandHeight: 34, topInset: 6, maxHeight: 689)
    let anchor = CGPoint(x: 756, y: 993)

    // .rest 静息态物理药丸唤醒区
    let restSize = CGSize(width: pill.cutoutWidth, height: pill.bandHeight)
    let restIsland = IslandPanelLayout.islandRect(
      anchorTop: anchor, geometry: pill, contentSize: restSize)
    expectApprox(restIsland.midX, anchor.x, "静息药丸命中区水平中心应对齐锚点")
    expectApprox(restIsland.maxY, anchor.y - pill.topInset, "静息药丸顶边应下移 topInset")
    expectApprox(restIsland.minY, anchor.y - pill.topInset - pill.bandHeight, "静息药丸底边应与视觉胶囊底边一致")
    expect(
      !restIsland.contains(CGPoint(x: anchor.x, y: anchor.y - 1)),
      "屏幕最顶边悬空间隙内不应误命中静息药丸主体")
    expect(
      restIsland.contains(CGPoint(x: anchor.x, y: anchor.y - pill.topInset - pill.bandHeight / 2)),
      "药丸物理中心点必须命中静息唤醒区")

    // .collapsed 收起态窗口必须四边完整包裹 1pt 扩展命中热区（含药丸上方 1pt 容差）
    let collapsedSize = CGSize(width: 150, height: pill.bandHeight)
    let collapsedTarget = IslandPanelLayout.targetSize(
      mode: .collapsed, geometry: pill, contentSize: collapsedSize)
    let collapsedPanel = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: collapsedTarget, backingScale: 2)
    let collapsedHit = IslandPanelLayout.islandRect(
      anchorTop: anchor, geometry: pill, contentSize: collapsedSize
    ).insetBy(dx: -1, dy: -1)
    expect(
      collapsedPanel.contains(collapsedHit),
      "药丸屏收起态 NSPanel 必须完整包裹四边 1pt 指针命中扩展区（含顶部悬空侧）")

    // 预热区应计入 topInset 偏移
    expect(
      IslandPanelLayout.inWarmZone(
        CGPoint(x: anchor.x, y: anchor.y - pill.topInset - 160),
        anchorTop: anchor, geometry: pill, margin: 160),
      "预热区应从药丸顶边向下延伸完整 margin")
    expect(
      !IslandPanelLayout.inWarmZone(
        CGPoint(x: anchor.x, y: anchor.y - pill.topInset - 161),
        anchorTop: anchor, geometry: pill, margin: 160),
      "超出预热区范围的点应返回 false")

    // 跨模式过渡：收起 -> 展开立刻扩窗且顶边零跳动；展开 -> 收起延迟缩窗
    let openTarget = IslandPanelLayout.targetSize(
      mode: .open, geometry: pill, contentSize: CGSize(width: Metrics.openWidth, height: 320))
    let openPanel = IslandPanelLayout.panelFrame(
      anchorTop: anchor, targetSize: openTarget, backingScale: 2)
    expectApprox(collapsedPanel.midX, openPanel.midX, "药丸屏展开时水平中心必须零跳动")
    expectApprox(collapsedPanel.maxY, openPanel.maxY, "药丸屏展开时窗口顶边必须像素级零跳动")

    let expandPlan = IslandPanelLayout.planTransition(
      current: collapsedPanel, target: openPanel, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    expect(expandPlan.immediate == openPanel, "药丸屏收起切展开应立即扩窗")
    expect(expandPlan.deferred == nil, "药丸屏收起切展开不应安排延迟缩窗")

    let collapsePlan = IslandPanelLayout.planTransition(
      current: openPanel, target: collapsedPanel, anchorTop: anchor, backingScale: 2,
      anchorChanged: false, allowImmediateShrink: false)
    expect(collapsePlan.immediate == nil, "药丸屏展开切收起动画未完不得立刻缩窗")
    expect(collapsePlan.deferred == collapsedPanel, "药丸屏展开切收起应安排延迟缩回紧凑尺寸")
  }

  /// 12. 验证 IslandShape 药丸轮廓无凹肩越界、刘海轮廓保留凹肩，以及 Store/MainMessage 对 style 字段的向后兼容解码。
  private static func testPillShapeAndStyleProtocol() {
    let rect = CGRect(x: 0, y: 0, width: 160, height: 34)
    let pillBounds = IslandShape(radius: 17, shoulders: false, roundTop: true)
      .path(in: rect).boundingRect
    expectApprox(pillBounds.minX, 0, tol: 0.5, "药丸轮廓左边界不得出现凹肩外扩")
    expectApprox(pillBounds.maxX, 160, tol: 0.5, "药丸轮廓右边界不得出现凹肩外扩")
    expectApprox(pillBounds.minY, 0, tol: 0.5, "药丸轮廓顶边界应紧贴 rect.minY")
    expectApprox(pillBounds.maxY, 34, tol: 0.5, "药丸轮廓底边界应紧贴 rect.maxY")

    let notchBounds = IslandShape(radius: 11, shoulders: true, roundTop: false)
      .path(in: rect).boundingRect
    expectApprox(notchBounds.minX, -Metrics.shoulder, tol: 0.5, "刘海轮廓左边界应保留 7pt 凹肩")
    expectApprox(notchBounds.maxX, 160 + Metrics.shoulder, tol: 0.5, "刘海轮廓右边界应保留 7pt 凹肩")

    // 协议向后兼容：hello 省略 style 默认 .auto；携带 style 与独立 style 消息均可正确解析
    let store = Store()
    let legacyHello = #"{"type":"hello","protocol":4,"version":"0.1.0","locale":"zh-CN","strings":{},"colorMode":"dark","stuckAfterMs":300000}"#
    if let msg = try? JSONDecoder().decode(MainMessage.self, from: Data(legacyHello.utf8)) {
      store.hello(msg)
      expect(store.style == .auto, "旧版主进程省略 hello.style 时应默认 .auto")
    } else {
      expect(false, "旧版 hello JSON 应成功解码")
    }

    let pillHello = #"{"type":"hello","protocol":4,"version":"0.1.0","locale":"en","strings":{},"colorMode":"dark","style":"pill","stuckAfterMs":300000}"#
    if let msg = try? JSONDecoder().decode(MainMessage.self, from: Data(pillHello.utf8)) {
      store.hello(msg)
      expect(store.style == .pill, "hello.style = pill 应正确解析")
    } else {
      expect(false, "带 style 的 hello JSON 应成功解码")
    }

    let styleUpdate = #"{"type":"style","style":"notch"}"#
    if let msg = try? JSONDecoder().decode(MainMessage.self, from: Data(styleUpdate.utf8)),
      let raw = msg.style
    {
      store.setStyle(raw)
      expect(store.style == .notch, "独立 style 消息应实时切换为 .notch")
    } else {
      expect(false, "独立 style 消息 JSON 应成功解码")
    }

    store.setStyle("unknown-future-style")
    expect(store.style == .auto, "未知 style 取值应安全回退为 .auto")
  }

  /// A pop says its own label, and its kind's word when it has none, as from an older Kettu.
  private static func testPopLabel() {
    let model = IslandModel(store: Store(), send: { _ in })
    model.prepare()
    for (label, want) in [(#","label":"Replied""#, "Replied"), ("", model.text("status.unread"))] {
      let json = #"{"type":"pop","row":"a/b","kind":"turn-ended","title":"T","body":"B""# + label + "}"
      guard let message = try? JSONDecoder().decode(MainMessage.self, from: Data(json.utf8)) else {
        expect(false, "a pop should decode")
        continue
      }
      model.pop(message)
      let shown = model.pop.map { model.pill(for: $0).0 }
      expect(shown == want, "a pop's pill should say \(want), not \(shown ?? "nothing")")
    }
  }
}

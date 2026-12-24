import AppKit
import SwiftUI

/// Which parts of a text have been on screen, from its top in points. A part nobody could have
/// seen, such as one jumped over, leaves a gap, and with a gap the text is not all read.
struct Reading: Equatable {
  private(set) var height: CGFloat = 0
  private var seen: [ClosedRange<CGFloat>] = []

  /// How far apart two parts may be and still meet: less than any row's height.
  private static let slack: CGFloat = 1

  mutating func saw(_ part: ClosedRange<CGFloat>, of height: CGFloat) {
    if height != self.height {
      // Laid out anew, so what was seen is no longer at the same place.
      self.height = height
      seen = []
    }
    var part = part
    var apart: [ClosedRange<CGFloat>] = []
    for other in seen {
      if other.lowerBound - Self.slack <= part.upperBound,
        part.lowerBound - Self.slack <= other.upperBound
      {
        part =
          min(part.lowerBound, other.lowerBound)...max(part.upperBound, other.upperBound)
      } else {
        apart.append(other)
      }
    }
    seen = apart + [part]
  }

  var all: Bool {
    height > 0
      && seen.contains { $0.lowerBound <= Self.slack && $0.upperBound >= height - Self.slack }
  }
}

/// A request's whole text laid out by AppKit, which draws only the part in view and so has no
/// limit on its height. The height worked out here is that of the very layout the view shows.
enum WholeTextLayout {
  static func font(code: Bool) -> NSFont {
    code
      ? .monospacedSystemFont(ofSize: 11.5, weight: .regular)
      : .systemFont(ofSize: 12.5)
  }

  static func textView(_ text: String, code: Bool, width: CGFloat) -> NSTextView {
    let storage = NSTextStorage()
    let manager = NSLayoutManager()
    manager.allowsNonContiguousLayout = false
    storage.addLayoutManager(manager)
    let container = NSTextContainer(
      size: NSSize(width: width, height: CGFloat.greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.widthTracksTextView = false
    manager.addTextContainer(container)
    let view = NSTextView(frame: .zero, textContainer: container)
    view.isEditable = false
    view.isSelectable = false
    view.drawsBackground = false
    view.textContainerInset = .zero
    view.isVerticallyResizable = false
    view.isHorizontallyResizable = false
    view.autoresizingMask = []
    let paragraph = NSMutableParagraphStyle()
    paragraph.tabStops = []
    paragraph.defaultTabInterval = 28
    storage.setAttributedString(
      NSAttributedString(
        string: text,
        attributes: [
          .font: font(code: code), .foregroundColor: NSColor(Theme.text),
          .paragraphStyle: paragraph,
        ]))
    manager.ensureLayout(for: container)
    view.setFrameSize(NSSize(width: width, height: ceil(manager.usedRect(for: container).height)))
    return view
  }

  private static var last: (text: String, code: Bool, width: CGFloat, height: CGFloat)?

  static func height(_ text: String, code: Bool, width: CGFloat) -> CGFloat {
    if let last, last.text == text, last.code == code, last.width == width { return last.height }
    let height = textView(text, code: code, width: width).frame.height
    last = (text, code, width, height)
    return height
  }

  static func rows(_ count: Int, code: Bool) -> CGFloat {
    ceil(NSLayoutManager().defaultLineHeight(for: font(code: code)) * CGFloat(count))
  }
}

extension IslandRequest {
  var text: String { lines.joined(separator: "\n") }
}

extension IslandModel {
  /// The rows a text too long for the card shows before the user asks for all of it.
  static let previewRows = 6
  /// What the card and the panel take around the text with the buttons in a row of their own, as
  /// English has them, and a little to spare; then the row under a text that does not fit.
  private static let aroundText: CGFloat = 196
  private static let underText: CGFloat = 28

  func textWidth(code: Bool) -> CGFloat {
    openWidth - 4 * Metrics.bodyInset - 28 - (code ? 22 : 4)
  }

  func textHeight(_ request: IslandRequest) -> CGFloat {
    WholeTextLayout.height(request.text, code: request.code, width: textWidth(code: request.code))
  }

  /// How much of the text the card has room for on this screen.
  private var textRoom: CGFloat {
    geometry.maxHeight - openTopBand - Self.aroundText
  }

  func fits(_ request: IslandRequest) -> Bool { textHeight(request) <= textRoom }

  /// The height the text takes on the card: all of it, or a part to scroll or to open.
  func shownHeight(_ request: IslandRequest) -> CGFloat {
    let height = textHeight(request)
    if height <= textRoom { return height }
    let preview = WholeTextLayout.rows(Self.previewRows, code: request.code)
    return min(height, showsWhole ? max(preview, textRoom - Self.underText) : preview)
  }
}

/// A request's whole text: all of it where the card has the room, else its start with a button
/// that opens the rest to scroll through, and word that allowing waits until it is read.
struct WholeText: View {
  @ObservedObject var model: IslandModel
  let request: IslandRequest
  /// Laid out unseen to measure the panel, when nothing of it counts as read.
  let measuring: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Group {
        if measuring {
          Color.clear
        } else {
          WholeTextView(
            model: model, request: request, width: model.textWidth(code: request.code),
            scrolls: model.showsWhole)
        }
      }
      .frame(height: model.shownHeight(request))
      .modifier(CodeBox(code: request.code))
      if !model.fits(request) {
        HStack(spacing: 8) {
          if !model.showsWhole {
            Button(model.text("whole.show")) { model.showWhole() }
              .buttonStyle(.plain)
              .foregroundColor(Theme.text)
          }
          Spacer(minLength: 0)
          Text(model.text("whole.readOn"))
            .foregroundColor(Theme.secondary)
            .opacity(model.readAll ? 0 : 1)
            .accessibilityHidden(model.readAll)
        }
        .font(Fonts.ui(11.5, .medium))
        .lineLimit(1)
        .frame(height: 20)
        .padding(.horizontal, 2)
      }
    }
  }
}

/// The box a command sits in; other text only keeps to the title's edge.
struct CodeBox: ViewModifier {
  let code: Bool

  func body(content: Content) -> some View {
    if code {
      content
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(Theme.codeSurface)
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Theme.codeBorder, lineWidth: 0.5)
            )
        )
    } else {
      content.padding(.horizontal, 2)
    }
  }
}

/// The scroll view of a whole text, which tells the model each part that comes into view.
final class WholeTextScrollView: NSScrollView {
  var scrolls = false
  var onSeen: ((ClosedRange<CGFloat>, CGFloat) -> Void)?
  private var observer: NSObjectProtocol?

  init() {
    super.init(frame: .zero)
    drawsBackground = false
    borderType = .noBorder
    hasVerticalScroller = true
    autohidesScrollers = true
    scrollerStyle = .overlay
    scrollerKnobStyle = .light
    contentView.drawsBackground = false
    contentView.postsBoundsChangedNotifications = true
    observer = NotificationCenter.default.addObserver(
      forName: NSView.boundsDidChangeNotification, object: contentView, queue: nil
    ) { [weak self] _ in self?.look() }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  deinit { observer.map(NotificationCenter.default.removeObserver) }

  func show(_ text: String, code: Bool, width: CGFloat) {
    documentView = WholeTextLayout.textView(text, code: code, width: width)
    contentView.scroll(to: .zero)
    reflectScrolledClipView(contentView)
  }

  override func layout() {
    super.layout()
    look()
  }

  override func scrollWheel(with event: NSEvent) {
    // The start of a text that is not opened stays where it is.
    if scrolls { super.scrollWheel(with: event) } else { nextResponder?.scrollWheel(with: event) }
  }

  /// The part of the text in view now. One whose rows are cut at the side was not seen.
  func look() {
    guard let text = documentView as? NSTextView, let window, window.isVisible else { return }
    let part = text.visibleRect
    let width = text.textContainer?.size.width ?? .infinity
    guard part.height > 0, part.width >= width - 1 else { return }
    onSeen?(part.minY...part.maxY, text.frame.height)
  }
}

struct WholeTextView: NSViewRepresentable {
  let model: IslandModel
  let request: IslandRequest
  let width: CGFloat
  let scrolls: Bool

  final class Coordinator {
    var shown: (request: IslandRequest, width: CGFloat)?
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> WholeTextScrollView { WholeTextScrollView() }

  func updateNSView(_ view: WholeTextScrollView, context: Context) {
    let model = model
    let request = request
    if context.coordinator.shown?.request != request || context.coordinator.shown?.width != width {
      context.coordinator.shown = (request, width)
      view.show(request.text, code: request.code, width: width)
    }
    view.onSeen = { part, height in
      // Not while SwiftUI updates the view, which the model's change would do again.
      DispatchQueue.main.async { model.saw(part, of: height, in: request) }
    }
    view.scrollerStyle = .overlay
    if scrolls && !view.scrolls {
      DispatchQueue.main.async { [weak view] in view?.flashScrollers() }
    }
    view.scrolls = scrolls
    view.look()
  }
}

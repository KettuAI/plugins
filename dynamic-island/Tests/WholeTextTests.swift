import AppKit
import Foundation

/// A request's whole text: what each side of an older Kettu gets, when it counts as read, and what
/// does not carry over to the next request.
extension IslandTestRunner {
  private final class Island {
    let model: IslandModel
    var sent: [[String: Any]] = []
    private let store = Store()
    private var seq = 0

    init() {
      var note: ((HelperMessage) -> Void)?
      model = IslandModel(store: store, send: { note?($0) })
      model.geometry = IslandGeometry(
        cutout: .none, cutoutWidth: 0, bandHeight: 32, topInset: 0, maxHeight: 700)
      model.prepare()
      note = { [weak self] in self?.sent.append($0.json) }
    }

    /// Main's view with these requests, as JSON the way it comes in.
    func view(_ requests: [String]) {
      seq += 1
      let json =
        #"{"type":"view","seq":\#(seq),"rows":[],"notices":[],"requests":[\#(requests.joined(separator: ","))]}"#
      store.view(try! JSONDecoder().decode(MainMessage.self, from: Data(json.utf8)))
      model.refresh()
    }

    func answer(_ style: String) {
      guard let request = model.requests.first,
        let option = request.options.first(where: { $0.style == style })
      else { return }
      model.answer(request, option: option)
    }

    var answers: [[String: Any]] { sent.filter { $0["type"] as? String == "answer" } }

    /// All of the first request's text comes on screen.
    func read() {
      guard let request = model.requests.first else { return }
      let height = model.textHeight(request)
      model.saw(0...height, of: height, in: request)
    }
  }

  private static func request(_ key: String, _ lines: [String], whole: String?) -> String {
    let text = String(data: try! JSONEncoder().encode(lines), encoding: .utf8)!
    let token = whole.map { #""whole":"\#($0)","# } ?? ""
    return #"{"key":"\#(key)","row":null,"task":null,"kind":"permission","title":"Wants to run","#
      + #""lines":\#(text),"code":true,\#(token)"options":["#
      + #"{"id":"p0","label":"Deny","style":"deny"},{"id":"p1","label":"Allow once","style":"allow_once"},"#
      + #"{"id":"p2","label":"Always allow","style":"allow_always"}],"askedAt":1}"#
  }

  private static func wait(_ seconds: TimeInterval) {
    RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds))
  }

  static func testWholeText() {
    testReading()
    testAnswersToEitherKettu()
    testNextRequest()
    testScrolling()
  }

  private static func testReading() {
    var reading = Reading()
    expect(!reading.all, "nothing seen is not all")
    reading.saw(0...100, of: 300)
    expect(!reading.all, "the start alone is not all")
    reading.saw(200...300, of: 300)
    expect(!reading.all, "the end with a part jumped over is not all")
    reading.saw(100...200, of: 300)
    expect(reading.all, "every part seen is all")
    reading.saw(0...100, of: 320)
    expect(!reading.all, "a text laid out anew is read anew")
  }

  private static func testAnswersToEitherKettu() {
    let ready = HelperMessage.ready.json
    expect(ready["protocol"] as? Int == 4, "the protocol stays the one an older Kettu takes")
    let features = ready["features"] as? [String] ?? []
    expect(features.contains("wholeText"), "the helper says it draws whole texts")
    expect(features.contains("display"), "the helper says it supports display placement modes")

    // An older Kettu sends no `whole`, and offers to allow only what fits its card.
    let old = Island()
    old.view([request("a", ["ls"], whole: nil)])
    old.model.expand(by: .request)
    old.answer("allow_once")
    expect(old.answers.count == 1, "an older Kettu's request is answered as before")
    expect(old.answers.first?["seen"] == nil, "with nothing it does not know")

    let new = Island()
    new.view([request("a", ["ls"], whole: "t1")])
    new.model.expand(by: .request)
    new.answer("allow_once")
    new.answer("allow_always")
    expect(new.answers.isEmpty, "a text not read is not allowed")
    new.read()
    new.answer("allow_once")
    expect(new.answers.first?["seen"] as? String == "t1", "one that was read is, by its token")

    let denied = Island()
    denied.view([request("a", ["ls"], whole: "t1")])
    denied.model.expand(by: .request)
    denied.answer("deny")
    expect(denied.answers.count == 1, "a denial never waits")
  }

  private static func testNextRequest() {
    let long = (0..<200).map { "echo \($0)" }
    let a = request("a", long, whole: "ta")
    let b = request("b", long, whole: "tb")

    let island = Island()
    island.view([a, b])
    island.model.expand(by: .request)
    island.model.showWhole()
    island.read()
    expect(island.model.readAll && island.model.showsWhole, "the first is open and read")

    // Handled elsewhere: the next comes up by itself, unread, and takes no answer for a moment.
    island.view([b])
    expect(!island.model.readAll && !island.model.showsWhole, "nothing carries over to the next")
    expect(island.model.holding, "the next holds its answers")
    island.read()
    island.answer("deny")
    island.answer("allow_once")
    expect(island.answers.isEmpty, "clicks and keys meanwhile are dropped")
    wait(IslandModel.holdSeconds + 0.15)
    expect(!island.model.holding && island.answers.isEmpty, "and not made up for after")
    island.answer("allow_once")
    expect(island.answers.count == 1, "then it can be answered")

    // The same request with another text starts over too.
    let changed = Island()
    changed.view([a])
    changed.model.expand(by: .request)
    changed.read()
    changed.view([request("a", long + ["rm a"], whole: "ta2")])
    expect(!changed.model.readAll && changed.model.holding, "another text is another request")

    // The user's own answer brings the next up without a wait.
    let own = Island()
    own.view([a, b])
    own.model.expand(by: .request)
    own.read()
    own.answer("allow_once")
    own.view([b])
    expect(!own.model.holding, "after the user's own answer nothing is held")
    expect(!own.model.readAll, "but the next is still to read")
    // A report about the one before, still on its way, says nothing about this one.
    let first = try! JSONDecoder().decode(IslandRequest.self, from: Data(a.utf8))
    own.model.saw(0...100, of: 100, in: first)
    expect(!own.model.readAll, "a late report of the last text does not count")

    // More of the same view changes nothing.
    let same = Island()
    same.view([a])
    same.model.expand(by: .request)
    same.model.showWhole()
    same.read()
    same.view([a, b])
    expect(same.model.readAll && same.model.showsWhole && !same.model.holding, "it stays as it is")
    same.model.collapse()
    expect(!same.model.readAll && !same.model.showsWhole, "closing the island starts over")
  }

  /// The real scroll view: its report of what is in view, and none for what was jumped over.
  private static func testScrolling() {
    _ = NSApplication.shared
    let text = (0..<200).map { "echo \($0)" }.joined(separator: "\n")
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 350, height: 300), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    let view = WholeTextScrollView()
    var reading = Reading()
    view.onSeen = { reading.saw($0, of: $1) }
    view.frame = NSRect(x: 0, y: 0, width: 350, height: 300)
    window.contentView = view
    view.show(text, code: true, width: 350)
    view.look()
    expect(!reading.all && reading.height == 0, "a window that is not on screen shows nothing")
    window.orderBack(nil)
    view.layoutSubtreeIfNeeded()
    view.look()
    let height = WholeTextLayout.height(text, code: true, width: 350)
    expect(height > 2000, "200 rows are laid out in full")
    expect(reading.height == height && !reading.all, "only the start is in view")
    func scroll(to y: CGFloat) {
      view.contentView.scroll(to: NSPoint(x: 0, y: y))
      view.reflectScrolledClipView(view.contentView)
    }
    scroll(to: height - 300)
    expect(!reading.all, "a jump to the end leaves out the middle")
    for y in stride(from: height - 300, through: 0, by: -250) { scroll(to: y) }
    expect(reading.all, "scrolled all the way it was all in view")

    // Cut at its side, no row was seen.
    reading = Reading()
    view.frame.size.width = 200
    scroll(to: 10)
    expect(!reading.all && reading.height == 0, "a text cut at the side does not count")
    window.close()

    expect(
      WholeTextLayout.height(String(repeating: "x", count: 20_000), code: true, width: 350) > 5000,
      "one very long line wraps all the way")
    expect(
      WholeTextLayout.height(String(repeating: "\u{4e2d}", count: 100), code: true, width: 350) > 40,
      "and so does Chinese")
  }
}

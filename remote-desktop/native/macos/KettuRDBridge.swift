import AppKit
import ApplicationServices
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import VideoToolbox

// MARK: - macOS Main Thread RunLoop & AppKit Lifecycle

private final class MainRunLoopState {
    static let shared = MainRunLoopState()
    let lock = NSLock()
    var active = false
    var stopped = false
    var runLoop: CFRunLoop?
}

/// Runs `body` synchronously on the main thread when the main `CFRunLoop` is actively being pumped,
/// or executes inline when already on the main thread or inside unit-test harnesses without a main loop.
private func runOnMainIfActive<T>(_ body: () -> T) -> T {
    if Thread.isMainThread {
        return body()
    }
    let state = MainRunLoopState.shared
    state.lock.lock()
    let canDispatch = state.active && !state.stopped
    state.lock.unlock()
    if canDispatch {
        return DispatchQueue.main.sync(execute: body)
    }
    return body()
}

/// Initializes the headless AppKit accessory session on the macOS OS main thread so WindowServer,
/// `ScreenCaptureKit` XPC completions, and `NSScreen` queries operate reliably.
@_cdecl("kettu_rd_macos_init_main_thread")
public func kettu_rd_macos_init_main_thread() {
    _ = NSApplication.shared.setActivationPolicy(.accessory)
    let state = MainRunLoopState.shared
    state.lock.lock()
    state.active = true
    state.stopped = false
    state.runLoop = CFRunLoopGetMain()
    state.lock.unlock()
}

/// Pumps the macOS main `CFRunLoop` until `kettu_rd_macos_stop_main_loop` is invoked.
@_cdecl("kettu_rd_macos_run_main_loop")
public func kettu_rd_macos_run_main_loop() {
    let state = MainRunLoopState.shared
    while true {
        state.lock.lock()
        let shouldStop = state.stopped
        state.lock.unlock()
        if shouldStop {
            break
        }
        _ = CFRunLoopRunInMode(.defaultMode, 0.25, false)
    }
    state.lock.lock()
    state.active = false
    state.lock.unlock()
}

/// Signals the macOS main `CFRunLoop` to exit immediately.
@_cdecl("kettu_rd_macos_stop_main_loop")
public func kettu_rd_macos_stop_main_loop() {
    let state = MainRunLoopState.shared
    state.lock.lock()
    state.stopped = true
    let rl = state.runLoop
    state.lock.unlock()
    if let rl {
        CFRunLoopStop(rl)
        CFRunLoopWakeUp(rl)
    }
    DispatchQueue.main.async {}
}

// MARK: - Memory & CVPixelBuffer Helpers

@_cdecl("kettu_rd_macos_free_string")
public func kettu_rd_macos_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr {
        free(ptr)
    }
}

@_cdecl("kettu_rd_macos_free_bytes")
public func kettu_rd_macos_free_bytes(_ ptr: UnsafeMutablePointer<UInt8>?) {
    if let ptr {
        free(ptr)
    }
}

/// Releases a `CVPixelBuffer` previously retained via `Unmanaged.passRetained`.
@_cdecl("kettu_rd_macos_pixel_buffer_release")
public func kettu_rd_macos_pixel_buffer_release(_ ptr: UnsafeMutableRawPointer?) {
    guard let ptr else { return }
    Unmanaged<CVPixelBuffer>.fromOpaque(ptr).release()
}

/// Locks a retained `CVPixelBuffer` for read-only CPU access (used only for fallback encoders/hashing).
@_cdecl("kettu_rd_macos_pixel_buffer_lock_bgra")
public func kettu_rd_macos_pixel_buffer_lock_bgra(
    _ ptr: UnsafeMutableRawPointer?,
    _ outData: UnsafeMutablePointer<UnsafePointer<UInt8>?>?,
    _ outStride: UnsafeMutablePointer<Int>?
) -> Bool {
    guard let ptr else { return false }
    let pb = Unmanaged<CVPixelBuffer>.fromOpaque(ptr).takeUnretainedValue()
    guard CVPixelBufferLockBaseAddress(pb, .readOnly) == kCVReturnSuccess else {
        return false
    }
    guard let base = CVPixelBufferGetBaseAddress(pb) else {
        CVPixelBufferUnlockBaseAddress(pb, .readOnly)
        return false
    }
    outData?.pointee = UnsafePointer(base.assumingMemoryBound(to: UInt8.self))
    outStride?.pointee = CVPixelBufferGetBytesPerRow(pb)
    return true
}

/// Unlocks a `CVPixelBuffer` previously locked by `kettu_rd_macos_pixel_buffer_lock_bgra`.
@_cdecl("kettu_rd_macos_pixel_buffer_unlock")
public func kettu_rd_macos_pixel_buffer_unlock(_ ptr: UnsafeMutableRawPointer?) {
    guard let ptr else { return }
    let pb = Unmanaged<CVPixelBuffer>.fromOpaque(ptr).takeUnretainedValue()
    CVPixelBufferUnlockBaseAddress(pb, .readOnly)
}

// MARK: - TCC Permissions

@_cdecl("kettu_rd_macos_check_screen_recording")
public func kettu_rd_macos_check_screen_recording() -> Bool {
    CGPreflightScreenCaptureAccess()
}

@_cdecl("kettu_rd_macos_check_accessibility")
public func kettu_rd_macos_check_accessibility() -> Bool {
    AXIsProcessTrusted()
}

@_cdecl("kettu_rd_macos_request_screen_recording")
public func kettu_rd_macos_request_screen_recording() -> Bool {
    let granted = CGRequestScreenCaptureAccess()
    if !granted {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            runOnMainIfActive {
                _ = NSWorkspace.shared.open(url)
            }
        }
    }
    return CGPreflightScreenCaptureAccess()
}

@_cdecl("kettu_rd_macos_request_accessibility")
public func kettu_rd_macos_request_accessibility() -> Bool {
    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    let opts = [key: true] as CFDictionary
    let trusted = AXIsProcessTrustedWithOptions(opts)
    if !trusted {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            runOnMainIfActive {
                _ = NSWorkspace.shared.open(url)
            }
        }
    }
    return AXIsProcessTrusted()
}

// MARK: - Multi-Display Enumeration (TCC-safe via CGGetActiveDisplayList + NSScreen)

private struct BridgeDisplayInfo: Encodable {
    let id: UInt32
    let index: UInt8
    let name: String
    let width: UInt32
    let height: UInt32
    let scaleFactor: Double
    let primary: Bool
}

@_cdecl("kettu_rd_macos_list_displays")
public func kettu_rd_macos_list_displays() -> UnsafeMutablePointer<CChar>? {
    var displayCount: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else {
        return strdup("[]")
    }

    var ids = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
    guard CGGetActiveDisplayList(displayCount, &ids, &displayCount) == .success else {
        return strdup("[]")
    }

    let screenNames: [CGDirectDisplayID: (String, Double)] = runOnMainIfActive {
        var map: [CGDirectDisplayID: (String, Double)] = [:]
        for screen in NSScreen.screens {
            if let num = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
                let did = CGDirectDisplayID(num.uint32Value)
                map[did] = (screen.localizedName, Double(screen.backingScaleFactor))
            }
        }
        return map
    }

    let sortedIds = ids.prefix(Int(displayCount)).sorted { lhs, rhs in
        let lMain = CGDisplayIsMain(lhs) != 0
        let rMain = CGDisplayIsMain(rhs) != 0
        if lMain != rMain { return lMain }
        return lhs < rhs
    }

    var result: [BridgeDisplayInfo] = []
    for (idx, did) in sortedIds.enumerated() {
        if idx >= 16 { break }
        let mode = CGDisplayCopyDisplayMode(did)
        let pixelW = UInt32(mode?.pixelWidth ?? CGDisplayPixelsWide(did))
        let pixelH = UInt32(mode?.pixelHeight ?? CGDisplayPixelsHigh(did))
        let logicalW = max(Double(CGDisplayBounds(did).width), 1.0)
        let fallbackScale = max(Double(pixelW) / logicalW, 1.0)

        let info = screenNames[did]
        let fallbackName = CGDisplayIsMain(did) != 0 ? "Primary Display" : "Display \(idx + 1)"
        let trimmedName = info?.0.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let name = trimmedName.isEmpty ? fallbackName : trimmedName
        let scale = info?.1 ?? fallbackScale

        result.append(
            BridgeDisplayInfo(
                id: did,
                index: UInt8(idx),
                name: name,
                width: max(pixelW, 16),
                height: max(pixelH, 16),
                scaleFactor: scale,
                primary: CGDisplayIsMain(did) != 0
            )
        )
    }

    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(result),
          let str = String(data: data, encoding: .utf8)
    else {
        return strdup("[]")
    }
    return strdup(str)
}

// MARK: - ScreenCaptureKit Zero-Copy Capture Stream

/// C callback delivered on every completed video frame or stream error.
/// `retained_pixel_buffer`: owned `CVPixelBufferRef` (`CFRelease` via `kettu_rd_macos_pixel_buffer_release`).
/// `dirty_state`: `-1` = unknown (fallback hash), `0` = unchanged, `1` = dirty rects present.
/// `status`: `0` = ok, `1` = permission lost / stream stopped.
public typealias CaptureFrameCallback = @convention(c) (
    UnsafeMutableRawPointer?, // user_data
    UnsafeMutableRawPointer?, // retained_pixel_buffer
    UInt32,                   // width
    UInt32,                   // height
    UInt64,                   // timestamp_us
    Int32,                    // dirty_state (-1 = unknown, 0 = unchanged, 1 = dirty)
    Bool,                     // cursor_included
    Int32                     // status (0 = ok, 1 = permission_lost/stopped)
) -> Void

/// How many pictures can be out at once. Capture stops while all of them are held.
private let captureBuffers = 3

private final class SCCaptureSession: NSObject, SCStreamOutput, SCStreamDelegate {
    private let queue = DispatchQueue(label: "sh.kettu.rd.capture", qos: .userInteractive)
    private let callback: CaptureFrameCallback
    private let callbackLock = NSLock()
    private var userData: UnsafeMutableRawPointer?
    private var callbackInvalidated = false
    private let lock = NSLock()
    private var stream: SCStream?
    private var stopped = false
    private var startAttemptId: UInt64 = 0
    private var targetDisplayId: CGDirectDisplayID
    private var targetWidth: Int
    private var targetHeight: Int
    private var targetFps: Int
    private var showsCursor: Bool
    private var emittedFirstFrame = false

    init(
        displayId: CGDirectDisplayID,
        width: Int,
        height: Int,
        fps: Int,
        showsCursor: Bool,
        callback: CaptureFrameCallback,
        userData: UnsafeMutableRawPointer?
    ) {
        self.targetDisplayId = displayId
        self.targetWidth = max(width & ~1, 16)
        self.targetHeight = max(height & ~1, 16)
        self.targetFps = max(fps, 1)
        self.showsCursor = showsCursor
        self.callback = callback
        self.userData = userData
        super.init()
    }

    deinit {
        stop()
    }

    func start() -> Bool {
        guard CGPreflightScreenCaptureAccess() else {
            return false
        }
        lock.lock()
        if stopped {
            lock.unlock()
            return false
        }
        startAttemptId &+= 1
        let attempt = startAttemptId
        emittedFirstFrame = false
        lock.unlock()

        let sem = DispatchSemaphore(value: 0)
        let resultLock = NSLock()
        var startedOk = false

        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { [weak self] content, error in
            guard let self else {
                sem.signal()
                return
            }
            self.lock.lock()
            let stillActive = !self.stopped && self.startAttemptId == attempt
            let desiredDisplayId = self.targetDisplayId
            self.lock.unlock()
            guard stillActive else {
                sem.signal()
                return
            }
            if let error {
                fputs("[kettu-remote-desktop] SCShareableContent error: \(error.localizedDescription)\n", stderr)
                sem.signal()
                return
            }
            guard let content, !content.displays.isEmpty else {
                fputs("[kettu-remote-desktop] SCShareableContent returned 0 displays\n", stderr)
                sem.signal()
                return
            }
            let display = content.displays.first(where: { $0.displayID == desiredDisplayId })
                ?? content.displays[0]

            let filter = SCContentFilter(display: display, excludingWindows: [])
            let cfg = self.makeConfig()
            let scStream = SCStream(filter: filter, configuration: cfg, delegate: self)
            do {
                try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
            } catch {
                fputs("[kettu-remote-desktop] SCStream.addStreamOutput error: \(error.localizedDescription)\n", stderr)
                sem.signal()
                return
            }

            scStream.startCapture { [weak self] startErr in
                if let startErr {
                    fputs("[kettu-remote-desktop] SCStream.startCapture error: \(startErr.localizedDescription)\n", stderr)
                } else if let self {
                    var shouldStopOrphan = false
                    self.lock.lock()
                    if !self.stopped && self.startAttemptId == attempt {
                        self.stream = scStream
                        resultLock.lock()
                        startedOk = true
                        resultLock.unlock()
                    } else {
                        shouldStopOrphan = true
                    }
                    self.lock.unlock()
                    if shouldStopOrphan {
                        scStream.stopCapture { _ in }
                    }
                }
                sem.signal()
            }
        }

        let waitResult = sem.wait(timeout: .now() + .seconds(5))
        resultLock.lock()
        let ok = (waitResult == .success) && startedOk
        resultLock.unlock()
        if !ok {
            // Invalidate this attempt so any late SCShareableContent/startCapture completion stops
            // its stream immediately instead of leaving an orphan capture session running.
            lock.lock()
            if startAttemptId == attempt {
                startAttemptId &+= 1
            }
            let orphan = (waitResult == .timedOut) ? stream : nil
            if orphan != nil {
                stream = nil
            }
            lock.unlock()
            if let orphan {
                orphan.stopCapture { _ in }
            }
        }
        return ok
    }

    func reconfigure(displayId: CGDirectDisplayID, width: Int, height: Int, fps: Int, showsCursor: Bool) -> Bool {
        lock.lock()
        let isStopped = stopped
        let currentStream = stream
        let displayChanged = displayId != targetDisplayId
        targetDisplayId = displayId
        targetWidth = max(width & ~1, 16)
        targetHeight = max(height & ~1, 16)
        targetFps = max(fps, 1)
        self.showsCursor = showsCursor
        emittedFirstFrame = false
        lock.unlock()

        if isStopped { return false }
        guard let currentStream else {
            return start()
        }

        if displayChanged {
            stopStreamOnly()
            return start()
        }

        let sem = DispatchSemaphore(value: 0)
        let resultLock = NSLock()
        var ok = false
        currentStream.updateConfiguration(makeConfig()) { err in
            resultLock.lock()
            ok = (err == nil)
            resultLock.unlock()
            sem.signal()
        }
        let waitResult = sem.wait(timeout: .now() + .seconds(3))
        resultLock.lock()
        let succeeded = (waitResult == .success) && ok
        resultLock.unlock()
        return succeeded
    }

    func stop() {
        // Fence and clear `userData` BEFORE stopping the SCStream so no in-flight or late
        // ScreenCaptureKit callback can dereference Rust's `ctx_ptr` after destroy returns.
        callbackLock.lock()
        callbackInvalidated = true
        userData = nil
        callbackLock.unlock()

        lock.lock()
        stopped = true
        startAttemptId &+= 1
        let current = stream
        stream = nil
        lock.unlock()

        if let current {
            let sem = DispatchSemaphore(value: 0)
            current.stopCapture { _ in sem.signal() }
            _ = sem.wait(timeout: .now() + .seconds(2))
        }
    }

    private func stopStreamOnly() {
        lock.lock()
        startAttemptId &+= 1
        let current = stream
        stream = nil
        lock.unlock()
        if let current {
            let sem = DispatchSemaphore(value: 0)
            current.stopCapture { _ in sem.signal() }
            _ = sem.wait(timeout: .now() + .seconds(2))
        }
    }

    private func makeConfig() -> SCStreamConfiguration {
        lock.lock()
        let w = targetWidth
        let h = targetHeight
        let fps = targetFps
        let showCur = showsCursor
        lock.unlock()

        let cfg = SCStreamConfiguration()
        cfg.width = w
        cfg.height = h
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(fps, 1)))
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = showCur
        cfg.queueDepth = captureBuffers
        cfg.capturesAudio = false
        return cfg
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .screen, CMSampleBufferIsValid(sampleBuffer) else { return }

        lock.lock()
        let isStopped = stopped
        let cursorIncluded = showsCursor
        let wasFirstEmitted = emittedFirstFrame
        lock.unlock()
        if isStopped { return }

        var dirtyState: Int32 = -1
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let first = attachments.first
        {
            if let statusRaw = first[.status] as? Int,
               let frameStatus = SCFrameStatus(rawValue: statusRaw),
               frameStatus != .complete
            {
                return
            }

            // Leverage `SCStreamFrameInfo.dirtyRects` so static/unchanged frames bypass CPU pixel
            // hashing and full-frame copies completely.
            if wasFirstEmitted, let rawDirty = first[.dirtyRects] as? [Any] {
                var anyNonEmpty = false
                for item in rawDirty {
                    if let dict = item as? NSDictionary,
                       let rect = CGRect(dictionaryRepresentation: dict as CFDictionary),
                       !rect.isEmpty && rect.size.width > 0 && rect.size.height > 0
                    {
                        anyNonEmpty = true
                        break
                    }
                }
                dirtyState = anyNonEmpty ? 1 : 0
                if dirtyState == 0 {
                    return
                }
            }
        }

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        if !wasFirstEmitted {
            lock.lock()
            emittedFirstFrame = true
            lock.unlock()
            dirtyState = 1
        }

        let width = UInt32(CVPixelBufferGetWidth(pixelBuffer))
        let height = UInt32(CVPixelBufferGetHeight(pixelBuffer))
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let tsUs: UInt64
        if CMTIME_IS_VALID(pts) && pts.timescale > 0 {
            let sec = CMTimeGetSeconds(pts)
            tsUs = sec > 0 ? UInt64(sec * 1_000_000.0) : monotonicMicros()
        } else {
            tsUs = monotonicMicros()
        }

        // Hold `callbackLock` across the non-blocking Rust trampoline so `stop()` cannot return
        // and free `userData` while this callback is executing, and only retain `pixelBuffer`
        // once confirmed active so cancelled frames never leak.
        callbackLock.lock()
        defer { callbackLock.unlock() }
        guard !callbackInvalidated, let ud = userData else { return }
        let retainedPtr = Unmanaged.passRetained(pixelBuffer).toOpaque()
        callback(ud, retainedPtr, width, height, tsUs, dirtyState, cursorIncluded, 0)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        callbackLock.lock()
        defer { callbackLock.unlock() }
        guard !callbackInvalidated, let ud = userData else { return }
        callback(ud, nil, 0, 0, monotonicMicros(), -1, true, 1)
    }
}

private func monotonicMicros() -> UInt64 {
    UInt64(DispatchTime.now().uptimeNanoseconds / 1_000)
}

@_cdecl("kettu_rd_macos_capture_create")
public func kettu_rd_macos_capture_create(
    _ displayId: UInt32,
    _ width: UInt32,
    _ height: UInt32,
    _ fps: UInt32,
    _ showsCursor: Bool,
    _ callback: CaptureFrameCallback,
    _ userData: UnsafeMutableRawPointer?
) -> UnsafeMutableRawPointer? {
    let session = SCCaptureSession(
        displayId: displayId,
        width: Int(width),
        height: Int(height),
        fps: Int(fps),
        showsCursor: showsCursor,
        callback: callback,
        userData: userData
    )
    guard session.start() else {
        session.stop()
        return nil
    }
    return Unmanaged.passRetained(session).toOpaque()
}

@_cdecl("kettu_rd_macos_capture_reconfigure")
public func kettu_rd_macos_capture_reconfigure(
    _ handle: UnsafeMutableRawPointer?,
    _ displayId: UInt32,
    _ width: UInt32,
    _ height: UInt32,
    _ fps: UInt32,
    _ showsCursor: Bool
) -> Bool {
    guard let handle else { return false }
    let session = Unmanaged<SCCaptureSession>.fromOpaque(handle).takeUnretainedValue()
    return session.reconfigure(
        displayId: displayId,
        width: Int(width),
        height: Int(height),
        fps: Int(fps),
        showsCursor: showsCursor
    )
}

@_cdecl("kettu_rd_macos_capture_destroy")
public func kettu_rd_macos_capture_destroy(_ handle: UnsafeMutableRawPointer?) {
    guard let handle else { return }
    let session = Unmanaged<SCCaptureSession>.fromOpaque(handle).takeRetainedValue()
    withExtendedLifetime(session) {
        session.stop()
    }
}

// MARK: - VideoToolbox Truly Asynchronous Hardware H.264 Encoder

/// Persistent asynchronous C callback invoked by VideoToolbox when an encoded access unit is ready.
/// `status == 0` indicates valid encoded output; non-zero indicates encoder error or dropped frame.
public typealias VTEncodedCallback = @convention(c) (
    UnsafeMutableRawPointer?, // user_data
    UInt64,                   // frame_tag
    UnsafePointer<UInt8>?,    // avcc_sample_ptr (4-byte BE length-prefixed AVCC access unit)
    Int,                      // avcc_sample_len
    UnsafePointer<UInt8>?,    // sps_ptr (nullable when not keyframe)
    Int,                      // sps_len
    UnsafePointer<UInt8>?,    // pps_ptr (nullable when not keyframe)
    Int,                      // pps_len
    Bool,                     // is_keyframe
    Bool,                     // is_hardware
    Int32                     // status (0 = ok)
) -> Void

/// Thread-safe leaf callback state shared between `VTH264Encoder` and each in-flight
/// VideoToolbox output handler closure.
///
/// Holding no back-reference to `VTH264Encoder` or `VTCompressionSession` guarantees zero
/// retain cycles and removes all `unowned` references from async CoreMedia callbacks.
/// Synchronizing `invalidate()` and `emit(...)` on `lock` (never held across
/// `VTCompressionSessionInvalidate`) ensures Rust can safely free `userData` immediately
/// after `kettu_rd_macos_vt_destroy` returns without risking use-after-free or deadlock.
private final class VTCallbackState: @unchecked Sendable {
    private let lock = NSLock()
    private let callback: VTEncodedCallback
    private let isHardware: Bool
    private var userData: UnsafeMutableRawPointer?
    private var invalidated: Bool = false
    private var inFlight = 0

    init(callback: VTEncodedCallback, userData: UnsafeMutableRawPointer?, isHardware: Bool) {
        self.callback = callback
        self.userData = userData
        self.isHardware = isHardware
    }

    var isInvalidated: Bool {
        lock.lock()
        let value = invalidated
        lock.unlock()
        return value
    }

    func invalidate() {
        lock.lock()
        invalidated = true
        userData = nil
        lock.unlock()
    }

    private func emit(
        frameTag: UInt64,
        avccPtr: UnsafePointer<UInt8>?,
        avccLen: Int,
        spsPtr: UnsafePointer<UInt8>?,
        spsLen: Int,
        ppsPtr: UnsafePointer<UInt8>?,
        ppsLen: Int,
        isKeyframe: Bool,
        status: Int32
    ) {
        lock.lock()
        defer { lock.unlock() }
        guard !invalidated else { return }
        callback(
            userData,
            frameTag,
            avccPtr,
            avccLen,
            spsPtr,
            spsLen,
            ppsPtr,
            ppsLen,
            isKeyframe,
            isHardware,
            status
        )
    }

    /// A picture goes to the encoder; says how many it holds with this one.
    func handedOver() -> Int {
        lock.lock()
        defer { lock.unlock() }
        inFlight += 1
        return inFlight
    }

    /// The encoder is done with a picture.
    func givenBack() {
        lock.lock()
        inFlight -= 1
        lock.unlock()
    }

    func handleEncodedSample(
        frameTag: UInt64,
        status: OSStatus,
        infoFlags: VTEncodeInfoFlags,
        sampleBuffer: CMSampleBuffer?
    ) {
        if isInvalidated {
            return
        }

        if status == noErr && (infoFlags.contains(.frameDropped) || sampleBuffer == nil) {
            // Benign rate-control drop (encoder reference chain remains intact): status = 1.
            emit(
                frameTag: frameTag,
                avccPtr: nil,
                avccLen: 0,
                spsPtr: nil,
                spsLen: 0,
                ppsPtr: nil,
                ppsLen: 0,
                isKeyframe: false,
                status: 1
            )
            return
        }
        guard status == noErr, let sampleBuffer, CMSampleBufferDataIsReady(sampleBuffer) else {
            emit(
                frameTag: frameTag,
                avccPtr: nil,
                avccLen: 0,
                spsPtr: nil,
                spsLen: 0,
                ppsPtr: nil,
                ppsLen: 0,
                isKeyframe: false,
                status: status == noErr ? -1 : status
            )
            return
        }

        var isKeyframe = true
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
           let first = attachments.first,
           let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool
        {
            isKeyframe = !notSync
        }

        var spsPtr: UnsafePointer<UInt8>? = nil
        var spsLen: Int = 0
        var ppsPtr: UnsafePointer<UInt8>? = nil
        var ppsLen: Int = 0

        if let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer) {
            var nalHeaderLen: Int32 = 4
            var paramCount: Int = 0
            let spsOk = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                formatDesc,
                parameterSetIndex: 0,
                parameterSetPointerOut: &spsPtr,
                parameterSetSizeOut: &spsLen,
                parameterSetCountOut: &paramCount,
                nalUnitHeaderLengthOut: &nalHeaderLen
            )
            if spsOk == noErr && paramCount >= 2 {
                _ = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    formatDesc,
                    parameterSetIndex: 1,
                    parameterSetPointerOut: &ppsPtr,
                    parameterSetSizeOut: &ppsLen,
                    parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil
                )
            } else {
                spsPtr = nil
                spsLen = 0
            }
        }

        guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else {
            emit(
                frameTag: frameTag,
                avccPtr: nil,
                avccLen: 0,
                spsPtr: nil,
                spsLen: 0,
                ppsPtr: nil,
                ppsLen: 0,
                isKeyframe: false,
                status: -2
            )
            return
        }
        var totalLen: Int = 0
        var dataPtr: UnsafeMutablePointer<CChar>?
        let blockStatus = CMBlockBufferGetDataPointer(
            blockBuffer,
            atOffset: 0,
            lengthAtOffsetOut: nil,
            totalLengthOut: &totalLen,
            dataPointerOut: &dataPtr
        )
        guard blockStatus == kCMBlockBufferNoErr, totalLen > 0 else {
            emit(
                frameTag: frameTag,
                avccPtr: nil,
                avccLen: 0,
                spsPtr: nil,
                spsLen: 0,
                ppsPtr: nil,
                ppsLen: 0,
                isKeyframe: false,
                status: -3
            )
            return
        }

        if let dataPtr, CMBlockBufferIsRangeContiguous(blockBuffer, atOffset: 0, length: totalLen) {
            dataPtr.withMemoryRebound(to: UInt8.self, capacity: totalLen) { u8Ptr in
                emit(
                    frameTag: frameTag,
                    avccPtr: u8Ptr,
                    avccLen: totalLen,
                    spsPtr: spsPtr,
                    spsLen: spsLen,
                    ppsPtr: ppsPtr,
                    ppsLen: ppsLen,
                    isKeyframe: isKeyframe,
                    status: 0
                )
            }
        } else {
            var contiguous = [UInt8](repeating: 0, count: totalLen)
            if CMBlockBufferCopyDataBytes(blockBuffer, atOffset: 0, dataLength: totalLen, destination: &contiguous) == kCMBlockBufferNoErr {
                contiguous.withUnsafeBufferPointer { buf in
                    emit(
                        frameTag: frameTag,
                        avccPtr: buf.baseAddress,
                        avccLen: totalLen,
                        spsPtr: spsPtr,
                        spsLen: spsLen,
                        ppsPtr: ppsPtr,
                        ppsLen: ppsLen,
                        isKeyframe: isKeyframe,
                        status: 0
                    )
                }
            } else {
                emit(
                    frameTag: frameTag,
                    avccPtr: nil,
                    avccLen: 0,
                    spsPtr: nil,
                    spsLen: 0,
                    ppsPtr: nil,
                    ppsLen: 0,
                    isKeyframe: false,
                    status: -4
                )
            }
        }
    }
}

private final class VTH264Encoder {
    let width: Int32
    let height: Int32
    let isHardware: Bool
    private let callbackState: VTCallbackState
    private let sessionLock = NSLock()
    private var session: VTCompressionSession?
    private var pixelBufferPool: CVPixelBufferPool?
    private var lastPtsUs: UInt64 = 0
    private var nominalBitrateBps: UInt32
    private var refineBoostActive: Bool = false

    private static func copyCFProperty(_ session: VTCompressionSession, key: CFString) -> CFTypeRef? {
        var unmanaged: Unmanaged<CFTypeRef>?
        let status = withUnsafeMutablePointer(to: &unmanaged) { ptr in
            VTSessionCopyProperty(
                session,
                key: key,
                allocator: kCFAllocatorDefault,
                valueOut: ptr
            )
        }
        guard status == noErr else {
            return nil
        }
        return unmanaged?.takeRetainedValue()
    }

    private static func copyBoolProperty(_ session: VTCompressionSession, key: CFString) -> Bool? {
        guard let val = copyCFProperty(session, key: key) else {
            return nil
        }
        if CFGetTypeID(val) == CFBooleanGetTypeID() {
            return CFBooleanGetValue((val as! CFBoolean))
        }
        if let num = val as? NSNumber {
            return num.boolValue
        }
        return nil
    }

    private static func copyStringProperty(_ session: VTCompressionSession, key: CFString) -> String? {
        guard let val = copyCFProperty(session, key: key) else {
            return nil
        }
        return val as? String
    }

    init?(
        width: UInt32,
        height: UInt32,
        fps: UInt32,
        bitrateBps: UInt32,
        callback: VTEncodedCallback,
        userData: UnsafeMutableRawPointer?
    ) {
        self.width = Int32(max(width & ~1, 16))
        self.height = Int32(max(height & ~1, 16))
        self.nominalBitrateBps = min(max(bitrateBps, 200_000), 40_000_000)

        let srcAttrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: Int(self.width),
            kCVPixelBufferHeightKey: Int(self.height),
            kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        ]

        var created: VTCompressionSession?
        var status: OSStatus = kVTCouldNotFindVideoEncoderErr
        var requiredHardware = false

        // 1. Prefer hardware-accelerated low-latency rate control (Apple Silicon RTVC / macOS 11.3+).
        if #available(macOS 11.3, *) {
            let hwLowLatencySpec: [CFString: Any] = [
                kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: kCFBooleanTrue!,
                kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: kCFBooleanTrue!,
                kVTVideoEncoderSpecification_EnableLowLatencyRateControl: kCFBooleanTrue!,
            ]
            status = VTCompressionSessionCreate(
                allocator: kCFAllocatorDefault,
                width: self.width,
                height: self.height,
                codecType: kCMVideoCodecType_H264,
                encoderSpecification: hwLowLatencySpec as CFDictionary,
                imageBufferAttributes: srcAttrs as CFDictionary,
                compressedDataAllocator: nil,
                outputCallback: nil,
                refcon: nil,
                compressionSessionOut: &created
            )
            if status == noErr && created != nil {
                requiredHardware = true
            }
        }

        // 2. Hardware-accelerated H.264 without low-latency rate control (older hardware encoders).
        if status != noErr || created == nil {
            let hwSpec: [CFString: Any] = [
                kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: kCFBooleanTrue!,
                kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: kCFBooleanTrue!,
            ]
            created = nil
            status = VTCompressionSessionCreate(
                allocator: kCFAllocatorDefault,
                width: self.width,
                height: self.height,
                codecType: kCMVideoCodecType_H264,
                encoderSpecification: hwSpec as CFDictionary,
                imageBufferAttributes: srcAttrs as CFDictionary,
                compressedDataAllocator: nil,
                outputCallback: nil,
                refcon: nil,
                compressionSessionOut: &created
            )
            if status == noErr && created != nil {
                requiredHardware = true
            }
        }

        // 3. Fallback without RequireHardwareAcceleratedVideoEncoder on virtualized software-only macOS hosts.
        if status != noErr || created == nil {
            let fallbackSpec: [CFString: Any] = [
                kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: kCFBooleanTrue!,
            ]
            created = nil
            requiredHardware = false
            status = VTCompressionSessionCreate(
                allocator: kCFAllocatorDefault,
                width: self.width,
                height: self.height,
                codecType: kCMVideoCodecType_H264,
                encoderSpecification: fallbackSpec as CFDictionary,
                imageBufferAttributes: srcAttrs as CFDictionary,
                compressedDataAllocator: nil,
                outputCallback: nil,
                refcon: nil,
                compressionSessionOut: &created
            )
        }

        guard status == noErr, let vt = created else {
            return nil
        }

        // Configure ultra-low-latency, zero-B-frame, zero-reordering, zero-delay-count real-time H.264.
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 0))
        if #available(macOS 11.0, *) {
            VTSessionSetProperty(
                vt,
                key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality,
                value: kCFBooleanTrue
            )
        }
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_ProfileLevel,
            value: kVTProfileLevel_H264_Main_AutoLevel
        )
        let clampedFps = max(Int(fps), 1)
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_ExpectedFrameRate,
            value: NSNumber(value: clampedFps)
        )
        // Disable fixed 5-second periodic IDR storms; keyframes are driven explicitly by session events.
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_MaxKeyFrameInterval,
            value: NSNumber(value: 1_000_000)
        )
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
            value: NSNumber(value: 0.0)
        )

        Self.applyBitrateProperties(vt: vt, bitrateBps: self.nominalBitrateBps)
        VTCompressionSessionPrepareToEncodeFrames(vt)

        // Query hardware acceleration status AFTER configuring properties and preparing the session.
        // Note: Apple Silicon's hardware low-latency RTVC encoder (`...h264.rtvc`) returns
        // `kVTPropertyNotSupportedErr` for `UsingHardwareAcceleratedVideoEncoder`, even when created
        // with `RequireHardwareAcceleratedVideoEncoder = true`; verify via `requiredHardware` + `EncoderID`.
        let hwUsed: Bool
        if let reportedHw = Self.copyBoolProperty(
            vt,
            key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder
        ) {
            hwUsed = reportedHw
        } else if requiredHardware {
            let encoderId = Self.copyStringProperty(vt, key: kVTVideoEncoderSpecification_EncoderID) ?? ""
            hwUsed = !encoderId.lowercased().hasSuffix(".sw")
        } else {
            hwUsed = false
        }

        self.isHardware = hwUsed
        self.callbackState = VTCallbackState(callback: callback, userData: userData, isHardware: hwUsed)
        self.session = vt
        self.pixelBufferPool = VTCompressionSessionGetPixelBufferPool(vt)
    }

    /// Synchronously fences callbacks and tears down the underlying `VTCompressionSession`.
    /// Must be invoked explicitly before dropping the final strong reference to `VTH264Encoder`
    /// so `VTCompressionSessionInvalidate` drains in-flight callbacks outside `deinit` and
    /// guarantees Rust can safely free `userData` immediately after destroy returns.
    func invalidate() {
        // Fence callback delivery BEFORE calling VTCompressionSessionInvalidate (without holding
        // `callbackState`'s lock across invalidation) so any in-flight callback already inside Rust
        // finishes first and subsequent in-flight/tail callbacks bail out immediately.
        callbackState.invalidate()

        sessionLock.lock()
        let vt = session
        session = nil
        pixelBufferPool = nil
        sessionLock.unlock()

        if let vt {
            VTCompressionSessionInvalidate(vt)
        }
    }

    deinit {
        invalidate()
    }

    private static func applyBitrateProperties(
        vt: VTCompressionSession,
        bitrateBps: UInt32,
        burstMultiplier: Double = 1.5,
        windowSec: Double = 1.0
    ) {
        let clamped = min(max(Int(bitrateBps), 200_000), 40_000_000)
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_AverageBitRate,
            value: NSNumber(value: clamped)
        )
        // Use a 1.0 s window with burst headroom so high-bitrate 1440p/2160p Retina keyframes
        // and static-screen sharpen frames are not clipped by an overly tight rate cap.
        let bytesPerWindow = (Double(clamped) / 8.0) * burstMultiplier * windowSec
        let limits: [NSNumber] = [NSNumber(value: bytesPerWindow), NSNumber(value: windowSec)]
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_DataRateLimits,
            value: limits as CFArray
        )
    }

    func updateBitrate(_ bitrateBps: UInt32) {
        sessionLock.lock()
        let vt = session
        sessionLock.unlock()
        guard let vt else { return }
        let clamped = min(max(bitrateBps, 200_000), 40_000_000)
        if clamped == nominalBitrateBps && !refineBoostActive {
            return
        }
        nominalBitrateBps = clamped
        refineBoostActive = false
        Self.applyBitrateProperties(vt: vt, bitrateBps: clamped)
    }

    /// Submits a `CVPixelBuffer` directly into VideoToolbox asynchronously (zero CPU copy, and with a
    /// hardware encoder zero `VTCompressionSessionCompleteFrames` stall).
    func encodePixelBufferAsync(
        pixelBuffer: CVPixelBuffer,
        timestampUs: UInt64,
        forceKeyframe: Bool,
        qualityRefine: Bool,
        frameTag: UInt64
    ) -> Bool {
        sessionLock.lock()
        let vt = session
        sessionLock.unlock()
        guard let vt, !callbackState.isInvalidated else { return false }
        let pbW = Int32(CVPixelBufferGetWidth(pixelBuffer))
        let pbH = Int32(CVPixelBufferGetHeight(pixelBuffer))
        guard pbW == self.width && pbH == self.height else { return false }

        if qualityRefine && !forceKeyframe {
            let doubled = UInt64(nominalBitrateBps) * 2
            let boosted = UInt32(min(max(doubled, 4_000_000), 40_000_000))
            Self.applyBitrateProperties(
                vt: vt,
                bitrateBps: boosted,
                burstMultiplier: 2.0,
                windowSec: 1.0
            )
            refineBoostActive = true
        } else if refineBoostActive {
            Self.applyBitrateProperties(vt: vt, bitrateBps: nominalBitrateBps)
            refineBoostActive = false
        }

        var frameProps: CFDictionary?
        if forceKeyframe {
            frameProps = [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary
        }

        let safeTsUs = timestampUs > lastPtsUs ? timestampUs : (lastPtsUs + 1_000)
        lastPtsUs = safeTsUs
        let pts = CMTime(value: CMTimeValue(safeTsUs), timescale: 1_000_000)

        // Capture ONLY the leaf `VTCallbackState`, `frameTag`, and `pixelBuffer` — NEVER `self` or
        // an `unowned` reference. VideoToolbox releases the block automatically on completion,
        // synchronous error, or `VTCompressionSessionInvalidate`, preventing leaks and aborts.
        let state = callbackState
        let held = state.handedOver()
        let encodeStatus = VTCompressionSessionEncodeFrame(
            vt,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: .invalid,
            frameProperties: frameProps,
            infoFlagsOut: nil
        ) { status, infoFlags, sampleBuffer in
            state.givenBack()
            withExtendedLifetime(pixelBuffer) {
                state.handleEncodedSample(
                    frameTag: frameTag,
                    status: status,
                    infoFlags: infoFlags,
                    sampleBuffer: sampleBuffer
                )
            }
        }
        guard encodeStatus == noErr else {
            state.givenBack()
            return false
        }
        // The software encoder, the only one on some Macs, keeps every picture back until it is told
        // to finish it. Another one that holds all there are would stop the capture as well.
        if !isHardware || held >= captureBuffers {
            VTCompressionSessionCompleteFrames(vt, untilPresentationTimeStamp: pts)
        }
        return true
    }

    func encodeBGRAAsync(
        data: UnsafePointer<UInt8>,
        width: UInt32,
        height: UInt32,
        stride: Int,
        timestampUs: UInt64,
        forceKeyframe: Bool,
        qualityRefine: Bool,
        frameTag: UInt64
    ) -> Bool {
        guard Int32(width) == self.width, Int32(height) == self.height else { return false }

        sessionLock.lock()
        let pool = pixelBufferPool
        sessionLock.unlock()

        var pixelBuffer: CVPixelBuffer?
        if let pool {
            CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixelBuffer)
        }
        if pixelBuffer == nil {
            let attrs: [CFString: Any] = [
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
            ]
            CVPixelBufferCreate(
                kCFAllocatorDefault,
                Int(self.width),
                Int(self.height),
                kCVPixelFormatType_32BGRA,
                attrs as CFDictionary,
                &pixelBuffer
            )
        }
        guard let pb = pixelBuffer else { return false }

        CVPixelBufferLockBaseAddress(pb, [])
        if let dstBase = CVPixelBufferGetBaseAddress(pb) {
            let dstStride = CVPixelBufferGetBytesPerRow(pb)
            let copyRowBytes = min(Int(self.width) * 4, min(stride, dstStride))
            for y in 0..<Int(self.height) {
                memcpy(
                    dstBase.advanced(by: y * dstStride),
                    data.advanced(by: y * stride),
                    copyRowBytes
                )
            }
        }
        CVPixelBufferUnlockBaseAddress(pb, [])

        return encodePixelBufferAsync(
            pixelBuffer: pb,
            timestampUs: timestampUs,
            forceKeyframe: forceKeyframe,
            qualityRefine: qualityRefine,
            frameTag: frameTag
        )
    }
}

@_cdecl("kettu_rd_macos_vt_create")
public func kettu_rd_macos_vt_create(
    _ width: UInt32,
    _ height: UInt32,
    _ fps: UInt32,
    _ bitrateBps: UInt32,
    _ callback: VTEncodedCallback,
    _ userData: UnsafeMutableRawPointer?,
    _ outIsHardware: UnsafeMutablePointer<Bool>?
) -> UnsafeMutableRawPointer? {
    guard let encoder = VTH264Encoder(
        width: width,
        height: height,
        fps: fps,
        bitrateBps: bitrateBps,
        callback: callback,
        userData: userData
    ) else {
        return nil
    }
    outIsHardware?.pointee = encoder.isHardware
    return Unmanaged.passRetained(encoder).toOpaque()
}

@_cdecl("kettu_rd_macos_vt_update_bitrate")
public func kettu_rd_macos_vt_update_bitrate(
    _ handle: UnsafeMutableRawPointer?,
    _ bitrateBps: UInt32
) {
    guard let handle else { return }
    let encoder = Unmanaged<VTH264Encoder>.fromOpaque(handle).takeUnretainedValue()
    encoder.updateBitrate(bitrateBps)
}

@_cdecl("kettu_rd_macos_vt_encode_pixel_buffer")
public func kettu_rd_macos_vt_encode_pixel_buffer(
    _ handle: UnsafeMutableRawPointer?,
    _ pixelBufferPtr: UnsafeMutableRawPointer?,
    _ timestampUs: UInt64,
    _ forceKeyframe: Bool,
    _ qualityRefine: Bool,
    _ frameTag: UInt64
) -> Bool {
    guard let handle, let pixelBufferPtr else { return false }
    let encoder = Unmanaged<VTH264Encoder>.fromOpaque(handle).takeUnretainedValue()
    let pb = Unmanaged<CVPixelBuffer>.fromOpaque(pixelBufferPtr).takeUnretainedValue()
    return encoder.encodePixelBufferAsync(
        pixelBuffer: pb,
        timestampUs: timestampUs,
        forceKeyframe: forceKeyframe,
        qualityRefine: qualityRefine,
        frameTag: frameTag
    )
}

@_cdecl("kettu_rd_macos_vt_encode_bgra")
public func kettu_rd_macos_vt_encode_bgra(
    _ handle: UnsafeMutableRawPointer?,
    _ data: UnsafePointer<UInt8>?,
    _ width: UInt32,
    _ height: UInt32,
    _ stride: Int,
    _ timestampUs: UInt64,
    _ forceKeyframe: Bool,
    _ qualityRefine: Bool,
    _ frameTag: UInt64
) -> Bool {
    guard let handle, let data else { return false }
    let encoder = Unmanaged<VTH264Encoder>.fromOpaque(handle).takeUnretainedValue()
    return encoder.encodeBGRAAsync(
        data: data,
        width: width,
        height: height,
        stride: stride,
        timestampUs: timestampUs,
        forceKeyframe: forceKeyframe,
        qualityRefine: qualityRefine,
        frameTag: frameTag
    )
}

@_cdecl("kettu_rd_macos_vt_destroy")
public func kettu_rd_macos_vt_destroy(_ handle: UnsafeMutableRawPointer?) {
    guard let handle else { return }
    let encoder = Unmanaged<VTH264Encoder>.fromOpaque(handle).takeRetainedValue()
    withExtendedLifetime(encoder) {
        encoder.invalidate()
    }
}

// MARK: - ImageIO Accelerated Baseline JPEG Encoder

@_cdecl("kettu_rd_macos_encode_jpeg")
public func kettu_rd_macos_encode_jpeg(
    _ bgraData: UnsafePointer<UInt8>?,
    _ width: UInt32,
    _ height: UInt32,
    _ stride: Int,
    _ qualityPercent: UInt8,
    _ outLen: UnsafeMutablePointer<Int>?
) -> UnsafeMutablePointer<UInt8>? {
    guard let bgraData, let outLen, width > 0, height > 0, stride >= Int(width) * 4 else {
        return nil
    }
    let byteCount = stride * Int(height)
    let cfData = CFDataCreateWithBytesNoCopy(kCFAllocatorDefault, bgraData, byteCount, kCFAllocatorNull)
    guard let cfData, let provider = CGDataProvider(data: cfData) else { return nil }
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
    guard let cgImage = CGImage(
        width: Int(width),
        height: Int(height),
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: stride,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: bitmapInfo,
        provider: provider,
        decode: nil,
        shouldInterpolate: false,
        intent: .defaultIntent
    ) else {
        return nil
    }

    let mutableData = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(
        mutableData as CFMutableData,
        UTType.jpeg.identifier as CFString,
        1,
        nil
    ) else {
        return nil
    }
    let q = min(max(Double(qualityPercent) / 100.0, 0.1), 1.0)
    let props: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: q,
    ]
    CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
    guard CGImageDestinationFinalize(dest), mutableData.length > 0 else {
        return nil
    }

    let len = mutableData.length
    guard let raw = malloc(len)?.assumingMemoryBound(to: UInt8.self) else {
        return nil
    }
    memcpy(raw, mutableData.bytes, len)
    outLen.pointee = len
    return raw
}

// MARK: - CoreGraphics Input Injection & Cursor State

private func displayPoint(displayId: CGDirectDisplayID, normX: Double, normY: Double) -> CGPoint {
    let bounds = CGDisplayBounds(displayId)
    let cx = min(max(normX, 0.0), 1.0)
    let cy = min(max(normY, 0.0), 1.0)
    let x = bounds.origin.x + cx * max(bounds.size.width - 1.0, 0.0)
    let y = bounds.origin.y + cy * max(bounds.size.height - 1.0, 0.0)
    return CGPoint(x: x, y: y)
}

private func normalizePoint(displayId: CGDirectDisplayID, point: CGPoint) -> (Double, Double) {
    let bounds = CGDisplayBounds(displayId)
    let w = max(bounds.size.width, 1.0)
    let h = max(bounds.size.height, 1.0)
    let nx = min(max((point.x - bounds.origin.x) / w, 0.0), 1.0)
    let ny = min(max((point.y - bounds.origin.y) / h, 0.0), 1.0)
    return (nx, ny)
}

private func currentCursorPoint() -> CGPoint {
    CGEvent(source: nil)?.location ?? .zero
}

/// Maps `NSCursor.currentSystem` to wire shape ID:
/// 0=arrow, 1=ibeam, 2=pointingHand, 3=crosshair, 4=resizeHorizontal, 5=resizeVertical.
private func detectCursorShape() -> UInt8 {
    guard let cur = NSCursor.currentSystem else { return 0 }
    if cur == NSCursor.iBeam || cur == NSCursor.iBeamCursorForVerticalLayout { return 1 }
    if cur == NSCursor.pointingHand { return 2 }
    if cur == NSCursor.crosshair { return 3 }
    if cur == NSCursor.resizeLeftRight || cur == NSCursor.resizeLeft || cur == NSCursor.resizeRight { return 4 }
    if cur == NSCursor.resizeUpDown || cur == NSCursor.resizeUp || cur == NSCursor.resizeDown { return 5 }
    return 0
}

@_cdecl("kettu_rd_macos_cursor_state")
public func kettu_rd_macos_cursor_state(
    _ displayId: UInt32,
    _ outX: UnsafeMutablePointer<Double>?,
    _ outY: UnsafeMutablePointer<Double>?,
    _ outVisible: UnsafeMutablePointer<Bool>?,
    _ outShape: UnsafeMutablePointer<UInt8>?
) -> Bool {
    let pt = currentCursorPoint()
    let (nx, ny) = normalizePoint(displayId: displayId, point: pt)
    let (visible, shape) = runOnMainIfActive {
        (NSCursor.currentSystem != nil, detectCursorShape())
    }
    outX?.pointee = nx
    outY?.pointee = ny
    outVisible?.pointee = visible
    outShape?.pointee = shape
    return true
}

@_cdecl("kettu_rd_macos_mouse_move")
public func kettu_rd_macos_mouse_move(
    _ displayId: UInt32,
    _ normX: Double,
    _ normY: Double,
    _ draggingButton: Int32
) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let pt = displayPoint(displayId: displayId, normX: normX, normY: normY)
    let (eventType, mouseBtn): (CGEventType, CGMouseButton) = {
        switch draggingButton {
        case 0: return (.leftMouseDragged, .left)
        case 1: return (.rightMouseDragged, .right)
        case 2: return (.otherMouseDragged, .center)
        default: return (.mouseMoved, .left)
        }
    }()
    guard let ev = CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: pt, mouseButton: mouseBtn) else {
        return false
    }
    ev.post(tap: .cghidEventTap)
    return true
}

@_cdecl("kettu_rd_macos_mouse_move_rel")
public func kettu_rd_macos_mouse_move_rel(
    _ displayId: UInt32,
    _ dx: Double,
    _ dy: Double,
    _ draggingButton: Int32,
    _ outNormX: UnsafeMutablePointer<Double>?,
    _ outNormY: UnsafeMutablePointer<Double>?
) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let bounds = CGDisplayBounds(displayId)
    let cur = currentCursorPoint()
    let nextX = min(max(cur.x + dx, bounds.minX), bounds.maxX - 1.0)
    let nextY = min(max(cur.y + dy, bounds.minY), bounds.maxY - 1.0)
    let pt = CGPoint(x: nextX, y: nextY)

    let (eventType, mouseBtn): (CGEventType, CGMouseButton) = {
        switch draggingButton {
        case 0: return (.leftMouseDragged, .left)
        case 1: return (.rightMouseDragged, .right)
        case 2: return (.otherMouseDragged, .center)
        default: return (.mouseMoved, .left)
        }
    }()
    guard let ev = CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: pt, mouseButton: mouseBtn) else {
        return false
    }
    ev.setIntegerValueField(.mouseEventDeltaX, value: Int64(dx.rounded()))
    ev.setIntegerValueField(.mouseEventDeltaY, value: Int64(dy.rounded()))
    ev.post(tap: .cghidEventTap)

    let (nx, ny) = normalizePoint(displayId: displayId, point: pt)
    outNormX?.pointee = nx
    outNormY?.pointee = ny
    return true
}

/// `button`: 0=left, 1=right, 2=middle.
/// `action`: 0=down, 1=up, 2=click, 3=doubleClick.
@_cdecl("kettu_rd_macos_mouse_button")
public func kettu_rd_macos_mouse_button(
    _ displayId: UInt32,
    _ button: UInt8,
    _ action: UInt8,
    _ hasPos: Bool,
    _ normX: Double,
    _ normY: Double,
    _ modifierFlags: UInt64
) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let pt = hasPos ? displayPoint(displayId: displayId, normX: normX, normY: normY) : currentCursorPoint()
    let (downType, upType, cgBtn): (CGEventType, CGEventType, CGMouseButton) = {
        switch button {
        case 1: return (.rightMouseDown, .rightMouseUp, .right)
        case 2: return (.otherMouseDown, .otherMouseUp, .center)
        default: return (.leftMouseDown, .leftMouseUp, .left)
        }
    }()
    let flags = CGEventFlags(rawValue: modifierFlags)

    func post(_ type: CGEventType, clickState: Int64) -> Bool {
        guard let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: pt, mouseButton: cgBtn) else {
            return false
        }
        if modifierFlags != 0 {
            ev.flags = flags
        }
        if clickState > 0 {
            ev.setIntegerValueField(.mouseEventClickState, value: clickState)
        }
        ev.post(tap: .cghidEventTap)
        return true
    }

    switch action {
    case 0: // down
        return post(downType, clickState: 1)
    case 1: // up
        return post(upType, clickState: 1)
    case 2: // click
        return post(downType, clickState: 1) && post(upType, clickState: 1)
    case 3: // doubleClick
        return post(downType, clickState: 1)
            && post(upType, clickState: 1)
            && post(downType, clickState: 2)
            && post(upType, clickState: 2)
    default:
        return false
    }
}

@_cdecl("kettu_rd_macos_wheel")
public func kettu_rd_macos_wheel(
    _ displayId: UInt32,
    _ deltaX: Double,
    _ deltaY: Double,
    _ hasPos: Bool,
    _ normX: Double,
    _ normY: Double
) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    if hasPos {
        let pt = displayPoint(displayId: displayId, normX: normX, normY: normY)
        if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
            move.post(tap: .cghidEventTap)
        }
    }
    let wheelY = Int32((-deltaY).rounded().clamped(to: -10000...10000))
    let wheelX = Int32((-deltaX).rounded().clamped(to: -10000...10000))
    guard let ev = CGEvent(
        scrollWheelEvent2Source: nil,
        units: .pixel,
        wheelCount: 2,
        wheel1: wheelY,
        wheel2: wheelX,
        wheel3: 0
    ) else {
        return false
    }
    ev.post(tap: .cghidEventTap)
    return true
}

/// `action`: 0=down, 1=up, 2=press.
@_cdecl("kettu_rd_macos_key")
public func kettu_rd_macos_key(
    _ keycode: UInt16,
    _ action: UInt8,
    _ modifierFlags: UInt64
) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let flags = CGEventFlags(rawValue: modifierFlags)

    func post(_ isDown: Bool) -> Bool {
        guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(keycode), keyDown: isDown) else {
            return false
        }
        if modifierFlags != 0 {
            ev.flags = flags
        }
        ev.post(tap: .cghidEventTap)
        return true
    }

    switch action {
    case 0: return post(true)
    case 1: return post(false)
    case 2: return post(true) && post(false)
    default: return false
    }
}

/// Atomically injects arbitrary UTF-16 Unicode text (Chinese IME, emoji, accents) via
/// `CGEventKeyboardSetUnicodeString`, safely chunking at 16 UTF-16 code units without splitting
/// surrogate pairs.
@_cdecl("kettu_rd_macos_text")
public func kettu_rd_macos_text(
    _ utf16Ptr: UnsafePointer<UInt16>?,
    _ utf16Len: Int
) -> Bool {
    guard AXIsProcessTrusted(), let utf16Ptr, utf16Len > 0 else { return false }
    let maxChunk = 16
    var offset = 0
    while offset < utf16Len {
        var len = min(maxChunk, utf16Len - offset)
        if offset + len < utf16Len {
            let lastUnit = utf16Ptr[offset + len - 1]
            if lastUnit >= 0xD800 && lastUnit <= 0xDBFF && len > 1 {
                len -= 1
            }
        }
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
        else {
            return false
        }
        down.keyboardSetUnicodeString(stringLength: len, unicodeString: utf16Ptr.advanced(by: offset))
        up.keyboardSetUnicodeString(stringLength: len, unicodeString: utf16Ptr.advanced(by: offset))
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        offset += len
    }
    return true
}

private extension Comparable {
    func clamped(to range: ClosedRange<Self>) -> Self {
        min(max(self, range.lowerBound), range.upperBound)
    }
}

// proctor-sim macOS observer — runs OUTSIDE the app under test.
//
// Subcommands:
//   windows                 CGWindowList + ScreenCaptureKit shareable windows (JSON)
//   sck-capture <out.png>   ScreenCaptureKit still of the primary display (SCScreenshotManager)
//   sck-stream <out.png>    ScreenCaptureKit one-frame SCStream (the OBS Display Capture path)
//
// Build: swiftc -O -parse-as-library observer.swift -o observer
// Requires Screen Recording permission for sck-capture; `windows` works without it
// (titles may be empty when the permission is denied).
import Foundation
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import CoreMedia
import CoreImage
import UniformTypeIdentifiers

func fail(_ code: Int32, _ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}

func writePNG(_ image: CGImage, to path: String) throws {
    guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw NSError(domain: "proctor-sim", code: 1, userInfo: [NSLocalizedDescriptionKey: "no image destination"])
    }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else {
        throw NSError(domain: "proctor-sim", code: 2, userInfo: [NSLocalizedDescriptionKey: "PNG write failed"])
    }
}

func rectJSON(_ rect: CGRect) -> [String: Any] {
    ["x": rect.origin.x, "y": rect.origin.y, "width": rect.size.width, "height": rect.size.height]
}

func displayInfo() -> [[String: Any]] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &count)
    return ids.prefix(Int(count)).map { id in
        [
            "id": id,
            "main": CGDisplayIsMain(id) != 0,
            "bounds": rectJSON(CGDisplayBounds(id)),
            "pixels": ["width": CGDisplayPixelsWide(id), "height": CGDisplayPixelsHigh(id)],
        ]
    }
}

func windowInfo() -> [[String: Any]] {
    let raw = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
    return raw.compactMap { w in
        var bounds = CGRect.zero
        if let b = w[kCGWindowBounds as String] as? NSDictionary {
            CGRectMakeWithDictionaryRepresentation(b as CFDictionary, &bounds)
        }
        return [
            "id": w[kCGWindowNumber as String] ?? 0,
            "ownerPid": w[kCGWindowOwnerPID as String] ?? 0,
            "owner": w[kCGWindowOwnerName as String] ?? "",
            "title": w[kCGWindowName as String] ?? "",
            "layer": w[kCGWindowLayer as String] ?? 0,
            "alpha": w[kCGWindowAlpha as String] ?? 0,
            "onscreen": w[kCGWindowIsOnscreen as String] ?? false,
            "bounds": rectJSON(bounds),
            "memoryBytes": w[kCGWindowMemoryUsage as String] ?? 0,
        ]
    }
}

func shareableWindows() async -> [String: Any] {
    var out: [String: Any] = ["permission": CGPreflightScreenCaptureAccess(), "displays": [], "windows": []]
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        out["displays"] = content.displays.map { d -> [String: Any] in
            ["id": d.displayID, "width": d.width, "height": d.height, "frame": rectJSON(d.frame)]
        }
        out["windows"] = content.windows.map { w -> [String: Any] in
            [
                "id": w.windowID,
                "title": w.title ?? "",
                "app": w.owningApplication?.applicationName ?? "",
                "bundleId": w.owningApplication?.bundleIdentifier ?? "",
                "pid": w.owningApplication?.processID ?? 0,
                "layer": w.windowLayer,
                "onscreen": w.isOnScreen,
                "frame": rectJSON(w.frame),
            ]
        }
        out["ok"] = true
    } catch {
        out["ok"] = false
        out["error"] = String(describing: error)
    }
    return out
}

final class FirstFrame: NSObject, SCStreamOutput {
    private let sem = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var image: CGImage?

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, image == nil, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let ci = CIImage(cvPixelBuffer: buffer)
        let context = CIContext(options: nil)
        if let cg = context.createCGImage(ci, from: ci.extent) {
            lock.lock(); image = cg; lock.unlock()
            sem.signal()
        }
    }

    func wait(_ seconds: Double) -> CGImage? {
        _ = sem.wait(timeout: .now() + seconds)
        lock.lock(); defer { lock.unlock() }
        return image
    }
}

func captureSCKStream(_ path: String) async throws {
    guard CGPreflightScreenCaptureAccess() else { fail(3, "no Screen Recording permission for this process") }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first else { fail(4, "no display in SCShareableContent") }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let config = SCStreamConfiguration()
    config.width = display.width
    config.height = display.height
    config.showsCursor = false
    config.capturesAudio = false
    config.minimumFrameInterval = CMTime(value: 1, timescale: 5)
    let output = FirstFrame()
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: DispatchQueue(label: "proctor-sim.sck"))
    try await stream.startCapture()
    let image = output.wait(5)
    try await stream.stopCapture()
    guard let image else { fail(9, "SCStream produced no frame in 5s") }
    try writePNG(image, to: path)
    print("ok \(image.width)x\(image.height) \(path)")
}

func captureSCK(_ path: String) async throws {
    guard CGPreflightScreenCaptureAccess() else { fail(3, "no Screen Recording permission for this process") }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first else { fail(4, "no display in SCShareableContent") }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let config = SCStreamConfiguration()
    config.width = display.width
    config.height = display.height
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    try writePNG(image, to: path)
    print("ok \(image.width)x\(image.height) \(path)")
}

@main
struct ProctorSimObserver {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count >= 2 else { fail(2, "usage: observer windows|sck-capture <out>") }
        switch args[1] {
        case "windows":
            let payload: [String: Any] = [
                "capturedAt": ISO8601DateFormatter().string(from: Date()),
                "preflightPermission": CGPreflightScreenCaptureAccess(),
                "displays": displayInfo(),
                "cgWindows": windowInfo(),
                "sck": await shareableWindows(),
            ]
            if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]),
               let text = String(data: data, encoding: .utf8) {
                print(text)
            } else {
                fail(6, "could not encode window JSON")
            }
        case "sck-stream":
            guard args.count >= 3 else { fail(2, "sck-stream needs an output path") }
            do { try await captureSCKStream(args[2]) } catch { fail(10, "sck-stream: \(error)") }
        case "sck-capture":
            guard args.count >= 3 else { fail(2, "sck-capture needs an output path") }
            do { try await captureSCK(args[2]) } catch { fail(7, "sck-capture: \(error)") }
        default:
            fail(2, "unknown subcommand \(args[1])")
        }
    }
}

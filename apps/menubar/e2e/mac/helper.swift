// A tiny window-owning app for the focus tests: something real to be "in front". Three copies with different
// bundle ids (e2e.helper.a/b/c) are made by lib.Helpers. No Dock icon; it only shows a small labelled window.
import AppKit

final class Delegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    func applicationDidFinishLaunching(_ note: Notification) {
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Helper"
        let slot = CGFloat(Int(ProcessInfo.processInfo.environment["HELPER_SLOT"] ?? "0") ?? 0)
        window = NSWindow(contentRect: NSRect(x: 20 + slot * 190, y: 60, width: 180, height: 60),
                          styleMask: [.titled], backing: .buffered, defer: false)
        window.title = ProcessInfo.processInfo.environment["HELPER_TITLE"] ?? name
        let label = NSTextField(labelWithString: "Niyyah test window\n" + name)
        label.frame = NSRect(x: 8, y: 6, width: 164, height: 36)
        window.contentView?.addSubview(label)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()

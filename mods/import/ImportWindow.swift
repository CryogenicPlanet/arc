// "Import from Arc…": walks someone through moving their Arc into ArcMod. Both browsers have to be closed while the
// data is copied, so this is a small app of its own inside ArcMod.app. The work is done by the importer beside it
// (tools/import-arc-data.ts, compiled), which prints one JSON event per line.
import AppKit
import SwiftUI

struct Found: Equatable { var spaces = 0, folders = 0, tabs = 0, archived = 0 }
enum Step: String, CaseIterable { case profile, spaces, finish }
enum Phase: Equatable {
    case looking
    case ready(Found)
    case closing(arc: Bool, arcMod: Bool)
    case copying(Step)
    case done(keptSpaces: Int, backup: String, lostExtensions: [String])
    case failed(String)
}

@MainActor final class Importer: ObservableObject {
    @Published private(set) var phase = Phase.looking
    private(set) var found = Found()
    private var process: Process?

    // A build with a stand-in importer (tools/build-import-app.ts --importer) names its own, so trying the window out
    // never closes your browsers.
    private let browsers = Bundle.main.object(forInfoDictionaryKey: "ArcModImportBrowsers") as? [String]
        ?? ["company.thebrowser.Browser", "company.thebrowser.Browser.mod"]
    private var tool: URL { Bundle.main.url(forAuxiliaryExecutable: "arc-importer") ?? URL(fileURLWithPath: "/nonexistent") }
    // …/ArcMod.app/Contents/Helpers/ArcMod Import.app
    private var arcMod: URL { Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() }

    var isBusy: Bool { if case .copying = phase { return true } else { return false } }

    func look() {
        phase = .looking
        run(["--check", "--json"])
    }

    // The usual quit, so either browser can still ask about downloads or unsaved work.
    func start() {
        phase = .closing(arc: true, arcMod: true)
        for id in browsers { NSRunningApplication.runningApplications(withBundleIdentifier: id).forEach { $0.terminate() } }
        run(["--wait", "--json"])
    }

    // The importer stops between steps and puts everything back.
    func cancel() { process?.interrupt() }
    var isRunning: Bool { process?.isRunning ?? false }
    var isFinishing: Bool { phase == .copying(.finish) }
    private var stopped: (() -> Void)?
    func whenStopped(_ done: @escaping () -> Void) { stopped = done; process?.interrupt() }

    func openArcMod() {
        NSWorkspace.shared.openApplication(at: arcMod, configuration: NSWorkspace.OpenConfiguration()) { _, _ in
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    private func run(_ arguments: [String]) {
        let process = Process(), output = Pipe(), errors = Pipe()
        process.executableURL = tool
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = output
        process.standardError = errors
        self.process = process
        do { try process.run() } catch {
            phase = .failed("ArcMod's importer is missing. Reinstall ArcMod and try again.")
            return
        }
        Task { [weak self] in
            async let problem = Task.detached { errors.fileHandleForReading.readDataToEndOfFile() }.value
            do {
                for try await line in output.fileHandleForReading.bytes.lines { self?.handle(line) }
            } catch {}
            let details = String(decoding: await problem, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            self?.ended(process, details: details)
        }
    }

    private func handle(_ line: String) {
        guard let event = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], let name = event["event"] as? String else { return }
        let number = { (key: String) in event[key] as? Int ?? 0 }
        let next: Phase? = switch name {
        case "found":
            { () -> Phase? in
                found = Found(spaces: number("spaces"), folders: number("folders"), tabs: number("tabs"), archived: number("archived"))
                return phase == .looking ? .ready(found) : nil
            }()
        case "waiting": .closing(arc: event["arc"] as? Bool ?? false, arcMod: event["arcMod"] as? Bool ?? false)
        case "step": (event["step"] as? String).flatMap(Step.init(rawValue:)).map(Phase.copying)
        case "done": .done(keptSpaces: number("keptSpaces"), backup: event["backup"] as? String ?? "", lostExtensions: event["lostExtensions"] as? [String] ?? [])
        case "failed": failure(event["message"] as? String ?? "")
        default: nil
        }
        if let next { withAnimation(.easeInOut(duration: 0.25)) { phase = next } }
    }

    private func failure(_ message: String) -> Phase {
        message.hasPrefix("cancelled") ? .ready(found) : .failed(message.prefix(1).uppercased() + message.dropFirst())
    }

    private func ended(_ process: Process, details: String) {
        guard self.process === process else { return }
        self.process = nil
        if let stopped { return stopped() }
        switch phase {
        case .looking, .closing, .copying: phase = .failed("The importer stopped unexpectedly." + (details.isEmpty ? "" : "\n" + details.suffix(300)))
        default: break
        }
    }
}

struct ImportView: View {
    @ObservedObject var importer: Importer

    var body: some View {
        VStack(spacing: 0) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96).padding(.top, 16)
            page.frame(maxWidth: .infinity, maxHeight: .infinity).padding(.horizontal, 44).padding(.bottom, 30)
        }
        .frame(width: 480, height: 530)
        .background(.regularMaterial)
    }

    @ViewBuilder private var page: some View {
        switch importer.phase {
        case .looking:
            Page(title: "Looking at your Arc…") { ProgressView().controlSize(.small).padding(.top, 8) } buttons: {}
        case .ready(let found):
            Page(title: "Bring your Arc to ArcMod", text: "Everything comes over as it is. Arc itself isn't changed.") {
                Card {
                    Row(symbol: "square.stack", title: count(found.spaces, "space") + ", " + count(found.folders, "folder") + ", " + count(found.tabs, "tab"),
                        text: found.archived > 0 ? "And \(found.archived.formatted()) archived tabs" : nil)
                    Row(symbol: "key", title: "Logins and passwords", text: "You stay signed in on most sites")
                    Row(symbol: "puzzlepiece.extension", title: "Extensions and history")
                    Row(symbol: "slider.horizontal.3", title: "Settings, shortcuts and Boosts")
                }
                Note("This replaces what's in ArcMod now. A copy is kept, and spaces you made in ArcMod stay if they have tabs.")
            } buttons: {
                Button("Not Now") { NSApp.terminate(nil) }.keyboardShortcut(.cancelAction)
                Button("Quit Both and Import") { importer.start() }.keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent)
            }
        case .closing(let arc, let arcMod):
            Page(title: "Closing Arc and ArcMod", text: "They have to be closed while your data is copied. If one asks whether to quit, say yes.") {
                Card {
                    Row(state: arc ? .active : .done, title: "Arc", text: arc ? "Waiting for it to close…" : "Closed")
                    Row(state: arcMod ? .active : .done, title: "ArcMod", text: arcMod ? "Waiting for it to close…" : "Closed")
                }
            } buttons: { Button("Cancel") { importer.cancel() }.keyboardShortcut(.cancelAction) }
        case .copying(let step):
            Page(title: "Moving you in…", text: "This takes a minute or so. Leave Arc and ArcMod closed.") {
                Card {
                    Row(state: state(.profile, step), title: "Logins, history and extensions")
                    Row(state: state(.spaces, step), title: "Spaces, folders and tabs")
                    Row(state: state(.finish, step), title: "Settings and finishing up")
                }
            } buttons: { Button("Cancel") { importer.cancel() }.keyboardShortcut(.cancelAction).disabled(step == .finish) }
        case .done(let keptSpaces, let backup, let lostExtensions):
            Page(title: "You're all moved in", text: "\(count(importer.found.spaces, "space")) and \(count(importer.found.tabs, "tab")) are waiting in ArcMod.") {
                Card {
                    Row(symbol: "lock", title: "If your Mac asks about “Arc Safe Storage”", text: "Choose Always Allow. It's the key to your saved logins.")
                    Row(symbol: "person.crop.circle", title: "A few sites may ask you to sign in again")
                    if keptSpaces > 0 { Row(symbol: "square.stack", title: "The \(keptSpaces == 1 ? "space" : "spaces") you made in ArcMod \(keptSpaces == 1 ? "comes" : "come") after Arc's") }
                    if !lostExtensions.isEmpty { Row(symbol: "puzzlepiece.extension", title: "Add these extensions again", text: "Only ArcMod had them: \(lostExtensions.joined(separator: ", ")).") }
                }
                Button("Show what ArcMod had before") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: backup)]) }
                    .buttonStyle(.link).font(.callout)
            } buttons: { Button("Open ArcMod") { importer.openArcMod() }.keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent) }
        case .failed(let message):
            Page(title: "The import didn't finish", text: "ArcMod is as it was before, and Arc wasn't changed.") {
                Card { Row(symbol: "exclamationmark.triangle", title: message) }
            } buttons: {
                Button("Open ArcMod") { importer.openArcMod() }
                Button("Try Again") { importer.look() }.keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent)
            }
        }
    }

    private func count(_ number: Int, _ noun: String) -> String { "\(number.formatted()) \(noun)\(number == 1 ? "" : "s")" }
    private func state(_ step: Step, _ current: Step) -> Row.State {
        let order = Step.allCases, mine = order.firstIndex(of: step)!, now = order.firstIndex(of: current)!
        return mine < now ? .done : mine == now ? .active : .waiting
    }
}

struct Page<Content: View, Buttons: View>: View {
    let title: String
    var text: String?
    @ViewBuilder let content: Content
    @ViewBuilder let buttons: Buttons

    var body: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text(title).font(.system(size: 22, weight: .bold)).accessibilityAddTraits(.isHeader)
                if let text { Text(text).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }
            }.padding(.top, 12)
            content
            Spacer(minLength: 0)
            HStack(spacing: 10) { buttons }.controlSize(.large)
        }
    }
}

struct Card<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 14) { content }
            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

struct Note: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }
}

struct Row: View {
    enum State { case waiting, active, done }
    var symbol: String?
    var state: State?
    let title: String
    var text: String?

    var body: some View {
        HStack(spacing: 12) {
            icon.frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
                if let text { Text(text).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
            }
        }
        .opacity(state == .waiting ? 0.5 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityValue(state.map { $0 == .done ? "Done" : $0 == .active ? "In progress" : "Not started" } ?? "")
    }

    @ViewBuilder private var icon: some View {
        switch state {
        case .active: ProgressView().controlSize(.small)
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).font(.system(size: 17))
        case .waiting: Image(systemName: "circle").foregroundStyle(.secondary).font(.system(size: 17))
        case nil: Image(systemName: symbol ?? "circle").foregroundStyle(.secondary).font(.system(size: 16))
        }
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let importer = Importer()
    var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu(), item = NSMenuItem(), submenu = NSMenu()
        submenu.addItem(withTitle: "Quit ArcMod Import", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.submenu = submenu
        menu.addItem(item)
        NSApp.mainMenu = menu

        let window = NSWindow(contentRect: .zero, styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Import from Arc"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: ImportView(importer: importer))
        window.setContentSize(NSSize(width: 480, height: 530))
        window.center()
        window.delegate = self
        window.makeKeyAndOrderFront(nil)
        self.window = window
        importer.look()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // Quitting or closing the window partway cancels first, so nothing is left half done.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard importer.isRunning else { return .terminateNow }
        // The last step only moves files into place, and can't be stopped partway.
        if importer.isFinishing { return .terminateCancel }
        importer.whenStopped { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { !importer.isFinishing }
}

@main enum ImportApp {
    @MainActor static func main() {
        let delegate = AppDelegate()
        NSApp = NSApplication.shared
        NSApp.delegate = delegate
        withExtendedLifetime(delegate) { NSApp.run() }
    }
}

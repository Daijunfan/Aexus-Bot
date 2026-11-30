import AppKit
import ApplicationServices
import Foundation

private struct AXFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

private func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

private func stringAttribute(_ element: AXUIElement, _ name: String) -> String {
    let value = attribute(element, name)
    return value as? String ?? (value as? URL)?.absoluteString ?? ""
}

private func children(_ element: AXUIElement) -> [AXUIElement] {
    attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

private func key(_ value: String) -> String {
    value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
}

private struct BrowserPage {
    let app: AXUIElement
    let window: AXUIElement
    let document: AXUIElement
    let url: URL
}

private func chrome() -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first { !$0.isTerminated }
}

private func webArea(_ window: AXUIElement) -> (AXUIElement, URL)? {
    var pending = [window]
    for _ in 0..<12 {
        var next: [AXUIElement] = []
        for item in pending {
            if stringAttribute(item, kAXRoleAttribute) == "AXWebArea",
               let url = URL(string: stringAttribute(item, kAXURLAttribute)), url.scheme != nil {
                return (item, url)
            }
            next.append(contentsOf: children(item))
        }
        pending = next
        if pending.isEmpty { break }
    }
    return nil
}

private let sendLabels: Set<String> = ["send", "send prompt", "send message", "发送", "发送消息", "提交"]
private let stopLabels: Set<String> = ["stop", "stop generating", "stop response", "停止", "停止生成", "停止回答"]
private let userHeadings: Set<String> = ["you said", "you said:", "you said：", "你说", "你说：", "你说:"]
private let answerHeadings: Set<String> = ["chatgpt said", "chatgpt said:", "chatgpt said：", "chatgpt 说", "chatgpt 说：", "chatgpt 说:"]

private struct ConversationTree {
    var composer: AXUIElement?
    var send: AXUIElement?
    var stop: AXUIElement?
    var userCount = 0
    var lastUser = ""
    var count = 0
    var lastReply = ""

    init(_ root: AXUIElement) throws {
        var fields: [AXUIElement] = []
        var identified: [AXUIElement] = []
        var sends: [AXUIElement] = []
        var stops: [AXUIElement] = []
        let attrs = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXChildrenAttribute]
        var countNodes = 0
        var author = 0
        var text: [String] = []
        let deadline = ProcessInfo.processInfo.systemUptime + 4

        func finishMessage() {
            let body = text.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if author == 1, !body.isEmpty {
                userCount += 1
                lastUser = body
            } else if author == 2, !body.isEmpty {
                count += 1
                lastReply = body
            }
            text = []
        }

        func visit(_ item: AXUIElement) throws {
            countNodes += 1
            guard countNodes < 8000, ProcessInfo.processInfo.systemUptime < deadline else {
                throw AXFailure(message: "Chrome accessibility tree could not be read completely.")
            }
            var result: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(item, attrs as CFArray, [], &result) == .success,
                  let output = result as? [Any], output.count == attrs.count else { return }
            let role = output[0] as? String ?? ""
            let label = [output[1], output[2], output[3]].compactMap { $0 as? String }.first { !$0.isEmpty } ?? ""
            let name = key(label)
            if role == "AXHeading" {
                let flat = name.isEmpty ? key((output[4] as? [AXUIElement] ?? []).map {
                    stringAttribute($0, kAXValueAttribute)
                }.joined(separator: " ")) : name
                if userHeadings.contains(flat) || answerHeadings.contains(flat) {
                    finishMessage()
                    author = userHeadings.contains(flat) ? 1 : 2
                    return
                }
            }
            if role == "AXButton" {
                if sendLabels.contains(name) { sends.append(item) }
                if stopLabels.contains(name) { stops.append(item) }
                return
            }
            if ["AXTextArea", "AXTextField"].contains(role) {
                if stringAttribute(item, "AXDOMIdentifier") == "prompt-textarea" { identified.append(item) }
                if role == "AXTextArea" { fields.append(item) }
                finishMessage()
                author = 0
                return
            }
            if role == "AXStaticText" {
                if author != 0, !label.isEmpty { text.append(output[3] as? String ?? label) }
                return
            }
            if ["AXToolbar", "AXMenu", "AXMenuBar", "AXImage"].contains(role) { return }
            for child in output[4] as? [AXUIElement] ?? [] { try visit(child) }
        }

        try visit(root)
        finishMessage()
        let exactFields = identified.isEmpty ? fields : identified
        composer = exactFields.count == 1 ? exactFields[0] : nil
        send = sends.count == 1 ? sends[0] : nil
        stop = stops.count == 1 ? stops[0] : nil
    }

    func snapshot(url: URL) -> [String: Any] {
        ["url": url.absoluteString, "count": count, "lastText": lastReply, "userCount": userCount,
         "lastUser": lastUser, "hasInput": composer != nil, "isGenerating": stop != nil, "livePhase": ""]
    }
}

private final class Controller {
    private var lease: (token: String, page: BrowserPage)?
    private var accessibilityEnabled: AXUIElement?

    private func release() {
        lease = nil
        if let app = accessibilityEnabled {
            _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanFalse)
            accessibilityEnabled = nil
        }
    }

    deinit { release() }

    private func status(prompt: Bool) -> [String: Bool] {
        let trusted = prompt ? AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) : AXIsProcessTrusted()
        return ["trusted": trusted, "chromeRunning": chrome() != nil]
    }

    private func page(_ request: [String: Any]) throws -> BrowserPage {
        guard let running = chrome() else { throw AXFailure(message: "Open Google Chrome before using Mac Accessibility.") }
        let app = AXUIElementCreateApplication(running.processIdentifier)
        _ = AXUIElementSetMessagingTimeout(app, 0.8)
        guard let window = elementAttribute(app, kAXFocusedWindowAttribute) ?? elementAttribute(app, kAXMainWindowAttribute) else {
            throw AXFailure(message: "Select the Chrome window that contains your conversation.")
        }
        var area = webArea(window)
        if area == nil, accessibilityEnabled == nil, (attribute(app, "AXEnhancedUserInterface") as? Bool) == false,
           AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) == .success {
            accessibilityEnabled = app
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            area = webArea(window)
        }
        guard let (document, url) = area else { throw AXFailure(message: "Chrome has not exposed the selected webpage to Accessibility.") }
        guard url.scheme == "https", url.host == "chatgpt.com" else {
            throw AXFailure(message: "Select the ChatGPT conversation in Chrome.")
        }
        if let token = request["token"] as? String {
            guard let pinned = lease, pinned.token == token,
                  CFEqual(pinned.page.window, window), CFEqual(pinned.page.document, document) else {
                throw AXFailure(message: "The selected Chrome tab changed. Check the original conversation before sending again.")
            }
        }
        return BrowserPage(app: app, window: window, document: document, url: url)
    }

    func run(_ request: [String: Any]) throws -> [String: Any] {
        let operation = request["op"] as? String
        if operation == "status" { return status(prompt: request["prompt"] as? Bool == true) }
        if operation == "release" { release(); return [:] }
        guard AXIsProcessTrusted() else { throw AXFailure(message: "Grant Aexus accessibility access in macOS System Settings.") }
        let target = try page(request)
        let tree = try ConversationTree(target.document)
        switch operation {
        case "bind":
            let token = UUID().uuidString
            lease = (token, target)
            return tree.snapshot(url: target.url).merging(["token": token]) { _, new in new }
        case "snapshot":
            return tree.snapshot(url: target.url)
        case "send":
            guard let prompt = request["text"] as? String, let expected = request["url"] as? String,
                  expected == target.url.absoluteString, let input = tree.composer,
                  tree.stop == nil, stringAttribute(input, kAXValueAttribute).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw AXFailure(message: "Chrome changed pages, has a draft, or its composer is unavailable.")
            }
            guard AXUIElementSetAttributeValue(input, kAXValueAttribute as CFString, prompt as CFString) == .success else {
                throw AXFailure(message: "Chrome did not expose an editable accessibility value for this composer.")
            }
            let deadline = ProcessInfo.processInfo.systemUptime + 0.8
            repeat {
                let current = try page(request)
                guard current.url == target.url else { throw AXFailure(message: "Chrome changed pages before sending.") }
                let controls = try ConversationTree(current.document)
                if let editor = controls.composer, let send = controls.send,
                   stringAttribute(editor, kAXValueAttribute).trimmingCharacters(in: .whitespacesAndNewlines) == prompt,
                   attribute(send, kAXEnabledAttribute) as? Bool == true {
                    guard AXUIElementPerformAction(send, kAXPressAction as CFString) == .success else {
                        throw AXFailure(message: "Chrome could not confirm pressing Send. Check the webpage before retrying.")
                    }
                    return [:]
                }
                RunLoop.current.run(until: Date().addingTimeInterval(0.08))
            } while ProcessInfo.processInfo.systemUptime < deadline
            throw AXFailure(message: "Chrome did not confirm the typed message and Send button.")
        case "stop":
            guard let stop = tree.stop, AXUIElementPerformAction(stop, kAXPressAction as CFString) == .success else {
                throw AXFailure(message: "Chrome did not expose an accessible Stop button.")
            }
            return [:]
        default:
            throw AXFailure(message: "Unknown accessibility operation.")
        }
    }
}

private func serve() {
    let controller = Controller()
    while let line = readLine() {
        guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], let id = request["id"] else { continue }
        let response: [String: Any]
        do { response = ["id": id, "result": try controller.run(request)] }
        catch { response = ["id": id, "error": error.localizedDescription] }
        if let data = try? JSONSerialization.data(withJSONObject: response) {
            FileHandle.standardOutput.write(data + Data([10]))
        }
    }
}

serve()

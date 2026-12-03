import Foundation
import XCTest

enum E2EStack {
    static let clientId = "client_01TEAKE2EEMULATOR"
    static let apiKey = "sk_test_default"

    struct Urls {
        let appAPI: String?
        let convex: String
        let emulator: String
        let web: String
    }

    /// From `TEAK_E2E_*` (xcodebuild passes them as `TEST_RUNNER_TEAK_E2E_*`).
    static func urls() throws -> Urls {
        let environment = ProcessInfo.processInfo.environment
        guard let convex = environment["TEAK_E2E_CONVEX_URL"], let emulator = environment["TEAK_E2E_EMULATOR_URL"]
        else {
            throw XCTSkip("Start the E2E stack and pass TEAK_E2E_CONVEX_URL and TEAK_E2E_EMULATOR_URL (scripts/ui-tests.sh does both)")
        }
        return Urls(appAPI: environment["TEAK_E2E_APP_API_URL"], convex: convex, emulator: emulator,
                    web: environment["TEAK_E2E_WEB_URL"] ?? "http://localhost:3000")
    }

    struct Account {
        let email: String
        let password: String
        let launchEnvironment: [String: String]
        /// With "Close windows when quitting an app" off, macOS reopens the windows a Mac app last had, and a run
        /// that ends with no window (or the installed Teak, which shares this container) leaves none to reopen.
        /// Every launch starts from the app's own first window instead.
        let launchArguments = ["-ApplePersistenceIgnoreState", "YES"]
    }

    static func account(signedIn: Bool = true) async throws -> Account {
        let urls = try urls()
        let suffix = UUID().uuidString.prefix(8).lowercased()
        let email = "e2e-apple-ui-\(Int(Date().timeIntervalSince1970))-\(suffix)@example.org"
        let password = "Teak-\(UUID().uuidString)-Aa1"
        _ = try await post(urls.emulator, "/user_management/users", [
            "email": email, "email_verified": true, "first_name": "Teak", "last_name": "Test", "password": password,
        ])
        var environment = [
            "TeakAppAPIURL": urls.appAPI ?? "",
            "TeakConvexURL": urls.convex,
            "TeakWorkOSURL": urls.emulator,
            "TeakWebURL": urls.web,
            "TeakEnvironment": "e2e",
            "TEAK_UI_TEST_RESET": "1",
        ]
        if signedIn {
            let response = try await post(urls.emulator, "/user_management/authenticate", [
                "client_id": clientId, "client_secret": apiKey, "email": email, "grant_type": "password",
                "password": password,
            ])
            environment["TEAK_UI_TEST_CLIENT_ID"] = clientId
            environment["TEAK_UI_TEST_SESSION"] = response.base64EncodedString()
        }
        return Account(email: email, password: password, launchEnvironment: environment)
    }

    private static func post(_ origin: String, _ path: String, _ body: [String: Any]) async throws -> Data {
        var request = URLRequest(url: URL(string: origin + path)!)
        request.httpMethod = "POST"
        request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw NSError(domain: "E2EStack", code: status, userInfo: [NSLocalizedDescriptionKey: "Emulator \(path) failed: \(status)"])
        }
        return data
    }
}

extension XCUIElement {
    @discardableResult
    func waitToAppear(_ timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        XCTAssertTrue(waitForExistence(timeout: timeout), "\(self) never appeared", file: file, line: line)
        return self
    }

    func waitToDisappear(_ timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: self)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: timeout), .completed, "\(self) never went away",
                       file: file, line: line)
    }

    #if os(iOS)
    /// Types into a web form field and checks what landed: synthesized typing
    /// can drop keystrokes in a web view on a busy simulator, and a dropped
    /// character in an email is a different account. A secure field only shows
    /// bullets, so its length is checked instead.
    func typeChecked(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let secure = elementType == .secureTextField
        func holdsText() -> Bool {
            guard let current = value as? String else { return false }
            return secure ? current.count == text.count : current == text
        }
        for _ in 0..<3 {
            // At the trailing edge, so the caret lands after any earlier attempt.
            coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            if let current = value as? String, !current.isEmpty, current != placeholderValue {
                typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count + 2))
            }
            typeText(text)
            if holdsText() { return }
        }
        XCTFail("\(self) never held the typed text", file: file, line: line)
    }
    #endif

    func openContextMenu() {
        #if os(macOS)
        rightClick()
        #else
        press(forDuration: 1.2)
        #endif
    }
}

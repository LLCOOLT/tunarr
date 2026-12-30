import Foundation
import Security

enum ServerError: LocalizedError, Equatable {
    case unreachable, signIn, notTunarr, missing, refused(String)

    var errorDescription: String? {
        switch self {
        case .unreachable: "Can't reach Tunarr. Check that the server is on and that your phone is on the same network."
        case .signIn: "This server needs a user name and password, or the ones saved here are wrong."
        case .notTunarr: "Something answered at that address, but it isn't Tunarr."
        case .missing: "Tunarr no longer has this. It may have been deleted, or the server may be an older version."
        case .refused(let why): why
        }
    }
}

/// A Tunarr server and the one way requests reach it.
struct Server: Equatable, Sendable {
    let base: URL
    var user = ""
    var password = ""

    /// Accepts what people type: `192.168.0.10`, `tunarr.local:8000`, `https://tv.example.com/web`.
    static func address(_ typed: String) -> URL? {
        let t = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !t.contains(where: \.isWhitespace) else { return nil }
        let bare = !t.contains("://")
        guard var c = URLComponents(string: bare ? "http://" + t : t), let scheme = c.scheme?.lowercased(),
              ["http", "https"].contains(scheme), let host = c.host, !host.isEmpty else { return nil }
        // Tunarr's own port, unless the address says otherwise.
        if bare, c.port == nil { c.port = 8000 }
        c.scheme = scheme
        c.user = nil; c.password = nil; c.query = nil; c.fragment = nil
        var path = c.path
        while path.hasSuffix("/") { path.removeLast() }
        if path.hasSuffix("/web") { path.removeLast(4) }
        c.path = path
        return c.url
    }

    var label: String { (base.host() ?? "") + (base.port.map { ":\($0)" } ?? "") + base.path() }

    var authorization: [String: String] {
        user.isEmpty ? [:] : ["Authorization": "Basic " + Data("\(user):\(password)".utf8).base64EncodedString()]
    }

    func url(_ path: String, _ query: [String: String] = [:]) -> URL {
        var c = URLComponents(string: base.absoluteString + path)!
        if !query.isEmpty { c.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) } }
        return c.url!
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.httpMaximumConnectionsPerHost = 6
        return URLSession(configuration: c)
    }()

    @discardableResult
    func send(_ method: String = "GET", _ path: String, _ query: [String: String] = [:], body: JSON? = nil, timeout: TimeInterval = 30) async throws -> Data {
        var r = URLRequest(url: url(path, query), timeoutInterval: timeout)
        r.httpMethod = method
        authorization.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        if let body {
            r.httpBody = try JSONEncoder().encode(body)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await Self.session.data(for: r) } catch {
            if (error as? URLError)?.code == .cancelled || error is CancellationError { throw CancellationError() }
            throw ServerError.unreachable
        }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(code) { return data }
        if code == 401 { throw ServerError.signIn }
        if let why = Self.reason(data) { throw ServerError.refused(why) }
        throw code == 404 ? ServerError.missing : ServerError.refused("Tunarr answered with error \(code).")
    }

    /// The server's own words for a failure, when it gave any worth reading. A route the server doesn't have also
    /// answers in JSON, and that one is no use to a person.
    static func reason(_ data: Data) -> String? {
        guard let j = try? JSONDecoder().decode(JSON.self, from: data) else { return nil }
        guard let why = (j["message"].string ?? j["error"].string)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !why.isEmpty, why.count < 400, !why.hasPrefix("Route "), !why.hasPrefix("["), !why.hasPrefix("{") else { return nil }
        return why
    }

    /// Decoded off the main thread: a day of guide for many channels runs to megabytes.
    func get<T: Decodable & Sendable>(_ type: T.Type, _ path: String, _ query: [String: String] = [:], timeout: TimeInterval = 30) async throws -> T {
        try await decode(send("GET", path, query, timeout: timeout))
    }

    func post<T: Decodable & Sendable>(_ type: T.Type, _ path: String, _ body: JSON, timeout: TimeInterval = 60) async throws -> T {
        try await decode(send("POST", path, body: body, timeout: timeout))
    }

    private func decode<T: Decodable & Sendable>(_ data: Data) async throws -> T {
        try await Task.detached {
            do { return try JSONDecoder().decode(T.self, from: data) } catch { throw ServerError.refused("Tunarr sent an answer this app doesn't understand.") }
        }.value
    }

    struct Version: Decodable, Sendable { let tunarr: String; let ffmpeg: String? }

    func version(timeout: TimeInterval = 8) async throws -> Version {
        let data = try await send("GET", "/api/version", timeout: timeout)
        guard let v = try? JSONDecoder().decode(Version.self, from: data) else { throw ServerError.notTunarr }
        return v
    }

    func artwork(_ id: String, _ kind: String) -> URL {
        url("/api/programs/\(id)/artwork/\(kind)", ["fallbackArtworkTypes": "fanart,landscape,thumbnail,poster"].filter { _ in kind != "poster" })
    }

    /// A channel's logo: an address of its own, or one relative to the server.
    func logo(_ path: String) -> URL? {
        guard !path.isEmpty else { return nil }
        if path.hasPrefix("http://") || path.hasPrefix("https://") { return URL(string: path) }
        return URL(string: base.absoluteString + (path.hasPrefix("/") ? path : "/" + path))
    }

    /// The channel as HLS. A channel set to a mode an iPhone can't play is asked for in the one it can.
    func stream(_ channel: Channel) -> URL {
        url("/stream/channels/\(channel.id).m3u8", ["mpegts", "hls_direct"].contains(channel.streamMode) ? ["mode": "hls"] : [:])
    }
}

/// The server the app is connected to. The password lives in the Keychain, the rest in the app's settings.
enum Saved {
    private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "tunarr", kSecAttrAccount as String: "server"]

    static func load() -> Server? {
        let d = UserDefaults.standard
        guard let s = d.string(forKey: "server"), let base = URL(string: s) else { return nil }
        var found: CFTypeRef?
        SecItemCopyMatching(item.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &found)
        return Server(base: base, user: d.string(forKey: "user") ?? "", password: (found as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? "")
    }

    static func save(_ s: Server?) {
        let d = UserDefaults.standard
        d.set(s?.base.absoluteString, forKey: "server")
        d.set(s?.user, forKey: "user")
        SecItemDelete(item as CFDictionary)
        if let s, !s.password.isEmpty {
            SecItemAdd(item.merging([kSecValueData as String: Data(s.password.utf8), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock]) { $1 } as CFDictionary, nil)
        }
    }
}

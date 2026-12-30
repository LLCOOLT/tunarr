import Foundation

/// Looks for Tunarr on the network the phone is on: every address of the local /24, on Tunarr's own port.
enum Finder {
    struct Found: Identifiable, Equatable, Sendable { let base: URL; let version: String; var id: URL { base } }

    static func search() -> AsyncStream<Found> {
        AsyncStream { out in
            let task = Task {
                let hosts = neighbours(of: wifiAddress() ?? "")
                let c = URLSessionConfiguration.ephemeral
                c.timeoutIntervalForRequest = 2
                c.waitsForConnectivity = false
                let session = URLSession(configuration: c)
                await withTaskGroup(of: Found?.self) { group in
                    var next = hosts.makeIterator()
                    func add() { if let h = next.next() { group.addTask { await ask(h, session) } } }
                    for _ in 0..<40 { add() }
                    for await found in group {
                        if let found { out.yield(found) }
                        if !Task.isCancelled { add() }
                    }
                }
                session.invalidateAndCancel()
                out.finish()
            }
            out.onTermination = { _ in task.cancel() }
        }
    }

    static func neighbours(of address: String) -> [String] {
        let p = address.split(separator: ".")
        guard p.count == 4, p.allSatisfy({ UInt8($0) != nil }) else { return [] }
        return (1...254).map { "\(p[0]).\(p[1]).\(p[2]).\($0)" }
    }

    private static func ask(_ host: String, _ session: URLSession) async -> Found? {
        let base = URL(string: "http://\(host):8000")!
        guard let (data, response) = try? await session.data(from: base.appending(path: "api/version")) else { return nil }
        if let v = try? JSONDecoder().decode(Server.Version.self, from: data) { return Found(base: base, version: v.tunarr) }
        // A server behind a password names itself in the challenge.
        let r = response as? HTTPURLResponse
        return r?.statusCode == 401 && r?.value(forHTTPHeaderField: "WWW-Authenticate")?.contains("Tunarr") == true ? Found(base: base, version: "") : nil
    }

    private static func wifiAddress() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        for i in sequence(first: list, next: { $0?.pointee.ifa_next }) {
            guard let i = i?.pointee, let a = i.ifa_addr, a.pointee.sa_family == UInt8(AF_INET), String(cString: i.ifa_name).hasPrefix("en") else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(a, socklen_t(a.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                let s = String(cString: host)
                if !s.hasPrefix("169.254.") { return s }
            }
        }
        return nil
    }
}

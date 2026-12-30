import Foundation
import Observation

/// What the whole app shares: the server, its channels and the guide around now.
@MainActor @Observable
final class Store {
    private(set) var server: Server?
    private(set) var version = ""
    private(set) var channels: [Channel] = []
    private(set) var airings: [String: [Airing]] = [:]
    /// How far ahead the server has built its guide, for the channel it has built the most of.
    private(set) var guideEnd: Date?
    private(set) var loaded = false
    private(set) var problem: String?
    /// Whether this server has blueprints and guide mirrors, which stock Tunarr does not.
    private(set) var hasRecipes = false
    private(set) var hasMirrors = false
    private var loading: Task<Void, Never>?

    init() { server = Saved.load() }

    func connect(_ s: Server) async throws {
        let v = try await s.version()
        // `version` answers without a password on some set-ups. The channel list never does.
        try await s.send("GET", "/api/channels")
        Saved.save(s)
        server = s
        version = v.tunarr
        await refresh()
    }

    func disconnect() {
        loading?.cancel()
        loading = nil
        Saved.save(nil)
        Artwork.shared.clear()
        server = nil
        channels = []; airings = [:]; guideEnd = nil; loaded = false; problem = nil; version = ""
        hasRecipes = false; hasMirrors = false
    }

    /// Several screens ask at once; they share one load.
    func refresh() async {
        if let loading { return await loading.value }
        let t = Task { await load() }
        loading = t
        await t.value
        if loading == t { loading = nil }
    }

    private func load() async {
        guard let s = server else { return }
        do {
            async let list = s.get([Channel].self, "/api/channels")
            async let guide = Self.guide(s, from: .now, hours: 6)
            let (l, g) = try await (list, guide)
            guard server == s, !Task.isCancelled else { return }
            channels = l.sorted { $0.number < $1.number }
            airings = g
            problem = nil
            if version.isEmpty { version = (try? await s.version().tunarr) ?? "" }
            guideEnd = try? await s.get(GuideStatus.self, "/api/guide/status").end
            async let recipes = has(s, "/api/blueprints")
            async let mirrors = has(s, "/api/guide-sources")
            (hasRecipes, hasMirrors) = await (recipes, mirrors)
        } catch is CancellationError {} catch {
            guard server == s else { return }
            problem = error.localizedDescription
        }
        loaded = true
    }

    private func has(_ s: Server, _ path: String) async -> Bool { (try? await s.send("GET", path)) != nil }

    nonisolated static func guide(_ s: Server, from: Date, hours: Double) async throws -> [String: [Airing]] {
        try await s.get([String: ChannelGuide].self, "/api/guide/channels", span(from, hours), timeout: 60).mapValues(\.programs)
    }

    nonisolated static func span(_ from: Date, _ hours: Double, _ start: String = "dateFrom", _ end: String = "dateTo") -> [String: String] {
        [start: from.ISO8601Format(), end: from.addingTimeInterval(hours * 3600).ISO8601Format()]
    }

    func on(_ c: Channel, at now: Date) -> Airing? { airings[c.id]?.first { $0.start <= now && now < $0.stop } }
    func next(_ c: Channel, at now: Date) -> Airing? { airings[c.id]?.first { $0.start > now } }

    /// True once the guide in hand is running out.
    func stale(at now: Date) -> Bool { airings.values.contains { ($0.last?.stop ?? .distantFuture) < now.addingTimeInterval(1800) } }

    var freeNumber: Int { (channels.map(\.number).max() ?? 0) + 1 }
}

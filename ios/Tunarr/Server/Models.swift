import Foundation

struct Channel: Identifiable, Equatable, Sendable, Decodable {
    /// The whole channel as the server sent it, so saving an edit keeps every setting this app doesn't show.
    var raw: JSON
    let id: String
    let name: String
    let number: Int
    let group: String
    let logo: String
    let streamMode: String
    let programCount: Int

    init(from decoder: Decoder) throws {
        raw = try JSON(from: decoder)
        guard let id = raw["id"].string, let number = raw["number"].int else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a channel"))
        }
        self.id = id
        self.number = number
        name = raw["name"].string ?? "Channel \(number)"
        group = raw["groupTitle"].string ?? ""
        logo = raw["icon"]["path"].string ?? ""
        streamMode = raw["streamMode"].string ?? "hls"
        programCount = raw["programCount"].int ?? 0
    }

    var hidden: Bool { raw["stealth"].bool }

    /// The body of a save: what the server sent, less what it computes, with the edits on top. `startTime` stays
    /// out, so the schedule keeps its place.
    func edited(name: String, number: Int, group: String, hidden: Bool) -> JSON {
        var j = raw
        j.remove("fallback", "programCount", "transcoding", "sessions", "startTime")
        j["name"] = .string(name)
        j["number"] = .int(Int64(number))
        j["groupTitle"] = .string(group)
        j["stealth"] = .bool(hidden)
        return j
    }
}

/// One entry in the guide.
struct Airing: Identifiable, Equatable, Sendable {
    enum Kind: Sendable { case program, redirect, offAir }
    var id: String { "\(Int(start.timeIntervalSince1970))-\(title)" }
    let kind: Kind
    let title: String
    var episode = ""
    var season: Int?, number: Int?
    var summary = ""
    var rating = ""
    var year: Int?
    var isMovie = false
    var isPremiere = false
    var event = ""
    var art: String?
    var poster: String?
    let start, stop: Date

    var length: TimeInterval { stop.timeIntervalSince(start) }
    func progress(at now: Date) -> Double { length > 0 ? min(1, max(0, now.timeIntervalSince(start) / length)) : 0 }

    var code: String {
        guard let number else { return "" }
        return season.map { "S\($0) E\(number)" } ?? "E\(number)"
    }
    /// The line under the title: the episode, or a film's year.
    var detail: String {
        if isMovie { return year.map { "Movie · \($0)" } ?? "Movie" }
        return [code, episode].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct ChannelGuide: Decodable, Sendable {
    let id: String
    let programs: [Airing]

    enum Key: String, CodingKey { case id, programs }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        id = try c.decode(String.self, forKey: .id)
        programs = try c.decode([Entry].self, forKey: .programs).map(\.airing).filter { $0.stop > $0.start }
    }

    private struct Entry: Decodable {
        struct Group: Decodable { let uuid: String?; let title: String?; let index: Int?; let summary: String?; let rating: String? }
        struct Program: Decodable {
            let uuid: String, type: String, title: String
            let summary: String?, rating: String?, year: Int?, episodeNumber: Int?, trackNumber: Int?
            let showId: String?, albumId: String?
            let season: Group?, show: Group?, album: Group?, artist: Group?
        }
        struct Custom: Decodable { let program: Program? }
        enum Either: Decodable {
            case program(Program), custom(Custom)
            init(from d: Decoder) throws {
                if let p = try? Program(from: d) { self = .program(p) } else { self = .custom(try Custom(from: d)) }
            }
        }
        let type: String, title: String?, channelName: String?, eventName: String?, isPremiere: Bool?
        let program: Either?
        let start: Double, stop: Double

        var airing: Airing {
            let from = Date(timeIntervalSince1970: start / 1000), to = Date(timeIntervalSince1970: stop / 1000)
            let p: Program? = switch program { case .program(let p): p; case .custom(let c): c.program; case nil: nil }
            guard type == "content" || type == "custom", let p else {
                let redirect = type == "redirect"
                return Airing(kind: redirect ? .redirect : .offAir, title: redirect ? "Showing \(channelName ?? "another channel")" : (title.flatMap { $0.isEmpty ? nil : $0 } ?? "Off the air"), start: from, stop: to)
            }
            var a = Airing(kind: .program, title: p.show?.title ?? p.artist?.title ?? p.title, start: from, stop: to)
            if p.type != "movie", a.title != p.title || p.type == "episode" { a.episode = p.title }
            a.season = p.season?.index
            a.number = p.episodeNumber
            a.summary = p.summary.flatMap { $0.isEmpty ? nil : $0 } ?? p.show?.summary ?? ""
            a.rating = p.rating ?? p.show?.rating ?? ""
            a.year = p.year
            a.isMovie = p.type == "movie"
            a.isPremiere = isPremiere ?? false
            a.event = eventName ?? ""
            a.art = p.uuid
            a.poster = p.show?.uuid ?? p.showId ?? p.album?.uuid ?? p.albumId ?? p.uuid
            return a
        }
    }
}

/// How much guide the server has made.
struct GuideStatus: Decodable, Sendable {
    struct Span: Decodable, Sendable { let end: String }
    let guideTimes: [String: Span]
    var end: Date? { guideTimes.values.compactMap { try? Date($0.end, strategy: .iso8601) }.max() }
}

/// A recipe for a channel: rules, not programmes.
struct Recipe: Identifiable, Sendable, Decodable {
    struct Role: Sendable { let id, label: String; let minimum: Int }
    let id: String, raw: JSON
    var name: String { raw["name"].string ?? "" }
    var about: String { raw["description"].string ?? "" }
    var category: String { raw["category"].string ?? "" }
    var roles: [Role] { raw["roles"].list.map { Role(id: $0["role"].string ?? "", label: $0["label"].string ?? "", minimum: $0["minPrograms"].int ?? 0) } }

    init(from decoder: Decoder) throws {
        let j = try JSON(from: decoder)
        id = j["id"].string ?? ""
        raw = j["blueprint"]
    }

    var symbol: String {
        switch category {
        case "classic-tv": "sun.max"
        case "movie": "popcorn"
        case "music": "music.note"
        case "binge": "play.square.stack"
        case "genre": "theatermasks"
        case "people": "person.2"
        case "decade": "clock.arrow.circlepath"
        case "network": "antenna.radiowaves.left.and.right"
        default: "shuffle"
        }
    }
}

struct RecipePreview: Decodable, Sendable {
    struct Match: Decodable, Sendable {
        struct Show: Decodable, Sendable { let name: String; let episodeCount: Int }
        let totalPrograms: Int, totalDurationMs: Double, topShows: [Show]
    }
    struct Role: Decodable, Sendable, Identifiable { let role, label: String; let preview: Match; var id: String { role } }
    let roles: [Role]
}

struct GuideSource: Decodable, Sendable, Identifiable {
    let id, name: String
    let channelCount: Int
    let lastRefreshError: String?
}

struct CableChannel: Decodable, Sendable, Identifiable {
    let id, name: String
    let number, icon: String?
    let airingCount: Int?
}

struct MirrorPreview: Decodable, Sendable {
    struct Match: Decodable, Sendable { let target: JSON; let label: String; let confidence: Double }
    struct Title: Decodable, Sendable, Identifiable {
        let key, title: String
        let isMovie: Bool
        let airingCount: Int
        let autoMatch: Match?
        let resolved: Match
        let candidates: [Match]
        var id: String { key }
        var empty: Bool { resolved.target["type"].string == "flex" }
    }
    let titles: [Title]
    let suggestedFallback: Match?
    /// Titles the library has. The server's own `unmatchedCount` counts airings.
    var owned: Int { titles.filter { $0.autoMatch != nil }.count }
}

struct Mirror: Decodable, Sendable {
    let id, sourceChannelName: String
    let sourceName, lastSyncError: String?
    let lastSyncedAt: Double?
}

struct StreamSession: Decodable, Sendable {
    struct Viewer: Decodable, Sendable { let ip: String; let userAgent: String? }
    let type, state: String
    let numConnections: Int
    let connections: [Viewer]
}

struct Health: Decodable, Sendable { let type: String; let context: String? }

struct MediaSource: Decodable, Sendable, Identifiable {
    struct Library: Decodable, Sendable { let id, name: String; let enabled: Bool; let lastScannedAt: Double? }
    let id, name, type: String
    let libraries: [Library]
}

struct ShowHit: Decodable, Sendable, Identifiable {
    let uuid, type, title: String
    let year: Int?
    let childCount: Int?
    var id: String { uuid }
}

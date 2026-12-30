import Foundation

/// A JSON value kept whole, so an object the app only partly understands (a channel, a blueprint) can go back to the
/// server with every field it came with.
enum JSON: Codable, Equatable {
    case null, bool(Bool), int(Int64), double(Double), string(String), array([JSON]), object([String: JSON])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Int64.self) { self = .int(v) }
        else if let v = try? c.decode(Double.self) { self = .double(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([JSON].self) { self = .array(v) }
        else { self = .object(try c.decode([String: JSON].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .int(let v): try c.encode(v)
        case .double(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    subscript(key: String) -> JSON {
        get { if case .object(let o) = self { o[key] ?? .null } else { .null } }
        set {
            guard case .object(var o) = self else { return }
            o[key] = newValue
            self = .object(o)
        }
    }

    mutating func remove(_ keys: String...) {
        guard case .object(var o) = self else { return }
        keys.forEach { o[$0] = nil }
        self = .object(o)
    }

    var string: String? { if case .string(let s) = self { s } else { nil } }
    var bool: Bool { if case .bool(let b) = self { b } else { false } }
    var int: Int? {
        switch self {
        case .int(let v): Int(v)
        case .double(let v): Int(exactly: v.rounded())
        default: nil
        }
    }
    var list: [JSON] { if case .array(let a) = self { a } else { [] } }
    var keys: [String] { if case .object(let o) = self { Array(o.keys) } else { [] } }
}

extension JSON: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    init(stringLiteral v: String) { self = .string(v) }
    init(booleanLiteral v: Bool) { self = .bool(v) }
    init(integerLiteral v: Int64) { self = .int(v) }
    init(arrayLiteral v: JSON...) { self = .array(v) }
    init(dictionaryLiteral v: (String, JSON)...) { self = .object(Dictionary(v, uniquingKeysWith: { $1 })) }
}

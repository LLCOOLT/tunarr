import ImageIO
import SwiftUI

/// Pictures from the server, sized down as they are read and kept on disk. `AsyncImage` can't send a password.
final class Artwork: @unchecked Sendable {
    static let shared = Artwork()
    private let memory = NSCache<NSString, UIImage>()
    private let session: URLSession

    private init() {
        let c = URLSessionConfiguration.default
        c.urlCache = URLCache(memoryCapacity: 0, diskCapacity: 200 << 20)
        c.requestCachePolicy = .returnCacheDataElseLoad
        c.timeoutIntervalForRequest = 20
        session = URLSession(configuration: c)
        memory.totalCostLimit = 80 << 20
    }

    private func key(_ u: URL, _ side: Int) -> NSString { "\(side) \(u.absoluteString)" as NSString }
    func held(_ u: URL, _ side: Int) -> UIImage? { memory.object(forKey: key(u, side)) }

    func load(_ u: URL, side: Int, server: Server) async -> UIImage? {
        if let i = held(u, side) { return i }
        var r = URLRequest(url: u)
        // The password goes to the server itself, never to a logo hosted somewhere else.
        if u.host() == server.base.host(), u.port == server.base.port { server.authorization.forEach { r.setValue($1, forHTTPHeaderField: $0) } }
        guard let (data, response) = try? await session.data(for: r), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        let i = await Task.detached { Self.scaled(data, side) }.value
        if let i { memory.setObject(i, forKey: key(u, side), cost: Int(i.size.width * i.size.height) * 4) }
        return i
    }

    private static func scaled(_ data: Data, _ side: Int) -> UIImage? {
        guard let s = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let o: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                  kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side]
        return CGImageSourceCreateThumbnailAtIndex(s, 0, o as CFDictionary).map { UIImage(cgImage: $0) }
    }

    func clear() { memory.removeAllObjects(); session.configuration.urlCache?.removeAllCachedResponses() }
}

/// A picture that fills whatever frame it is given.
struct Picture<Fallback: View>: View {
    let url: URL?
    let side: CGFloat
    var fit = false
    @ViewBuilder var fallback: Fallback
    @Environment(Store.self) private var store
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?

    private var pixels: Int { Int(side * scale) }

    var body: some View {
        Color.clear.overlay {
            if let i = image ?? url.flatMap({ Artwork.shared.held($0, pixels) }) {
                Image(uiImage: i).resizable().aspectRatio(contentMode: fit ? .fit : .fill)
            } else { fallback }
        }
        .clipped()
        // Clipping hides what spills over the edge but leaves it taking taps from whatever is beside it.
        .allowsHitTesting(false)
        .task(id: url) {
            guard let url, let server = store.server else { return image = nil }
            let i = await Artwork.shared.load(url, side: pixels, server: server)
            if !Task.isCancelled { image = i }
        }
        .accessibilityHidden(true)
    }
}

/// A channel's logo, or its number when it has none.
struct ChannelLogo: View {
    let channel: Channel
    var size: CGFloat = 44
    @Environment(Store.self) private var store
    var body: some View {
        Picture(url: store.server?.logo(channel.logo), side: size, fit: true) {
            Text("\(channel.number)").font(.system(size: size * 0.4, weight: .heavy, design: .rounded))
                .minimumScaleFactor(0.5).foregroundStyle(Color.accent).padding(4)
        }
        .frame(width: size, height: size)
        .background(Color.accentSoft, in: RoundedRectangle(cornerRadius: size * 0.22))
        .clipShape(RoundedRectangle(cornerRadius: size * 0.22))
    }
}

/// A programme's wide picture.
struct Still: View {
    let airing: Airing?
    var side: CGFloat = 400
    @Environment(Store.self) private var store
    var body: some View {
        Picture(url: airing?.art.flatMap { store.server?.artwork($0, airing?.isMovie == true ? "fanart" : "thumbnail") }, side: side) {
            ZStack {
                LinearGradient(colors: [.accentSoft, .raised], startPoint: .topLeading, endPoint: .bottomTrailing)
                Image(systemName: airing == nil || airing?.kind == .offAir ? "tv.slash" : "tv").font(.largeTitle).foregroundStyle(Color.accent.opacity(0.4))
            }
        }
    }
}

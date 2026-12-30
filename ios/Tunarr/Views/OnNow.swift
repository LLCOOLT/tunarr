import SwiftUI

struct OnNowScreen: View {
    @Environment(Store.self) private var store
    @Environment(\.watch) private var watch
    @AppStorage("favorites") private var kept = ""
    @AppStorage("group") private var group = ""

    private var favorites: Set<String> { Set(kept.split(separator: ",").map(String.init)) }
    private var groups: [String] { Array(Set(store.channels.map(\.group))).filter { !$0.isEmpty }.sorted() }
    private var shown: [Channel] {
        let all = groups.contains(group) ? store.channels.filter { $0.group == group } : store.channels
        return all.filter { favorites.contains($0.id) } + all.filter { !favorites.contains($0.id) }
    }

    var body: some View {
        NavigationStack {
            Group {
                if store.channels.isEmpty { ChannelsPlaceholder() } else {
                    TimelineView(.periodic(from: .now, by: 20)) { t in
                        ScrollView {
                            LazyVStack(spacing: 14) {
                                if let why = store.problem { Label(why, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(Color.warn) }
                                if groups.count > 1 { chips }
                                ForEach(shown) { c in card(c, t.date) }
                            }
                            .padding(16)
                        }
                        .refreshable { await store.refresh() }
                        .onChange(of: t.date) { if store.stale(at: t.date) { Task { await store.refresh() } } }
                    }
                }
            }
            .background(Color.page)
            .navigationTitle("On Now")
        }
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                ForEach([""] + groups, id: \.self) { g in
                    let on = g == (groups.contains(group) ? group : "")
                    Button(g.isEmpty ? "All" : g) { withAnimation { group = g } }
                        .font(.subheadline.weight(.medium)).padding(.horizontal, 14).padding(.vertical, 8)
                        .foregroundStyle(on ? Color.accentInk : .ink).background(on ? Color.accent : .surface, in: Capsule())
                        .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
    }

    private func card(_ c: Channel, _ now: Date) -> some View {
        let on = store.on(c, at: now), next = store.next(c, at: now)
        return Button { watch(c) } label: {
            VStack(alignment: .leading, spacing: 0) {
                Still(airing: on, side: 420).frame(height: 168)
                    .overlay(alignment: .topLeading) { HStack { if let on { tags(on) } }.padding(10) }
                    .overlay(alignment: .bottom) { if let on { Meter(value: on.progress(at: now)) } }
                HStack(alignment: .top, spacing: 12) {
                    ChannelLogo(channel: c)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 5) {
                            Text("\(c.number)  \(c.name)").font(.caption.weight(.semibold)).foregroundStyle(Color.accent).lineLimit(1)
                            if favorites.contains(c.id) { Image(systemName: "star.fill").font(.caption2).foregroundStyle(Color.warn).accessibilityLabel("Favorite") }
                        }
                        Text(on?.title ?? "No guide information").font(.headline).lineLimit(2).multilineTextAlignment(.leading)
                        if let on, !on.detail.isEmpty { Text(on.detail).font(.subheadline).foregroundStyle(Color.muted).lineLimit(1) }
                        if let next { Text("\(next.start.clock)  \(next.title)").font(.caption).foregroundStyle(Color.muted).lineLimit(1) }
                    }
                    Spacer(minLength: 0)
                }
                .padding(12)
            }
            .background(Color.surface).clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(Color.ink)
        .accessibilityElement(children: .combine).accessibilityHint("Plays the channel")
        .contextMenu {
            Button(favorites.contains(c.id) ? "Remove from Favorites" : "Add to Favorites", systemImage: "star") {
                withAnimation { kept = favorites.symmetricDifference([c.id]).sorted().joined(separator: ",") }
            }
        }
    }

    @ViewBuilder private func tags(_ a: Airing) -> some View {
        if a.isPremiere { tag("PREMIERE") }
        if !a.event.isEmpty { tag(a.event.uppercased()) }
    }
    private func tag(_ s: String) -> some View {
        Text(s).font(.caption2.weight(.heavy)).foregroundStyle(.white).padding(.horizontal, 8).padding(.vertical, 4).background(Color.black.opacity(0.7), in: Capsule())
    }
}

/// Everything known about one airing.
struct AiringSheet: View {
    let airing: Airing
    let channel: Channel
    @Environment(\.watch) private var watch
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Still(airing: airing, side: 420).frame(height: 200)
                VStack(alignment: .leading, spacing: 10) {
                    Text(airing.title).font(.title2.bold())
                    if !airing.detail.isEmpty { Text(airing.detail).foregroundStyle(Color.muted) }
                    HStack {
                        Pill(text: "\(channel.number) \(channel.name)")
                        if !airing.rating.isEmpty { Pill(text: airing.rating, color: .muted) }
                        if airing.isPremiere { Pill(text: "Premiere", color: .live) }
                        if !airing.event.isEmpty { Pill(text: airing.event, color: .warn) }
                    }
                    Label("\(airing.start.formatted(.dateTime.weekday(.wide))), \(airing.start.clock) – \(airing.stop.clock)", systemImage: "clock").font(.subheadline)
                    if !airing.summary.isEmpty { Text(airing.summary).font(.body) }
                    if airing.start <= .now, .now < airing.stop {
                        Button { dismiss(); watch(channel) } label: { Label("Watch Now", systemImage: "play.fill") }.buttonStyle(MainButton())
                    }
                }
                .padding(.horizontal, 20)
            }
            .padding(.bottom, 24)
        }
        .background(Color.page).presentationDetents([.medium, .large])
    }
}

import SwiftUI

struct GuideScreen: View {
    static let hours = 6.0, perHour: CGFloat = 190, row: CGFloat = 66, side: CGFloat = 74

    struct Pick: Identifiable { let airing: Airing; let channel: Channel; var id: String { channel.id + airing.id } }

    @Environment(Store.self) private var store
    @State private var start = Self.halfHour(.now)
    @State private var guide: [String: [Airing]] = [:]
    @State private var loading = false
    @State private var problem: String?
    @State private var pick: Pick?
    @State private var search = ""

    static func halfHour(_ d: Date) -> Date { Date(timeIntervalSince1970: (d.timeIntervalSince1970 / 1800).rounded(.down) * 1800) }

    /// Now, tonight's prime time, and the days ahead, as far as the server's guide goes.
    static func jumps(from now: Date, until end: Date, calendar: Calendar = .current) -> [(name: String, at: Date)] {
        var out = [("Now", halfHour(now))]
        if let eight = calendar.date(bySettingHour: 20, minute: 0, second: 0, of: now), eight > now.addingTimeInterval(1800) { out.append(("Tonight", eight)) }
        for d in 1...6 {
            guard let day = calendar.date(byAdding: .day, value: d, to: calendar.startOfDay(for: now)),
                  let evening = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: day) else { continue }
            out.append((d == 1 ? "Tomorrow" : day.formatted(.dateTime.weekday(.wide)), evening))
        }
        return out.filter { $0.0 == "Now" || $0.1 < end }
    }

    private var end: Date { store.guideEnd ?? .distantFuture }

    var body: some View {
        NavigationStack {
            Group {
                if store.channels.isEmpty { ChannelsPlaceholder() } else if !search.isEmpty { results } else {
                    VStack(spacing: 0) { header; if let problem { Notice(icon: "calendar.badge.exclamationmark", title: "No guide", text: problem, action: ("Try Again", { Task { await load() } })) } else { grid } }
                }
            }
            .background(Color.page)
            .navigationTitle("Guide").navigationBarTitleDisplayMode(.inline)
            .toolbar { if loading { ToolbarItem(placement: .topBarTrailing) { ProgressView() } } }
            .searchable(text: $search, prompt: "Find a show in this part of the guide")
        }
        .task(id: [start.timeIntervalSince1970, Double(store.channels.count)]) { await load() }
        .sheet(item: $pick) { AiringSheet(airing: $0.airing, channel: $0.channel) }
    }

    private func load() async {
        guard let s = store.server, !store.channels.isEmpty else { return }
        loading = true
        problem = nil
        do {
            let g = try await Store.guide(s, from: start, hours: Self.hours)
            guard !Task.isCancelled else { return }
            guide = g
        } catch is CancellationError { return } catch { problem = error.localizedDescription }
        loading = false
    }

    private var header: some View {
        HStack(spacing: 0) {
            step("chevron.left", "Earlier", -Self.hours)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    ForEach(Self.jumps(from: .now, until: end), id: \.name) { j in
                        Button(j.name) { start = j.at }.font(.subheadline.weight(.medium)).padding(.horizontal, 12).padding(.vertical, 7)
                            .foregroundStyle(j.at == start ? Color.accentInk : .ink).background(j.at == start ? Color.accent : .surface, in: Capsule())
                    }
                }
            }
            step("chevron.right", "Later", Self.hours).disabled(start.addingTimeInterval(Self.hours * 3600) >= end)
        }
        .padding(.vertical, 8)
    }

    private func step(_ icon: String, _ label: String, _ by: Double) -> some View {
        Button { start = start.addingTimeInterval(by * 3600) } label: { Image(systemName: icon).frame(width: 40, height: 36) }.accessibilityLabel(label)
    }

    private var grid: some View {
        let end = start.addingTimeInterval(Self.hours * 3600), width = Self.perHour * Self.hours
        return TimelineView(.everyMinute) { t in
            ScrollView(.vertical) {
                HStack(alignment: .top, spacing: 0) {
                    LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                        Section {
                            ForEach(store.channels) { c in
                                VStack(spacing: 2) { ChannelLogo(channel: c, size: 36); Text(c.logo.isEmpty ? c.name : "\(c.number)").font(.caption2.weight(.semibold)).foregroundStyle(Color.muted).lineLimit(1).padding(.horizontal, 3) }
                                    .frame(width: Self.side, height: Self.row).overlay(alignment: .bottom) { Divider() }
                                    .accessibilityLabel("\(c.number), \(c.name)")
                            }
                        } header: { Text(start.formatted(.dateTime.weekday(.abbreviated).day())).font(.caption.weight(.semibold)).frame(width: Self.side, height: 28).background(Color.raised) }
                    }
                    .frame(width: Self.side)
                    ScrollView(.horizontal) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ZStack(alignment: .topLeading) {
                                Color.raised
                                ForEach(0..<Int(Self.hours * 2), id: \.self) { i in
                                    Text(start.addingTimeInterval(Double(i) * 1800).clock).font(.caption.weight(.medium)).foregroundStyle(Color.muted)
                                        .padding(.leading, 6).frame(height: 28).offset(x: CGFloat(i) * Self.perHour / 2)
                                }
                            }
                            .frame(width: width, height: 28)
                            ForEach(store.channels) { c in lane(c, end, t.date).frame(width: width, height: Self.row, alignment: .topLeading) }
                        }
                        .overlay(alignment: .topLeading) {
                            if start <= t.date, t.date < end {
                                Rectangle().fill(Color.live.opacity(0.55)).frame(width: 1.5).offset(x: x(t.date)).allowsHitTesting(false).accessibilityHidden(true)
                            }
                        }
                    }
                }
            }
            .refreshable { await load() }
            .safeAreaInset(edge: .bottom) {
                if let last = store.guideEnd, last < end {
                    Text("Your server's guide ends \(last.formatted(.relative(presentation: .named))). For a longer one, raise the hours in Tunarr's XMLTV settings.")
                        .font(.caption).foregroundStyle(Color.muted).multilineTextAlignment(.center).padding(10).frame(maxWidth: .infinity).background(.bar)
                }
            }
        }
        .opacity(loading && guide.isEmpty ? 0.4 : 1)
    }

    private func x(_ d: Date) -> CGFloat { CGFloat(d.timeIntervalSince(start) / 3600) * Self.perHour }

    private func lane(_ c: Channel, _ end: Date, _ now: Date) -> some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            ForEach((guide[c.id] ?? []).filter { $0.stop > start && $0.start < end }) { a in
                let from = max(a.start, start), to = min(a.stop, end), w = x(to) - x(from), live = a.start <= now && now < a.stop
                Button { pick = Pick(airing: a, channel: c) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.title).font(.footnote.weight(.semibold)).lineLimit(1)
                        Text(a.detail.isEmpty ? a.start.clock : a.detail).font(.caption2).foregroundStyle(Color.muted).lineLimit(1)
                    }
                    .padding(.horizontal, 8).frame(width: max(2, w - 3), height: Self.row - 6, alignment: .leading)
                    .background(live ? Color.accentSoft : a.kind == .offAir ? Color.raised.opacity(0.5) : .surface, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(a.isPremiere || !a.event.isEmpty ? Color.warn : .line))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain).foregroundStyle(Color.ink).offset(x: x(from), y: 3)
                .accessibilityLabel("\(a.title), \(a.detail), \(a.start.clock) on \(c.name)")
            }
        }
    }

    private var results: some View {
        let hits = store.channels.flatMap { c in (guide[c.id] ?? []).filter { a in a.kind == .program && [a.title, a.episode].contains { $0.localizedCaseInsensitiveContains(search) } }.map { Pick(airing: $0, channel: c) } }
            .sorted { $0.airing.start < $1.airing.start }
        return List(hits) { h in
            Button { pick = h } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(h.airing.title).font(.headline)
                    if !h.airing.detail.isEmpty { Text(h.airing.detail).font(.subheadline).foregroundStyle(Color.muted) }
                    Text("\(h.airing.start.formatted(.dateTime.weekday().hour().minute())) on \(h.channel.number) \(h.channel.name)").font(.caption).foregroundStyle(Color.accent)
                }
            }
            .foregroundStyle(Color.ink)
        }
        .overlay { if hits.isEmpty { ContentUnavailableView.search(text: search) } }
    }
}

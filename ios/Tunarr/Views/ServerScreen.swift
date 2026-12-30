import SwiftUI

struct ServerScreen: View {
    @Environment(Store.self) private var store
    @State private var sessions: [String: [StreamSession]] = [:]
    @State private var health: [String: Health] = [:]
    @State private var sources: [MediaSource] = []
    @State private var loaded = false
    @State private var problem: String?
    @State private var leaving = false
    @State private var stopping: Channel?
    @State private var job = Job()
    @State private var scanned = Set<String>()

    private var troubles: [(key: String, value: Health)] { health.filter { ["error", "warning"].contains($0.value.type) }.sorted { $0.key < $1.key } }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("Address", value: store.server?.label ?? "")
                    LabeledContent("Version", value: store.version)
                    if let problem { Label(problem, systemImage: "wifi.exclamationmark").foregroundStyle(Color.bad) }
                    else if loaded, troubles.isEmpty { Label("Everything looks healthy", systemImage: "checkmark.circle.fill").foregroundStyle(Color.good) }
                    ForEach(troubles, id: \.key) { t in
                        VStack(alignment: .leading, spacing: 4) {
                            Label(Self.spaced(t.key), systemImage: "exclamationmark.triangle.fill").font(.subheadline.weight(.semibold)).foregroundStyle(t.value.type == "error" ? Color.bad : .warn)
                            if let c = t.value.context { Text(c).font(.caption).foregroundStyle(Color.muted) }
                        }
                    }
                }
                Section("Watching now") {
                    let live = store.channels.filter { !(sessions[$0.id] ?? []).isEmpty }
                    if live.isEmpty { Text("Nobody is watching.").foregroundStyle(Color.muted) }
                    ForEach(live) { c in
                        // One viewer can hold a stream and the wrapper around it, so count addresses.
                        let viewers = Set((sessions[c.id] ?? []).flatMap(\.connections).map(\.ip)).count
                        HStack(spacing: 12) {
                            ChannelLogo(channel: c, size: 36)
                            VStack(alignment: .leading) {
                                Text(c.name).font(.subheadline.weight(.semibold))
                                Text(viewers == 0 ? "Closing" : viewers == 1 ? "1 viewer" : "\(viewers) viewers").font(.caption).foregroundStyle(Color.muted)
                            }
                            Spacer()
                            Button("Stop") { stopping = c }.buttonStyle(.bordered).tint(.bad).disabled(job.running)
                        }
                    }
                }
                Section {
                    ForEach(sources) { s in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.name).font(.subheadline.weight(.semibold))
                                Text(s.libraries.filter(\.enabled).map(\.name).joined(separator: ", ")).font(.caption).foregroundStyle(Color.muted)
                            }
                            Spacer()
                            if scanned.contains(s.id) { Text("Scanning").font(.caption).foregroundStyle(Color.good) } else {
                                Button("Scan") { scan(s) }.buttonStyle(.bordered).disabled(job.running)
                            }
                        }
                    }
                } header: { Text("Libraries") } footer: { Text("A scan looks for new shows and movies. It can take a while on the server.") }
                if let s = store.server {
                    Section {
                        ShareLink(item: s.url("/api/channels.m3u")) { Label("Channel list (M3U)", systemImage: "list.and.film") }
                        ShareLink(item: s.url("/api/xmltv.xml")) { Label("TV guide (XMLTV)", systemImage: "calendar") }
                        Link(destination: s.url("/web")) { Label("Open the web app", systemImage: "safari") }
                    } header: { Text("Links") } footer: { Text("Give the first two to Plex, Jellyfin or another TV app on your network.") }
                }
                Section { Button("Disconnect", role: .destructive) { leaving = true } }
            }
            .navigationTitle("Server")
            .refreshable { await load() }
            .task { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(10)) } }
            .confirmationDialog("Disconnect from this server?", isPresented: $leaving, titleVisibility: .visible) {
                Button("Disconnect", role: .destructive) { store.disconnect() }
            } message: { Text("Nothing changes on the server. You can connect again at any time.") }
            .confirmationDialog("Stop \(stopping?.name ?? "")?", isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }), titleVisibility: .visible, presenting: stopping) { c in
                Button("Stop Stream", role: .destructive) {
                    job.run {
                        try await store.server?.send("DELETE", "/api/channels/\(c.id)/sessions")
                        await load()
                    }
                }
            } message: { _ in Text("Everyone watching this channel is cut off.") }
        }
        .reports(job)
    }

    /// `FfmpegVersion` reads as "Ffmpeg Version".
    static func spaced(_ s: String) -> String {
        s.replacing("HealthCheck", with: "").replacing(/([a-z])([A-Z])/) { "\($0.1) \($0.2)" }
    }

    private func load() async {
        guard let s = store.server else { return }
        do {
            async let a = s.get([String: [StreamSession]].self, "/api/sessions")
            async let b = s.get([String: Health].self, "/api/system/health")
            async let c = s.get([MediaSource].self, "/api/media-sources")
            let (x, y, z) = try await (a, b, c)
            (sessions, health, sources) = (x, y, z)
            problem = nil
            loaded = true
        } catch is CancellationError {} catch { problem = error.localizedDescription }
    }

    private func scan(_ m: MediaSource) {
        job.run {
            try await store.server?.send("POST", "/api/media-sources/\(m.id)/scan")
            scanned.insert(m.id)
        }
    }
}

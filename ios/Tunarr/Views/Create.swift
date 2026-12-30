import SwiftUI

/// The ways to make a channel from a phone.
struct CreateScreen: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var recipes: [Recipe] = []
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink { ShowSearch(done: finish) } label: { way("play.square.stack", "One show, all day", "Pick a show and it runs around the clock.") }
                    if store.hasMirrors {
                        NavigationLink { CableSources(done: finish) } label: { way("antenna.radiowaves.left.and.right", "Copy a cable channel", "Follow a real channel's schedule with shows you own.") }
                    }
                }
                if store.hasRecipes {
                    Section("Recipes") {
                        ForEach(recipes) { r in NavigationLink { RecipeScreen(recipe: r, done: finish) } label: { way(r.symbol, r.name, r.about) } }
                        if let problem { Text(problem).font(.footnote).foregroundStyle(Color.bad) } else if recipes.isEmpty { ProgressView() }
                    }
                }
            }
            .navigationTitle("New Channel").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .task {
            guard store.hasRecipes, let s = store.server else { return }
            do { recipes = try await s.get([Recipe].self, "/api/blueprints") } catch { problem = error.localizedDescription }
        }
    }

    private func finish() { dismiss(); Task { await store.refresh() } }

    private func way(_ icon: String, _ title: String, _ text: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.title3).foregroundStyle(Color.accent).frame(width: 40, height: 40).background(Color.accentSoft, in: RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 2) { Text(title).font(.headline); Text(text).font(.caption).foregroundStyle(Color.muted).lineLimit(3) }
        }
        .padding(.vertical, 3)
    }
}

/// The name, the number and the button that every way of making a channel ends with.
struct Finish: View {
    let ready: Bool
    @Binding var name: String
    let create: (Server, String, Int) async throws -> Void
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var number: Int?
    @State private var job = Job()

    private var clash: Channel? { store.channels.first { $0.number == number } }

    var body: some View {
        NameAndNumber(name: $name, number: $number, clash: clash)
        Section {
            Button {
                job.run {
                    guard let s = store.server, let number else { return }
                    try await create(s, name.trimmingCharacters(in: .whitespaces), number)
                    done()
                }
            } label: { if job.running { HStack { ProgressView().tint(.accentInk); Text("Building the schedule") } } else { Text("Create Channel") } }
                .buttonStyle(MainButton()).listRowInsets(EdgeInsets())
                .disabled(!ready || job.running || name.trimmingCharacters(in: .whitespaces).isEmpty || (number ?? 0) < 1 || clash != nil)
        }
        .onAppear { if number == nil { number = store.freeNumber } }
        .reports(job)
    }
}

private struct RecipeScreen: View {
    let recipe: Recipe
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var preview: RecipePreview?
    @State private var problem: String?
    @State private var name: String

    init(recipe: Recipe, done: @escaping () -> Void) {
        self.recipe = recipe
        self.done = done
        _name = State(initialValue: recipe.name)
    }

    /// Roles with nothing in the library to fill them. Those hours would be off the air.
    private var empty: [RecipePreview.Role] {
        (preview?.roles ?? []).filter { r in r.preview.totalPrograms < max(1, recipe.roles.first { $0.id == r.role }?.minimum ?? 1) }
    }
    private var nothing: Bool { preview.map { $0.roles.allSatisfy { $0.preview.totalPrograms == 0 } } ?? true }

    var body: some View {
        Form {
            Section { Text(recipe.about) }
            Section("From your library") {
                if let preview {
                    ForEach(preview.roles) { r in
                        VStack(alignment: .leading, spacing: 4) {
                            LabeledContent(r.label) { Text("\(r.preview.totalPrograms)").monospacedDigit().foregroundStyle(r.preview.totalPrograms == 0 ? Color.bad : .accent) }
                            if !r.preview.topShows.isEmpty { Text(r.preview.topShows.prefix(4).map(\.name).joined(separator: ", ")).font(.caption).foregroundStyle(Color.muted) }
                        }
                    }
                    if nothing { Text("Nothing in your library fits this recipe.").foregroundStyle(Color.bad) }
                    else if !empty.isEmpty { Text("Nothing fits \(empty.map(\.label).formatted(.list(type: .and))), so the channel would be off the air at those times.").font(.footnote).foregroundStyle(Color.warn) }
                } else if let problem { Text(problem).foregroundStyle(Color.bad) } else { ProgressView() }
            }
            Finish(ready: !nothing, name: $name, create: { s, name, number in
                try await s.send("POST", "/api/blueprints/create-channel", body: ["blueprint": recipe.raw, "channelName": .string(name), "channelNumber": .int(Int64(number))], timeout: 180)
            }, done: done)
        }
        .navigationTitle(recipe.name).navigationBarTitleDisplayMode(.inline)
        .task {
            guard let s = store.server else { return }
            do { preview = try await s.post(RecipePreview.self, "/api/blueprints/preview", ["blueprint": recipe.raw]) } catch { problem = error.localizedDescription }
        }
    }
}

private struct ShowSearch: View {
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var text = ""
    @State private var hits: [ShowHit] = []
    @State private var searching = true
    @State private var problem: String?

    private struct Page: Decodable, Sendable { let results: [ShowHit] }

    var body: some View {
        List(hits) { h in
            NavigationLink { ShowChannel(show: h, done: done) } label: {
                HStack(spacing: 12) {
                    Picture(url: store.server?.artwork(h.uuid, "poster"), side: 90) { Image(systemName: "tv").foregroundStyle(Color.muted) }
                        .frame(width: 44, height: 64).background(Color.raised).clipShape(RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading) {
                        Text(h.title).font(.headline)
                        Text([h.year.map(String.init), h.childCount.map { $0 == 1 ? "1 season" : "\($0) seasons" }].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.muted)
                    }
                }
            }
        }
        .overlay {
            if let problem { Notice(icon: "exclamationmark.magnifyingglass", title: "Search didn't work", text: problem) }
            else if searching, hits.isEmpty { ProgressView() }
            else if hits.isEmpty { if text.isEmpty { Notice(icon: "tv", title: "No shows", text: "Tunarr hasn't found any shows in your libraries yet.") } else { ContentUnavailableView.search(text: text) } }
        }
        .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Show name")
        .navigationTitle("Pick a Show").navigationBarTitleDisplayMode(.inline)
        .task(id: text) {
            searching = true
            do {
                if !text.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
                guard let s = store.server else { return }
                let isShow: JSON = ["type": "value", "fieldSpec": ["key": "type", "name": "Type", "op": "=", "type": "string", "value": ["show"]]]
                hits = try await s.post(Page.self, "/api/programs/search", ["query": ["query": .string(text), "filter": isShow], "limit": 60]).results.filter { $0.type == "show" }
                problem = nil
            } catch is CancellationError { return } catch { problem = error.localizedDescription }
            searching = false
        }
    }
}

private struct ShowChannel: View {
    let show: ShowHit
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var shuffled = false
    @State private var match: RecipePreview.Match?
    @State private var problem: String?
    @State private var name: String

    init(show: ShowHit, done: @escaping () -> Void) {
        self.show = show
        self.done = done
        _name = State(initialValue: show.title)
    }

    private var query: JSON { ["programTypes": ["episode"], "groupingId": .string(show.uuid)] }

    var body: some View {
        Form {
            Section {
                if let match { LabeledContent("Episodes", value: "\(match.totalPrograms)"); LabeledContent("Running time", value: "\(Int(match.totalDurationMs / 3_600_000)) hours") }
                else if let problem { Text(problem).foregroundStyle(Color.bad) } else { ProgressView() }
                Picker("Order", selection: $shuffled) { Text("In order").tag(false); Text("Shuffled").tag(true) }.pickerStyle(.segmented)
            }
            Finish(ready: (match?.totalPrograms ?? 0) > 0, name: $name, create: { s, name, number in
                let (preset, role) = shuffled ? ("24-7-shuffle", "all") : ("binge-channel", "show")
                try await s.send("POST", "/api/auto-channels/create", body: [
                    "presetId": .string(preset), "contentAssignments": .object([role: ["query": query]]),
                    "channelName": .string(name), "channelNumber": .int(Int64(number)),
                ], timeout: 180)
            }, done: done)
        }
        .navigationTitle(show.title).navigationBarTitleDisplayMode(.inline)
        .task {
            guard let s = store.server else { return }
            do { match = try await s.post(RecipePreview.Match.self, "/api/auto-channels/preview-content", query) } catch { problem = error.localizedDescription }
        }
    }
}

private struct CableSources: View {
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var sources: [GuideSource]?
    @State private var name = ""
    @State private var link = ""
    @State private var problem: String?
    @State private var job = Job()

    var body: some View {
        Form {
            if let sources {
                if !sources.isEmpty {
                    Section("TV listings") {
                        ForEach(sources) { s in
                            NavigationLink { CableChannels(source: s, done: done) } label: {
                                VStack(alignment: .leading) {
                                    Text(s.name).font(.headline)
                                    Text(s.lastRefreshError ?? "\(s.channelCount) channels").font(.caption).foregroundStyle(s.lastRefreshError == nil ? Color.muted : .bad)
                                }
                            }
                        }
                    }
                }
                Section {
                    TextField("Name", text: $name)
                    TextField("Web address of an XMLTV file", text: $link).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button { add() } label: { if job.running { HStack { ProgressView(); Text("Reading the listings") } } else { Text("Add") } }
                        .disabled(job.running || name.trimmingCharacters(in: .whitespaces).isEmpty || URL(string: link)?.host() == nil)
                } header: { Text("Add listings") } footer: { Text("Tunarr needs a TV guide to copy from. The web app can also upload a file or use Plex's guide.") }
            } else if let problem { Text(problem).foregroundStyle(Color.bad) } else { ProgressView() }
        }
        .navigationTitle("Copy a Cable Channel").navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .reports(job)
    }

    private func load() async {
        guard let s = store.server else { return }
        do { sources = try await s.get([GuideSource].self, "/api/guide-sources") } catch { problem = error.localizedDescription }
    }

    private func add() {
        job.run {
            guard let s = store.server else { return }
            try await s.send("POST", "/api/guide-sources", body: ["name": .string(name), "config": ["type": "xmltv", "url": .string(link)]], timeout: 300)
            (name, link) = ("", "")
            await load()
        }
    }
}

private struct CableChannels: View {
    let source: GuideSource
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var all: [CableChannel]?
    @State private var text = ""
    @State private var problem: String?

    var body: some View {
        List((all ?? []).filter { text.isEmpty || $0.name.localizedCaseInsensitiveContains(text) || $0.number == text }) { c in
            NavigationLink { MirrorScreen(source: source, cable: c, done: done) } label: {
                HStack(spacing: 12) {
                    Picture(url: c.icon.flatMap(URL.init(string:)), side: 40, fit: true) { Image(systemName: "tv").foregroundStyle(Color.muted) }.frame(width: 40, height: 40)
                    Text(c.name).font(.headline)
                    Spacer()
                    if let n = c.number { Text(n).foregroundStyle(Color.muted) }
                }
            }
        }
        .overlay { if let problem { Notice(icon: "calendar.badge.exclamationmark", title: "No channels", text: problem) } else if all == nil { ProgressView() } }
        .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Channel name or number")
        .navigationTitle(source.name).navigationBarTitleDisplayMode(.inline)
        .task {
            guard let s = store.server else { return }
            do { all = try await s.get([CableChannel].self, "/api/guide-sources/\(source.id)/channels", timeout: 90) } catch { problem = error.localizedDescription }
        }
    }
}

/// What the copy would air, title by title, with the chance to put a wrong match right.
private struct MirrorScreen: View {
    let source: GuideSource, cable: CableChannel
    let done: () -> Void
    @Environment(Store.self) private var store
    @State private var preview: MirrorPreview?
    @State private var overrides: [String: JSON] = [:]
    @State private var filling = true
    @State private var fallback: MirrorPreview.Match?
    @State private var working = false
    @State private var problem: String?
    @State private var name: String

    init(source: GuideSource, cable: CableChannel, done: @escaping () -> Void) {
        self.source = source
        self.cable = cable
        self.done = done
        _name = State(initialValue: cable.name)
    }

    private var request: JSON {
        var options: JSON = ["overrides": .object(overrides)]
        if filling, let fallback { options["fallback"] = fallback.target }
        return ["sourceId": .string(source.id), "sourceChannelId": .string(cable.id), "options": options]
    }

    var body: some View {
        Form {
            if let preview {
                Section {
                    LabeledContent("Titles you own", value: "\(preview.owned) of \(preview.titles.count)")
                    if let fallback { Toggle("Fill the gaps with \(fallback.label)", isOn: $filling) }
                } footer: { Text("The channel follows \(cable.name)'s timetable using your own library, and keeps following it.") }
                Section("Schedule") {
                    ForEach(preview.titles) { t in
                        Menu {
                            ForEach(Array(t.candidates.enumerated()), id: \.offset) { _, c in Button(c.label) { overrides[t.key] = c.target } }
                            if overrides[t.key] != nil { Button("Use the automatic match") { overrides[t.key] = nil } }
                            Button("Leave this slot empty") { overrides[t.key] = ["type": "flex"] }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(t.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                                    Text(t.empty ? "Off the air" : t.resolved.label).font(.caption).foregroundStyle(t.empty ? Color.warn : .accent)
                                }
                                Spacer()
                                Text("\(t.airingCount)×").font(.caption).foregroundStyle(Color.muted).accessibilityLabel("\(t.airingCount) airings")
                                Image(systemName: "chevron.up.chevron.down").font(.caption2).foregroundStyle(Color.muted)
                            }
                        }
                    }
                }
                .opacity(working ? 0.5 : 1)
                Finish(ready: preview.titles.contains { !$0.empty } && !working, name: $name, create: { s, name, number in
                    var b = request
                    b["channel"] = ["name": .string(name), "number": .int(Int64(number))]
                    if let icon = cable.icon { b["channel"]["icon"] = .string(icon) }
                    try await s.send("POST", "/api/guide-mirrors", body: b, timeout: 180)
                }, done: done)
            } else if problem == nil { HStack { ProgressView(); Text("Matching the schedule to your library") } }
            if let problem { Text(problem).foregroundStyle(Color.bad) }
        }
        .navigationTitle(cable.name).navigationBarTitleDisplayMode(.inline)
        .task(id: request) {
            guard let s = store.server else { return }
            working = true
            do {
                let p = try await s.post(MirrorPreview.self, "/api/guide-mirrors/preview", request, timeout: 120)
                guard !Task.isCancelled else { return }
                preview = p
                if fallback == nil { fallback = p.suggestedFallback }
                problem = nil
            } catch is CancellationError { return } catch { problem = error.localizedDescription }
            working = false
        }
    }
}

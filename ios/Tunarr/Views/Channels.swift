import SwiftUI

struct ChannelsScreen: View {
    @Environment(Store.self) private var store
    @State private var creating = false

    var body: some View {
        NavigationStack {
            Group {
                if store.channels.isEmpty { ChannelsPlaceholder() } else {
                    List(store.channels) { c in
                        NavigationLink(value: c.id) {
                            HStack(spacing: 12) {
                                ChannelLogo(channel: c)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(c.number)  \(c.name)").font(.headline)
                                    Text([c.group, "\(c.programCount) programs"].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.muted)
                                }
                                Spacer()
                                if c.hidden { Image(systemName: "eye.slash").foregroundStyle(Color.muted).accessibilityLabel("Hidden from TV guides") }
                            }
                        }
                    }
                    .refreshable { await store.refresh() }
                }
            }
            .background(Color.page)
            .navigationTitle("Channels")
            .navigationDestination(for: String.self) { ChannelScreen(id: $0) }
            .toolbar { Button("New Channel", systemImage: "plus") { creating = true } }
            .sheet(isPresented: $creating) { CreateScreen() }
        }
    }
}

struct ChannelScreen: View {
    let id: String
    @Environment(Store.self) private var store
    @Environment(\.watch) private var watch
    @Environment(\.dismiss) private var dismiss
    @State private var ahead: [Airing] = []
    @State private var mirror: Mirror?
    @State private var editing = false
    @State private var deleting = false
    @State private var pick: Airing?
    @State private var problem: String?
    @State private var job = Job()

    private var channel: Channel? { store.channels.first { $0.id == id } }

    var body: some View {
        Group {
            if let c = channel { page(c) } else { Notice(icon: "tv.slash", title: "This channel is gone", text: "It may have been deleted on the server.") }
        }
        .background(Color.page)
        .navigationTitle(channel?.name ?? "").navigationBarTitleDisplayMode(.inline)
        .reports(job)
    }

    private func page(_ c: Channel) -> some View {
        List {
            Section {
                VStack(spacing: 14) {
                    HStack(spacing: 14) {
                        ChannelLogo(channel: c, size: 64)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Channel \(c.number)").font(.caption.weight(.semibold)).foregroundStyle(Color.accent)
                            Text(c.name).font(.title2.bold())
                            Text("\(c.programCount) programs").font(.subheadline).foregroundStyle(Color.muted)
                        }
                        Spacer()
                    }
                    Button { watch(c) } label: { Label("Watch", systemImage: "play.fill") }.buttonStyle(MainButton())
                }
                .padding(.vertical, 6)
            }
            if let m = mirror {
                Section("Follows a cable channel") {
                    LabeledContent(m.sourceChannelName, value: m.sourceName ?? "")
                    if let at = m.lastSyncedAt { LabeledContent("Last updated", value: Date(timeIntervalSince1970: at / 1000).formatted(.relative(presentation: .named))) }
                    if let why = m.lastSyncError { Text(why).font(.footnote).foregroundStyle(Color.bad) }
                    Button("Update Schedule Now") {
                        job.run {
                            guard let s = store.server else { return }
                            try await s.send("POST", "/api/guide-mirrors/\(m.id)/resync", timeout: 120)
                            await load(c)
                            await store.refresh()
                        }
                    }
                    .disabled(job.running)
                }
            }
            Section("Coming up") {
                if let problem { Text(problem).font(.footnote).foregroundStyle(Color.bad) }
                else if ahead.isEmpty { Text("Nothing in the guide yet.").foregroundStyle(Color.muted) }
                ForEach(ahead) { a in
                    Button { pick = a } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Text(a.start.clock).font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted).frame(width: 74, alignment: .leading)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(a.title).font(.subheadline.weight(.semibold))
                                if !a.detail.isEmpty { Text(a.detail).font(.caption).foregroundStyle(Color.muted) }
                            }
                            Spacer()
                            if a.isPremiere { Pill(text: "Premiere", color: .live) } else if !a.event.isEmpty { Pill(text: a.event, color: .warn) }
                        }
                    }
                    .foregroundStyle(Color.ink)
                }
            }
            Section { Button("Delete Channel", role: .destructive) { deleting = true }.disabled(job.running) }
        }
        .toolbar { Button("Edit") { editing = true } }
        .task(id: c.programCount) { await load(c) }
        .refreshable { await store.refresh(); await load(c) }
        .sheet(isPresented: $editing) { EditScreen(channel: c) }
        .sheet(item: $pick) { AiringSheet(airing: $0, channel: c) }
        .confirmationDialog("Delete \(c.name)?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete Channel", role: .destructive) {
                job.run {
                    guard let s = store.server else { return }
                    try await s.send("DELETE", "/api/channels/\(c.id)", timeout: 60)
                    dismiss()
                    await store.refresh()
                }
            }
        } message: { Text("The channel and its schedule are removed from the server for everyone. Your shows and movies stay.") }
    }

    private func load(_ c: Channel) async {
        guard let s = store.server else { return }
        do {
            ahead = try await s.get(ChannelGuide.self, "/api/channels/\(c.id)/lineup", Store.span(.now, 24, "from", "to")).programs
            problem = nil
        } catch ServerError.missing { ahead = [] } catch is CancellationError {} catch { problem = error.localizedDescription }
        if store.hasMirrors { mirror = try? await s.get(Mirror?.self, "/api/channels/\(c.id)/guide-mirror") }
    }
}

struct EditScreen: View {
    let channel: Channel
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var number: Int?
    @State private var group: String
    @State private var hidden: Bool
    @State private var job = Job()

    init(channel: Channel) {
        self.channel = channel
        _name = State(initialValue: channel.name)
        _number = State(initialValue: channel.number)
        _group = State(initialValue: channel.group)
        _hidden = State(initialValue: channel.hidden)
    }

    private var clash: Channel? { store.channels.first { $0.number == number && $0.id != channel.id } }

    var body: some View {
        NavigationStack {
            Form {
                NameAndNumber(name: $name, number: $number, clash: clash)
                Section { TextField("Group", text: $group) } header: { Text("Group") } footer: { Text("Groups become the filters on the On Now screen, and sort channels in other TV apps.") }
                Section { Toggle("Hide from TV guides", isOn: $hidden) } footer: { Text("Leaves the channel out of the lists Tunarr gives to Plex and other TV apps.") }
            }
            .navigationTitle("Edit Channel").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if job.running { ProgressView() } else {
                        Button("Save") { save() }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || (number ?? 0) < 1 || clash != nil)
                    }
                }
            }
        }
        .reports(job)
    }

    private func save() {
        job.run {
            guard let s = store.server, let number else { return }
            // Read again first: someone may have changed the channel in the web app since the list was loaded.
            let now = try await s.get(Channel.self, "/api/channels/\(channel.id)")
            try await s.send("PUT", "/api/channels/\(channel.id)", body: now.edited(name: name.trimmingCharacters(in: .whitespaces), number: number, group: group, hidden: hidden), timeout: 60)
            await store.refresh()
            dismiss()
        }
    }
}

struct NameAndNumber: View {
    @Binding var name: String
    @Binding var number: Int?
    let clash: Channel?
    var body: some View {
        Section {
            LabeledContent("Name") { TextField("Name", text: $name).multilineTextAlignment(.trailing) }
            LabeledContent("Number") { TextField("Number", value: $number, format: .number.grouping(.never)).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
        } header: { Text("Channel") } footer: {
            if let clash { Text("\(clash.name) already has this number.").foregroundStyle(Color.bad) }
        }
    }
}

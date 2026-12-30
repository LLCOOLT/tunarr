import SwiftUI

@main
struct TunarrApp: App {
    @State private var store = Store()
    var body: some Scene {
        WindowGroup {
            Group { if store.server == nil { ConnectScreen() } else { MainTabs() } }
                .environment(store).tint(.accent)
        }
    }
}

private struct MainTabs: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var watching: Channel?

    var body: some View {
        TabView {
            Tab("On Now", systemImage: "play.tv") { OnNowScreen() }
            Tab("Guide", systemImage: "calendar") { GuideScreen() }
            Tab("Channels", systemImage: "square.stack.3d.up") { ChannelsScreen() }
            Tab("Server", systemImage: "server.rack") { ServerScreen() }
        }
        .environment(\.watch, Watch { watching = $0 })
        .fullScreenCover(item: $watching) { PlayerScreen(first: $0) }
        .onChange(of: phase, initial: true) { if phase == .active { Task { await store.refresh() } } }
    }
}

/// Starts a channel playing, from any screen.
struct Watch {
    var start: @MainActor (Channel) -> Void = { _ in }
    @MainActor func callAsFunction(_ c: Channel) { start(c) }
}
extension EnvironmentValues { @Entry var watch = Watch() }

/// What a list of channels shows while it has none.
struct ChannelsPlaceholder: View {
    @Environment(Store.self) private var store
    var body: some View {
        if let why = store.problem {
            Notice(icon: "wifi.exclamationmark", title: "No connection", text: why, action: ("Try Again", { Task { await store.refresh() } }))
        } else if store.loaded {
            Notice(icon: "tv", title: "No channels yet", text: "Make your first one in the Channels tab.")
        } else {
            ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

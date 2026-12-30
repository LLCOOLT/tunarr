import AVKit
import SwiftUI

/// Full-screen TV. Swipe up or down to change channel, tap for the controls.
struct PlayerScreen: View {
    let first: Channel
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var height
    @State private var tuner = Tuner()
    @State private var picture = PictureInPicture()
    @State private var controls = true
    @State private var list = false
    @State private var now = Date.now
    @State private var hide: Task<Void, Never>?

    private var channel: Channel { tuner.channel ?? first }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            PictureLayer(player: tuner.player, picture: picture).ignoresSafeArea()
            if tuner.state != .playing { waiting }
            Color.clear.contentShape(Rectangle()).ignoresSafeArea()
                .onTapGesture { withAnimation { controls.toggle() }; arm() }
                .gesture(DragGesture(minimumDistance: 40).onEnded { g in
                    guard abs(g.translation.height) > abs(g.translation.width) else { return }
                    flip(g.translation.height < 0 ? 1 : -1)
                })
                .accessibilityLabel("\(channel.number), \(channel.name)")
                .accessibilityAdjustableAction { flip($0 == .increment ? 1 : -1) }
            if case .failed(let why) = tuner.state { failure(why) }
            // Hidden, not removed: a button that is being rebuilt as it is pressed loses the press.
            overlay.opacity(controls ? 1 : 0).allowsHitTesting(controls).accessibilityHidden(!controls)
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                now = .now
                if store.stale(at: now) { await store.refresh() }
            }
        }
        .environment(\.colorScheme, .dark)
        .statusBarHidden()
        .persistentSystemOverlays(controls ? .automatic : .hidden)
        .sensoryFeedback(.selection, trigger: channel.id)
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true
            tuner.listen()
            tuner.flip = { flip($0) }
            tune(first)
        }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false; hide?.cancel(); picture.end(); tuner.stop() }
        .onChange(of: tuner.state) { arm() }
        .sheet(isPresented: $list) { ChannelPicker(current: channel) { tune($0) } }
    }

    private func tune(_ c: Channel) {
        guard let s = store.server else { return }
        now = .now
        tuner.tune(c, on: s)
        tuner.describe(store.on(c, at: .now))
        withAnimation { controls = true }
        arm()
    }

    private func flip(_ by: Int) {
        let all = store.channels
        guard all.count > 1, let i = all.firstIndex(where: { $0.id == channel.id }) else { return }
        tune(all[(i + by + all.count) % all.count])
    }

    /// The controls leave by themselves, but only once there is a picture to look at.
    private func arm() {
        hide?.cancel()
        guard controls, tuner.state == .playing, !tuner.paused, !UIAccessibility.isVoiceOverRunning else { return }
        hide = Task {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { withAnimation { controls = false } }
        }
    }

    private var waiting: some View {
        ZStack {
            Still(airing: store.on(channel, at: now), side: 700).blur(radius: 30).opacity(0.45).ignoresSafeArea()
            if tuner.state == .tuning {
                ProgressView().controlSize(.large).tint(.white).accessibilityLabel("Tuning to \(channel.name)")
            }
        }
    }

    private func failure(_ why: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "tv.slash").font(.largeTitle)
            Text("This channel didn't start").font(.headline)
            Text(why).font(.footnote).foregroundStyle(.white.opacity(0.75)).multilineTextAlignment(.center).lineLimit(6)
            Button("Try Again") { tune(channel) }.buttonStyle(.borderedProminent)
        }
        .foregroundStyle(.white).padding(24).frame(maxWidth: 380)
    }

    private var overlay: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                round("xmark", "Close") { dismiss() }
                Spacer()
                if let p = tuner.previous { round("arrow.uturn.backward", "Back to \(p.name)") { tune(p) } }
                if picture.available { round("pip.enter", "Picture in picture") { picture.begin() } }
                AirPlay().frame(width: 44, height: 44).background(.black.opacity(0.45), in: Circle())
                round("list.bullet", "Channels") { list = true }
            }
            Spacer()
            HStack(alignment: .bottom, spacing: 14) {
                // On its side the phone has no room for both the banner and the reason a channel failed.
                if case .failed = tuner.state, height == .compact { Spacer() } else { banner }
                VStack(spacing: 10) {
                    round("chevron.up", "Next channel") { flip(1) }
                    round(tuner.paused ? "play.fill" : "pause.fill", tuner.paused ? "Play" : "Pause") { tuner.toggle(); arm() }
                    round("chevron.down", "Previous channel") { flip(-1) }
                }
            }
        }
        .padding(16)
    }

    private var banner: some View {
        let on = store.on(channel, at: now), next = store.next(channel, at: now)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                ChannelLogo(channel: channel, size: 38)
                Text("\(channel.number)").font(.title2.weight(.heavy)).monospacedDigit()
                Text(channel.name).font(.headline).lineLimit(1)
            }
            Text(on?.title ?? "No guide information").font(.title3.bold()).lineLimit(2)
            if let on {
                if !on.detail.isEmpty { Text(on.detail).font(.subheadline).foregroundStyle(.white.opacity(0.8)).lineLimit(1) }
                Meter(value: on.progress(at: now))
                Text("\(on.start.clock) – \(on.stop.clock)" + (next.map { "   Next: \($0.title)" } ?? "")).font(.caption).foregroundStyle(.white.opacity(0.75)).lineLimit(1)
            }
        }
        .foregroundStyle(.white).padding(14).frame(maxWidth: 460, alignment: .leading)
        .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 16)).frame(maxWidth: .infinity, alignment: .leading)
        .allowsHitTesting(false)
    }

    private func round(_ icon: String, _ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Image(systemName: icon).font(.headline).frame(width: 44, height: 44).background(.black.opacity(0.45), in: Circle()) }
            .foregroundStyle(.white).accessibilityLabel(label)
    }
}

private struct ChannelPicker: View {
    let current: Channel
    let pick: (Channel) -> Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollViewReader { p in
                List(store.channels) { c in
                    Button { pick(c); dismiss() } label: {
                        HStack(spacing: 12) {
                            ChannelLogo(channel: c, size: 40)
                            VStack(alignment: .leading) {
                                Text("\(c.number)  \(c.name)").font(.subheadline.weight(.semibold))
                                Text(store.on(c, at: .now)?.title ?? "No guide information").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if c.id == current.id { Image(systemName: "speaker.wave.2.fill").foregroundStyle(Color.accent) }
                        }
                    }
                    .foregroundStyle(Color.ink).id(c.id)
                }
                .onAppear { p.scrollTo(current.id, anchor: .center) }
            }
            .navigationTitle("Channels").navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}

@MainActor @Observable
final class PictureInPicture {
    private var controller: AVPictureInPictureController?
    var available: Bool { controller != nil }
    func attach(_ layer: AVPlayerLayer) {
        guard controller == nil, AVPictureInPictureController.isPictureInPictureSupported() else { return }
        controller = AVPictureInPictureController(playerLayer: layer)
        controller?.canStartPictureInPictureAutomaticallyFromInline = true
    }
    func begin() { controller?.startPictureInPicture() }
    func end() { controller?.stopPictureInPicture(); controller = nil }
}

private struct PictureLayer: UIViewRepresentable {
    let player: AVPlayer
    let picture: PictureInPicture
    final class Plane: UIView { override class var layerClass: AnyClass { AVPlayerLayer.self } }
    func makeUIView(context: Context) -> Plane {
        let v = Plane()
        if let l = v.layer as? AVPlayerLayer {
            l.player = player
            Task { @MainActor in picture.attach(l) }
        }
        return v
    }
    func updateUIView(_ v: Plane, context: Context) {}
}

private struct AirPlay: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let v = AVRoutePickerView()
        v.tintColor = .white
        v.prioritizesVideoDevices = true
        return v
    }
    func updateUIView(_ v: AVRoutePickerView, context: Context) {}
}

import AVFoundation
import MediaPlayer
import Observation

/// Tunes one channel at a time.
@MainActor @Observable
final class Tuner {
    enum State: Equatable { case tuning, playing, failed(String) }

    let player = AVPlayer()
    private(set) var state = State.tuning
    private(set) var paused = false
    private(set) var channel: Channel?
    private(set) var previous: Channel?
    /// The remote on the lock screen, headphones or a car asks for the channel above or below.
    @ObservationIgnored var flip: (Int) -> Void = { _ in }
    @ObservationIgnored private var tuning: Task<Void, Never>?
    @ObservationIgnored private var watch: [NSKeyValueObservation] = []
    @ObservationIgnored private var commands: [(MPRemoteCommand, Any)] = []

    func tune(_ c: Channel, on server: Server) {
        if let channel, channel.id != c.id { previous = channel }
        channel = c
        state = .tuning
        tuning?.cancel()
        watch = []
        player.pause()
        player.replaceCurrentItem(with: nil)
        tuning = Task {
            do {
                // Flipping past a channel must not start it: every start costs the server a transcode.
                try await Task.sleep(for: .milliseconds(450))
                // Tunarr holds this request until the channel has a picture, which can outlast the player's own patience.
                // It also says why when the channel can't start.
                let url = server.stream(c)
                var r = URLRequest(url: url, timeoutInterval: 60)
                server.authorization.forEach { r.setValue($1, forHTTPHeaderField: $0) }
                let (data, response) = try await URLSession.shared.data(for: r)
                try Task.checkCancellation()
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard code == 200 else {
                    return fail(code == 401 ? ServerError.signIn.localizedDescription : Server.reason(data) ?? "Tunarr couldn't start this channel (error \(code)).")
                }
                guard data.starts(with: Data("#EXTM3U".utf8)) else { return fail("Tunarr didn't send a video stream for this channel.") }
                start(AVURLAsset(url: url, options: server.authorization.isEmpty ? nil : ["AVURLAssetHTTPHeaderFieldsKey": server.authorization]))
            } catch is CancellationError {} catch {
                if !Task.isCancelled { fail((error as? URLError)?.code == .timedOut ? "The channel took too long to start." : ServerError.unreachable.localizedDescription) }
            }
        }
    }

    private func start(_ asset: AVURLAsset) {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .moviePlayback)
        try? session.setActive(true)
        let item = AVPlayerItem(asset: asset)
        watch = [
            item.observe(\.status) { [weak self] i, _ in
                guard i.status == .failed else { return }
                let why = i.error?.localizedDescription ?? "The stream stopped."
                Task { @MainActor in if self?.player.currentItem === i { self?.fail(why) } }
            },
            player.observe(\.timeControlStatus) { [weak self] p, _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.paused = self.player.timeControlStatus == .paused
                    if self.player.timeControlStatus == .playing { self.state = .playing }
                }
            },
        ]
        player.replaceCurrentItem(with: item)
        player.play()
    }

    private func fail(_ why: String) {
        player.replaceCurrentItem(with: nil)
        state = .failed(why)
    }

    /// Live means live: coming back from a pause returns to the broadcast.
    func toggle() {
        if player.timeControlStatus != .paused { return player.pause() }
        if let end = player.currentItem?.seekableTimeRanges.last?.timeRangeValue.end, end.isNumeric {
            player.seek(to: CMTimeSubtract(end, CMTime(seconds: 8, preferredTimescale: 600)))
        }
        player.play()
    }

    func describe(_ airing: Airing?) {
        guard let channel else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: airing?.title ?? channel.name,
            MPMediaItemPropertyArtist: "\(channel.number) \(channel.name)",
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyPlaybackRate: 1.0,
        ]
    }

    func listen() {
        let c = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ act: @escaping @MainActor () -> Void) {
            commands.append((command, command.addTarget { _ in Task { @MainActor in act() }; return .success }))
        }
        on(c.playCommand) { [weak self] in if self?.player.timeControlStatus == .paused { self?.toggle() } }
        on(c.pauseCommand) { [weak self] in self?.player.pause() }
        on(c.togglePlayPauseCommand) { [weak self] in self?.toggle() }
        on(c.nextTrackCommand) { [weak self] in self?.flip(1) }
        on(c.previousTrackCommand) { [weak self] in self?.flip(-1) }
    }

    func stop() {
        tuning?.cancel()
        watch = []
        player.pause()
        player.replaceCurrentItem(with: nil)
        commands.forEach { $0.0.removeTarget($0.1) }
        commands = []
        flip = { _ in }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

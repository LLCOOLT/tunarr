import SwiftUI

/// The web app's colours (`web/src/themeTokens.ts`), light and dark.
extension Color {
    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { t in
            let v = t.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
        })
    }
    static let page = pair(0xfafaf9, 0x0e1013)
    static let surface = pair(0xffffff, 0x171a1f)
    static let raised = pair(0xf5f5f4, 0x1f232a)
    static let line = pair(0xe7e5e4, 0x2a2f37)
    static let ink = pair(0x1c1917, 0xeef1f4)
    static let muted = pair(0x57534e, 0x9aa3ae)
    static let accent = pair(0x0f766e, 0x2bc4cc)
    static let accentInk = pair(0xffffff, 0x04282a)
    static let accentSoft = pair(0xccfbf1, 0x16282a)
    static let live = pair(0xdc2626, 0xff6a4d)
    static let good = pair(0x15803d, 0x4ade80)
    static let warn = pair(0xb45309, 0xf5a524)
    static let bad = pair(0xb91c1c, 0xff9b8f)

    /// The four bars of the logo's test card.
    static let bars: [Color] = [0xe03c2d, 0x8ccc26, 0x69a9e8, 0xe98e1e].map { pair($0, $0) }
}

extension Date {
    var clock: String { formatted(date: .omitted, time: .shortened) }
}

/// The logo's test card, as a thin rule.
struct Bars: View {
    var body: some View {
        HStack(spacing: 0) { ForEach(Array(Color.bars.enumerated()), id: \.offset) { $1 } }.accessibilityHidden(true)
    }
}

struct Pill: View {
    let text: String
    var color = Color.accent
    var body: some View {
        Text(text).font(.caption2.weight(.bold)).foregroundStyle(color)
            .padding(.horizontal, 7).padding(.vertical, 3).background(color.opacity(0.15), in: Capsule())
    }
}

struct Meter: View {
    let value: Double
    var body: some View {
        GeometryReader { g in
            Capsule().fill(Color.muted.opacity(0.25))
            Capsule().fill(Color.live).frame(width: max(3, g.size.width * value))
        }
        .frame(height: 3).accessibilityHidden(true)
    }
}

struct MainButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).frame(maxWidth: .infinity).padding(.vertical, 14)
            .foregroundStyle(Color.accentInk)
            .background(Color.accent.opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.4), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// A screen with nothing to show, or a failure and the way out of it.
struct Notice: View {
    let icon, title, text: String
    var action: (String, () -> Void)?
    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: { Text(text) } actions: {
            if let action { Button(action.0, action: action.1).buttonStyle(.borderedProminent) }
        }
    }
}

/// Runs a server action: shows it working, and shows the server's reason if it fails.
@MainActor @Observable
final class Job {
    private(set) var running = false
    var problem: String?

    func run(_ work: @escaping () async throws -> Void) {
        guard !running else { return }
        running = true
        Task {
            do { try await work() } catch is CancellationError {} catch { problem = error.localizedDescription }
            running = false
        }
    }
}

extension View {
    func reports(_ job: Job) -> some View {
        @Bindable var job = job
        return alert("That didn't work", isPresented: Binding(get: { job.problem != nil }, set: { if !$0 { job.problem = nil } })) {
            Button("OK") {}
        } message: { Text(job.problem ?? "") }
    }
}

import SwiftUI

struct ConnectScreen: View {
    @Environment(Store.self) private var store
    @State private var address = ""
    @State private var user = ""
    @State private var password = ""
    @State private var secured = false
    @State private var found: [Finder.Found] = []
    @State private var looking = false
    @State private var round = 0
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                Image("Logo").resizable().scaledToFit().frame(height: 120).padding(.top, 36).accessibilityHidden(true)
                VStack(spacing: 6) {
                    Text("Tunarr").font(.largeTitle.bold())
                    Text("Your channels, on your phone.").foregroundStyle(Color.muted)
                }
                nearby
                VStack(spacing: 12) {
                    field("Server address, like 192.168.0.10:8000", $address).keyboardType(.URL).textContentType(.URL)
                    if secured {
                        field("User name", $user).textContentType(.username)
                        SecureField("Password", text: $password).textContentType(.password).submitLabel(.go).onSubmit { connect() }.padding(13).background(Color.surface, in: RoundedRectangle(cornerRadius: 12)).overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line))
                    } else {
                        Button("This server has a password") { withAnimation { secured = true } }.font(.footnote)
                    }
                }
                if let problem { Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Color.bad).frame(maxWidth: .infinity, alignment: .leading) }
                Button { connect() } label: { if working { ProgressView().tint(.accentInk) } else { Text("Connect") } }
                    .buttonStyle(MainButton()).disabled(working || address.isEmpty)
            }
            .padding(.horizontal, 24).padding(.bottom, 24).frame(maxWidth: 480).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.page)
        .task(id: round) {
            looking = true
            found = []
            for await f in Finder.search() where !found.contains(f) { withAnimation { found.append(f) } }
            looking = false
        }
    }

    @ViewBuilder private var nearby: some View {
        VStack(spacing: 10) {
            ForEach(found) { f in
                Button {
                    address = f.base.absoluteString
                    if f.version.isEmpty { withAnimation { secured = true } } else { connect() }
                } label: {
                    HStack {
                        Image(systemName: "server.rack").foregroundStyle(Color.accent)
                        VStack(alignment: .leading) {
                            Text(f.base.host() ?? "").font(.headline)
                            Text(f.version.isEmpty ? "Needs a password" : "Tunarr \(f.version)").font(.caption).foregroundStyle(Color.muted)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").foregroundStyle(Color.muted)
                    }
                    .padding(14).background(Color.surface, in: RoundedRectangle(cornerRadius: 12)).overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line))
                }
                .foregroundStyle(Color.ink).disabled(working)
            }
            if looking { HStack(spacing: 8) { ProgressView(); Text("Looking for Tunarr on this network") }.font(.footnote).foregroundStyle(Color.muted) }
            else if found.isEmpty {
                HStack { Text("No server found nearby."); Button("Look again") { round += 1 } }.font(.footnote).foregroundStyle(Color.muted)
            }
        }
    }

    private func field(_ hint: String, _ text: Binding<String>) -> some View {
        TextField(hint, text: text).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.go).onSubmit { connect() }
            .padding(13).background(Color.surface, in: RoundedRectangle(cornerRadius: 12)).overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line))
    }

    private func connect() {
        guard !working else { return }
        guard let base = Server.address(address) else { return problem = "That doesn't look like an address." }
        working = true
        problem = nil
        Task {
            do { try await store.connect(Server(base: base, user: secured ? user : "", password: secured ? password : "")) } catch {
                problem = error.localizedDescription
                if error as? ServerError == .signIn { withAnimation { secured = true } }
            }
            working = false
        }
    }
}

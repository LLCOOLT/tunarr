# Tunarr for iPhone

A native SwiftUI app for a Tunarr server. It talks to the server's existing API, so the server needs no changes or plugins.

- **On Now**: what every channel is playing, with favorites and group filters. Tap one to watch.
- **Player**: swipe up or down to change channel, jump back to the previous one, or pick from a list. It also has picture in picture, AirPlay and lock screen controls.
- **Guide**: a grid of what is on and what is next, with search. It reaches as far ahead as the server's guide does.
- **Channels**: rename, renumber, hide or delete a channel. Create one from a recipe, from a single show, or by copying a cable channel's schedule.
- **Server**: version and health checks, who is watching, library scans, and the M3U and XMLTV links.

## Build it

You need a Mac with Xcode 26 or later, and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`). The app needs iOS 18 or later.

```bash
cd ios
xcodegen
open Tunarr.xcodeproj
```

In Xcode, choose your team under **Signing & Capabilities**, change the bundle identifier to one of your own, pick your iPhone and press Run. `Tunarr.xcodeproj` and `Info.plist` are generated from `project.yml` and are not tracked, so make lasting changes there.

To run the unit tests:

```bash
xcodebuild -project Tunarr.xcodeproj -scheme Tunarr -destination 'platform=iOS Simulator,name=iPhone 17 Pro' test
```

## Connect

The app looks for a server on your Wi-Fi network at port 8000. If it does not find yours, type the address. Allow **Local Network** access when iOS asks, or the app cannot reach a server at home.

If your server sits behind a proxy that asks for a user name and password (HTTP basic authentication), the app asks for them and keeps the password in the iPhone's keychain. Tunarr itself has no sign-in, so do not expose it to the internet without one.

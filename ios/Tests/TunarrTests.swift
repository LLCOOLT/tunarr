import XCTest
@testable import Tunarr

final class TunarrTests: XCTestCase {
    func testAddressesPeopleType() {
        for (typed, wanted) in [
            ("192.168.0.10", "http://192.168.0.10:8000"), (" tunarr.local:9000/ ", "http://tunarr.local:9000"),
            ("http://nas:8000/web", "http://nas:8000"), ("https://tv.example.com", "https://tv.example.com"),
            ("https://example.com/tunarr/web/", "https://example.com/tunarr"), ("http://a:b@nas:8000", "http://nas:8000"),
        ] { XCTAssertEqual(Server.address(typed)?.absoluteString, wanted, typed) }
        for bad in ["", "  ", "two words", "ftp://nas"] { XCTAssertNil(Server.address(bad), bad) }
    }

    func testASavedEditKeepsWhatTheAppDoesNotShow() throws {
        let sent = #"{"id":"a","name":"Old","number":4,"groupTitle":"tv","icon":{"path":""},"streamMode":"hls","programCount":9,"startTime":5,"sessions":[],"stealth":false,"watermark":{"enabled":true,"opacity":50},"duration":2592480000,"streamSelectionProfileId":null}"#
        let c = try JSONDecoder().decode(Channel.self, from: Data(sent.utf8))
        let j = c.edited(name: "New", number: 7, group: "kids", hidden: true)
        XCTAssertEqual(j["name"], "New"); XCTAssertEqual(j["number"], 7); XCTAssertEqual(j["groupTitle"], "kids"); XCTAssertEqual(j["stealth"], true)
        XCTAssertEqual(j["watermark"], ["enabled": true, "opacity": 50]); XCTAssertEqual(j["duration"], 2_592_480_000)
        XCTAssertTrue(j.keys.contains("streamSelectionProfileId"))
        for gone in ["programCount", "sessions", "startTime"] { XCTAssertFalse(j.keys.contains(gone), gone) }
    }

    func testGuideReadsEveryKindOfAiring() throws {
        let sent = #"""
        {"id":"c","name":"C","number":1,"programs":[
         {"type":"content","id":"e","start":1000,"stop":2000,"isPremiere":true,"eventName":"Marathon","program":{"uuid":"e","type":"episode","title":"Pilot","episodeNumber":3,"summary":null,"rating":null,"year":1991,"season":{"uuid":"se","index":2},"show":{"uuid":"sh","title":"Second Street","rating":"PG","summary":"About a street."}}},
         {"type":"custom","id":"m","start":2000,"stop":3000,"customShowId":"x","index":0,"program":{"type":"content","id":"m","duration":1,"program":{"uuid":"m","type":"movie","title":"Blue Static","year":2001,"summary":"A film.","rating":"R"}}},
         {"type":"flex","duration":1,"title":"","start":3000,"stop":4000},
         {"type":"redirect","channel":"z","channelNumber":2,"channelName":"Two","duration":1,"start":4000,"stop":5000},
         {"type":"flex","duration":0,"title":"gap","start":5000,"stop":5000}]}
        """#
        let a = try JSONDecoder().decode(ChannelGuide.self, from: Data(sent.utf8)).programs
        XCTAssertEqual(a.map(\.title), ["Second Street", "Blue Static", "Off the air", "Showing Two"])
        XCTAssertEqual(a[0].detail, "S2 E3 · Pilot"); XCTAssertEqual(a[0].rating, "PG"); XCTAssertEqual(a[0].summary, "About a street.")
        XCTAssertTrue(a[0].isPremiere); XCTAssertEqual(a[0].event, "Marathon"); XCTAssertEqual(a[0].poster, "sh")
        XCTAssertEqual(a[1].detail, "Movie · 2001"); XCTAssertEqual(a.map(\.kind), [.program, .program, .offAir, .redirect])
        XCTAssertEqual(a[0].progress(at: Date(timeIntervalSince1970: 1.25)), 0.25, accuracy: 0.001)
    }

    func testChannelsAnIPhoneCannotPlayAreAskedForAsHLS() throws {
        let s = Server(base: URL(string: "http://nas:8000")!)
        func channel(_ mode: String) throws -> Channel { try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"x","number":1,"streamMode":"\#(mode)"}"#.utf8)) }
        XCTAssertEqual(try s.stream(channel("mpegts")).absoluteString, "http://nas:8000/stream/channels/x.m3u8?mode=hls")
        XCTAssertEqual(try s.stream(channel("hls_slower")).absoluteString, "http://nas:8000/stream/channels/x.m3u8")
    }

    func testMirrorCountsTitlesNotAirings() throws {
        let title = { (key: String, match: String) in #"{"key":"\#(key)","title":"\#(key)","isMovie":false,"airingCount":33,"categories":[],"autoMatch":\#(match),"resolved":{"target":{"type":"flex"},"label":"Flex","confidence":0},"candidates":[]}"# }
        let sent = #"{"titles":[\#(title("a", #"{"target":{"type":"show","showId":"x"},"label":"A","confidence":1}"#)),\#(title("b", "null"))],"unmatchedCount":33,"suggestedFallback":null}"#
        let p = try JSONDecoder().decode(MirrorPreview.self, from: Data(sent.utf8))
        XCTAssertEqual(p.owned, 1); XCTAssertTrue(p.titles[1].empty)
    }

    func testServerReasons() {
        XCTAssertEqual(Server.reason(Data(#"{"message":"No shows match."}"#.utf8)), "No shows match.")
        XCTAssertNil(Server.reason(Data(#"{"message":"Route GET:/api/blueprints not found","statusCode":404}"#.utf8)))
        XCTAssertNil(Server.reason(Data("<html>".utf8)))
    }

    func testPasswordAndNeighbours() {
        XCTAssertEqual(Server(base: URL(string: "http://nas")!, user: "me", password: "pä:ss").authorization["Authorization"], "Basic " + Data("me:pä:ss".utf8).base64EncodedString())
        XCTAssertEqual(Finder.neighbours(of: "10.1.2.3").count, 254); XCTAssertEqual(Finder.neighbours(of: "10.1.2.3").first, "10.1.2.1")
        XCTAssertTrue(Finder.neighbours(of: "").isEmpty)
    }

    func testGuideJumps() {
        var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "America/New_York")!
        let noon = c.date(from: DateComponents(year: 2026, month: 3, day: 2, hour: 12, minute: 40))!
        XCTAssertEqual(GuideScreen.jumps(from: noon, until: .distantFuture, calendar: c).prefix(3).map(\.name), ["Now", "Tonight", "Tomorrow"])
        let late = c.date(from: DateComponents(year: 2026, month: 3, day: 2, hour: 21))!
        XCTAssertEqual(GuideScreen.jumps(from: late, until: .distantFuture, calendar: c).prefix(2).map(\.name), ["Now", "Tomorrow"])
        XCTAssertEqual(GuideScreen.jumps(from: noon, until: noon.addingTimeInterval(12 * 3600), calendar: c).map(\.name), ["Now", "Tonight"])
        XCTAssertEqual(try JSONDecoder().decode(GuideStatus.self, from: Data(#"{"guideTimes":{"a":{"end":"2026-12-30T21:00:06-05:00"}}}"#.utf8)).end, Date(timeIntervalSince1970: 1_798_682_406))
        XCTAssertEqual(GuideScreen.halfHour(noon), c.date(from: DateComponents(year: 2026, month: 3, day: 2, hour: 12, minute: 30)))
    }
}

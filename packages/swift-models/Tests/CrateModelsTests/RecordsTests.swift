import Foundation
import SwiftAtproto
import XCTest
@testable import CrateModels

private struct Echo<Record: ATProtoRecord>: XRPCProcedure {
    typealias RequestBody = Record
    typealias ResponseBody = Record
    typealias Error = UnExpectedError
    static var id: String { "network.crate.testEcho" }
    static var contentType: String { "application/json" }
}

private struct WireCheck: _XRPCCallable {
    let expected: Data
    func getProxy(nsid: String) -> String? { nil }
    func response(_ request: XRPCRequestComponents) async throws -> Data {
        let body = try XCTUnwrap(request.body)
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? NSDictionary)
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: expected) as? NSDictionary)
        XCTAssertEqual(actual, original)
        return body
    }
}

final class RecordsTests: XCTestCase {
    func fixture(_ name: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
        return try Data(contentsOf: url)
    }

    func roundTrip<T: ATProtoRecord>(_ type: T.Type, fixture name: String) async throws {
        let original = try fixture(name)
        let record = try JSONDecoder().decode(type, from: original)
        // The library's XRPC encoder preserves $link; bare JSONEncoder encodes CID Data as Base64.
        let echoed = try await WireCheck(expected: original).call(Echo<T>.self, input: record)
        XCTAssertEqual(echoed, record)
    }

    func testDirectoryRoundTrip() async throws { try await roundTrip(Network.Crate.File.self, fixture: "directory") }
    func testBlobRoundTrip() async throws { try await roundTrip(Network.Crate.File.self, fixture: "file") }
    func testNestedVersionRoundTrip() async throws { try await roundTrip(Network.Crate.FileVersion.self, fixture: "version") }
    func testNameClaimRoundTrip() async throws { try await roundTrip(Network.Crate.FileName.self, fixture: "name") }

    func testRejectsInvalidRecordTypeAndName() throws {
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("file")) as? [String: Any])
        for (key, value) in ["$type": "wrong.type", "name": ""] {
            var invalid = original
            invalid[key] = value
            let input = try JSONSerialization.data(withJSONObject: invalid)
            XCTAssertThrowsError(try JSONDecoder().decode(Network.Crate.File.self, from: input), key)
        }
    }

    func testStringFormatsHaveParsedValues() throws {
        let record = try JSONDecoder().decode(Network.Crate.File.self, from: fixture("file"))
        XCTAssertNotNil(record.parentId?.typed)
        XCTAssertNotNil(record.createdAt.typed)
        let version = try JSONDecoder().decode(Network.Crate.FileVersion.self, from: fixture("version"))
        XCTAssertNotNil(version.revision.typed)
        XCTAssertNotNil(version.fileId.typed)
    }
}

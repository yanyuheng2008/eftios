import XCTest
import Foundation
import GameCore

private actor GateMockTransport: AuthTransport {
    private(set) var requests: [APIRequest] = []
    private let handler: @Sendable (APIRequest) throws -> HTTPResponse

    init(handler: @escaping @Sendable (APIRequest) throws -> HTTPResponse) {
        self.handler = handler
    }

    func send(_ request: APIRequest, baseURL: URL) async throws -> HTTPResponse {
        requests.append(request)
        return try handler(request)
    }

    func recordedRequests() -> [APIRequest] {
        requests
    }
}

final class GateClientTests: XCTestCase {
    private let baseURL = URL(string: "https://game.example/__api/")!

    func testGateRequestIsFormEncodedAndDoesNotFollowRedirect() throws {
        let request = try GateRequestBuilder.submit(code: "  TEST-CODE-123  ")

        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "gate")
        XCTAssertEqual(request.headers["Content-Type"], "application/x-www-form-urlencoded")
        let body = try XCTUnwrap(request.body)
        XCTAssertEqual(String(decoding: body, as: UTF8.self), "code=TEST-CODE-123")
    }

    func testEmptyCodeRejectedBeforeNetwork() async {
        let transport = GateMockTransport { _ in
            HTTPResponse(statusCode: 303, body: Data(), headers: ["Location": "/"])
        }
        let client = GateClient(baseURL: baseURL, transport: transport)
        do {
            try await client.submit(code: "   ")
            XCTFail("Expected invalid input")
        } catch let error as GateError {
            XCTAssertEqual(error, .invalidInput("请输入访问码。"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let count = await transport.recordedRequests().count
        XCTAssertEqual(count, 0)
    }

    func testGateResponseEvaluation() {
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 303, headers: ["location": "/"]),
            .passed
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 303, headers: ["Location": "/?gate=wrong"]),
            .wrongCode
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 303, headers: ["Location": "/?gate=slow"]),
            .rateLimited
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 200, headers: [:]),
            .passed
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 429, headers: [:]),
            .rateLimited
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(statusCode: 400, headers: [:]),
            .invalid
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(
                statusCode: 401,
                headers: [:],
                finalURL: URL(string: "https://game.example/?gate=wrong")
            ),
            .wrongCode
        )
        XCTAssertEqual(
            GateResponseParser.evaluate(
                statusCode: 200,
                headers: [:],
                finalURL: URL(string: "https://game.example/")
            ),
            .passed
        )
    }

    func testGateClientWrongCode() async {
        let transport = GateMockTransport { _ in
            HTTPResponse(statusCode: 303, body: Data(), headers: ["Location": "/?gate=wrong"])
        }
        let client = GateClient(baseURL: baseURL, transport: transport)
        do {
            try await client.submit(code: "TEST-CODE-123")
            XCTFail("Expected wrong code")
        } catch let error as GateError {
            XCTAssertEqual(error, .wrongCode)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.count, 1)
        let body = requests[0].body.flatMap { String(data: $0, encoding: .utf8) }
        XCTAssertEqual(body, "code=TEST-CODE-123")
    }

    func testGateClientRateLimited() async {
        let transport = GateMockTransport { _ in
            HTTPResponse(statusCode: 303, body: Data(), headers: ["Location": "/?gate=slow"])
        }
        let client = GateClient(baseURL: baseURL, transport: transport)
        do {
            try await client.submit(code: "TEST-CODE-123")
            XCTFail("Expected rate limited")
        } catch let error as GateError {
            XCTAssertEqual(error, .rateLimited)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testGateTransportFailureMapsToOffline() async {
        let transport = GateMockTransport { _ in
            throw URLError(.notConnectedToInternet)
        }
        let client = GateClient(baseURL: baseURL, transport: transport)
        do {
            try await client.submit(code: "TEST-CODE-123")
            XCTFail("Expected offline error")
        } catch let error as GateError {
            XCTAssertEqual(error, .offline)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testGateCookiePolicy() throws {
        let url = try XCTUnwrap(URL(string: "https://tkf.windyc.cymru/__api/"))
        let now = Date()
        let cookie = try XCTUnwrap(HTTPCookie(properties: [
            .name: "sdc_gate",
            .value: "value",
            .domain: "tkf.windyc.cymru",
            .path: "/",
            .secure: "TRUE",
            .expires: now.addingTimeInterval(3600)
        ]))
        XCTAssertTrue(GateCookiePolicy.hasValidGateCookie(in: [cookie], for: url, now: now))

        let expired = try XCTUnwrap(HTTPCookie(properties: [
            .name: "sdc_gate",
            .value: "value",
            .domain: "tkf.windyc.cymru",
            .path: "/",
            .secure: "TRUE",
            .expires: now.addingTimeInterval(-60)
        ]))
        XCTAssertFalse(GateCookiePolicy.hasValidGateCookie(in: [expired], for: url, now: now))

        let other = try XCTUnwrap(HTTPCookie(properties: [
            .name: "sdc_gate",
            .value: "value",
            .domain: "other.example",
            .path: "/",
            .secure: "TRUE",
            .expires: now.addingTimeInterval(3600)
        ]))
        XCTAssertFalse(GateCookiePolicy.hasValidGateCookie(in: [other], for: url, now: now))
    }
}

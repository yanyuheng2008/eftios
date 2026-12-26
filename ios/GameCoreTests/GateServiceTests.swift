import XCTest
@testable import GameCore

final class GateServiceTests: XCTestCase {
    private let baseURL = URL(string: "https://example.test")!

    func testUnlockPostsFormAndParsesGateCookie() async throws {
        let http = MockHTTPClient { _ in
            HTTPResponse(
                statusCode: 303,
                headers: [
                    "Location": "/",
                    "Set-Cookie": "sdc_gate=abc123def456; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax"
                ]
            )
        }
        let service = GateService(baseURL: baseURL, http: http)
        let credential = try await service.unlock(accessCode: "  TQHGC-UCZ2T  ")

        XCTAssertEqual(credential.value, "abc123def456")
        XCTAssertEqual(http.requests.count, 1)
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.url.absoluteString, "https://example.test/__api/gate")
        XCTAssertFalse(request.followRedirects)
        XCTAssertEqual(request.headers["Content-Type"], "application/x-www-form-urlencoded; charset=utf-8")
        XCTAssertEqual(String(data: request.body ?? Data(), encoding: .utf8), "code=TQHGC-UCZ2T")
    }

    func testUnlockEncodesReservedCharactersInFormBody() async throws {
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 303, headers: ["Set-Cookie": "sdc_gate=ok; Path=/"])
        }
        let service = GateService(baseURL: baseURL, http: http)
        _ = try await service.unlock(accessCode: "A+B&C D")

        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(String(data: request.body ?? Data(), encoding: .utf8), "code=A%2BB%26C%20D")
    }

    func testWrongAccessCodeIsRejected() async {
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 303, headers: ["Location": "/?gate=wrong"])
        }
        let service = GateService(baseURL: baseURL, http: http)
        do {
            _ = try await service.unlock(accessCode: "WRONG")
            XCTFail("Expected invalidAccessCode")
        } catch let error as AuthError {
            XCTAssertEqual(error, .invalidAccessCode)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }


    func testRateLimitedGateIsReported() async {
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 303, headers: ["Location": "/?gate=slow"])
        }
        let service = GateService(baseURL: baseURL, http: http)
        do {
            _ = try await service.unlock(accessCode: "ANY")
            XCTFail("Expected rateLimited")
        } catch let error as AuthError {
            XCTAssertEqual(error, .rateLimited)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testEmptyAccessCodeIsRejectedWithoutNetworkCall() async {
        let http = MockHTTPClient { _ in
            XCTFail("Network should not be called")
            return HTTPResponse(statusCode: 500)
        }
        let service = GateService(baseURL: baseURL, http: http)
        do {
            _ = try await service.unlock(accessCode: "   \n")
            XCTFail("Expected emptyAccessCode")
        } catch let error as AuthError {
            XCTAssertEqual(error, .emptyAccessCode)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertTrue(http.requests.isEmpty)
    }

    func testGateCookieParserRejectsEmptyCookieValue() {
        let response = HTTPResponse(statusCode: 303, headers: ["Set-Cookie": "sdc_gate=; Path=/"])
        XCTAssertNil(GateService.gateCookie(from: response, url: baseURL))
    }
}

import XCTest
@testable import GameCore

final class AuthAPIClientTests: XCTestCase {
    private let baseURL = URL(string: "https://example.test")!
    private let device = makeTestDevice()

    func testLoginSendsProtocolV2PayloadAndDecodesSession() async throws {
        let subject = MockAuthAPI.validSubject
        let json = """
        {"subject":"\(subject)","token":"tok-1","name":"alice","nickname":"Alice","id":"id-1","epoch":3,"save":{"rev":1}}
        """
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let session = try await api.login(username: "alice", password: "secret1",
                                          device: device, gateCookie: "gate-cookie")

        XCTAssertEqual(session.subject, subject)
        XCTAssertEqual(session.token, "tok-1")
        XCTAssertEqual(session.username, "alice")
        XCTAssertEqual(session.nickname, "Alice")
        XCTAssertEqual(session.epoch, 3)

        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.url.path, "/__api/login")
        XCTAssertEqual(request.headers["Cookie"], "sdc_gate=gate-cookie")
        XCTAssertNil(request.headers["Authorization"])
        XCTAssertEqual(request.headers["Content-Type"], "application/json")

        let body = try XCTUnwrap(request.body)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(payload["name"] as? String, "alice")
        XCTAssertEqual(payload["password"] as? String, "secret1")
        XCTAssertEqual(payload["protocol"] as? Int, 2)
        let sentDevice = try XCTUnwrap(payload["device"] as? [String: Any])
        XCTAssertEqual(sentDevice["id"] as? String, "device-id")
        XCTAssertEqual(sentDevice["name"] as? String, "iPhone")
    }

    func testRegisterUsesRegisterEndpoint() async throws {
        let subject = MockAuthAPI.validSubject
        let json = """
        {"subject":"\(subject)","token":"tok-2","name":"newuser","nickname":"NewUser","epoch":0}
        """
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let session = try await api.register(username: "newuser", password: "secret1",
                                             device: device, gateCookie: "gate-cookie")

        XCTAssertEqual(session.nickname, "NewUser")
        XCTAssertEqual(http.requests.first?.url.path, "/__api/register")
    }

    func testLoginErrorMapsServerCodeAndMessage() async {
        let json = #"{"error":"wrong","message":"账号或密码不对。"}"#
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 401, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        do {
            _ = try await api.login(username: "alice", password: "badpass",
                                    device: device, gateCookie: "gate-cookie")
            XCTFail("Expected server error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .server(code: "wrong", message: "账号或密码不对。", status: 401))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testMeMapsExpiredToSessionExpired() async {
        let json = #"{"error":"expired","message":"登录已经失效，请重新登录。","epoch":0}"#
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 401, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        do {
            _ = try await api.me(token: "tok", gateCookie: "gate-cookie")
            XCTFail("Expected sessionExpired")
        } catch let error as AuthError {
            XCTAssertEqual(error, .sessionExpired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testMeReadsNicknameEpochAndCloudSave() async throws {
        let subject = MockAuthAPI.validSubject
        let json = """
        {"subject":"\(subject)","nickname":"Renamed","epoch":4,"marketPending":false,"save":{"rev":9,"data":{}}}
        """
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let profile = try await api.me(token: "tok", gateCookie: "gate-cookie")

        XCTAssertEqual(profile.subject, subject)
        XCTAssertEqual(profile.nickname, "Renamed")
        XCTAssertEqual(profile.epoch, 4)
        XCTAssertTrue(profile.hasCloudSave)
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.method, "GET")
        XCTAssertEqual(request.url.path, "/__api/me")
        XCTAssertEqual(request.headers["Authorization"], "Bearer tok")
        XCTAssertEqual(request.headers["Cookie"], "sdc_gate=gate-cookie")
    }

    func testMeWithoutSaveReportsNoCloudSave() async throws {
        let subject = MockAuthAPI.validSubject
        let json = #"{"subject":"\#(subject)","epoch":0}"#
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: Data(json.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let profile = try await api.me(token: "tok", gateCookie: "gate-cookie")
        XCTAssertFalse(profile.hasCloudSave)
    }

    func testLogoutSendsBearerTokenAndDevice() async throws {
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: Data("{}".utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        try await api.logout(token: "tok", device: device, gateCookie: "gate-cookie")

        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.url.path, "/__api/logout")
        XCTAssertEqual(request.headers["Authorization"], "Bearer tok")
        XCTAssertEqual(request.headers["Cookie"], "sdc_gate=gate-cookie")
        let body = try XCTUnwrap(request.body)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertNotNil(payload["device"] as? [String: Any])
    }

    func testHTML401MapsToGateRequired() async {
        let html = "<!DOCTYPE html><html><body>请输入访问码</body></html>"
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 401, headers: ["Content-Type": "text/html; charset=utf-8"], body: Data(html.utf8))
        }
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        do {
            _ = try await api.me(token: "tok", gateCookie: "gate-cookie")
            XCTFail("Expected gateRequired")
        } catch let error as AuthError {
            XCTAssertEqual(error, .gateRequired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }
}

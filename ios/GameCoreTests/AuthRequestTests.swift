import XCTest
import Foundation
import GameCore

final class AuthRequestTests: XCTestCase {
    private let device = DeviceIdentity(id: "device-1", name: "iPhone")

    func testLoginPayloadMatchesProtocol() throws {
        let request = try AuthRequestBuilder.authenticate(
            kind: .login,
            name: "  survivor  ",
            password: "secret",
            device: device
        )

        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "login")
        XCTAssertEqual(request.headers["Content-Type"], "application/json")
        XCTAssertEqual(request.headers["Accept"], "application/json")
        XCTAssertNil(request.headers["Authorization"])

        let body = try XCTUnwrap(request.body)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json["name"] as? String, "survivor")
        XCTAssertEqual(json["password"] as? String, "secret")
        XCTAssertEqual(json["protocol"] as? Int, 2)
        let deviceJSON = try XCTUnwrap(json["device"] as? [String: Any])
        XCTAssertEqual(deviceJSON["id"] as? String, "device-1")
        XCTAssertEqual(deviceJSON["name"] as? String, "iPhone")
    }

    func testRegisterUsesRegisterPath() throws {
        let request = try AuthRequestBuilder.authenticate(
            kind: .register,
            name: "new-user",
            password: "secret",
            device: device
        )
        XCTAssertEqual(request.path, "register")
    }

    func testLogoutIncludesBearerTokenAndDevice() throws {
        let request = try AuthRequestBuilder.logout(device: device, token: "token-123")

        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "logout")
        XCTAssertEqual(request.headers["Authorization"], "Bearer token-123")
        let body = try XCTUnwrap(request.body)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let deviceJSON = try XCTUnwrap(json["device"] as? [String: Any])
        XCTAssertEqual(deviceJSON["id"] as? String, "device-1")
    }

    func testRejectsEmptyNameAndPassword() {
        XCTAssertThrowsError(
            try AuthRequestBuilder.authenticate(kind: .login, name: "   ", password: "secret", device: device)
        ) { error in
            XCTAssertEqual(error as? AuthError, .invalidInput("请输入账号。"))
        }
        XCTAssertThrowsError(
            try AuthRequestBuilder.authenticate(kind: .login, name: "user", password: "", device: device)
        ) { error in
            XCTAssertEqual(error as? AuthError, .invalidInput("请输入密码。"))
        }
    }

    func testRejectsMismatchedRegistrationConfirmation() {
        XCTAssertThrowsError(
            try AuthPolicy.validateInput(
                kind: .register,
                name: "user",
                password: "secret1",
                confirmation: "secret2"
            )
        ) { error in
            XCTAssertEqual(error as? AuthError, .invalidInput("两次输入的密码不一样。"))
        }
    }

    func testSubjectValidation() {
        XCTAssertTrue(AuthPolicy.isValidSubject(String(repeating: "a", count: 32)))
        XCTAssertTrue(AuthPolicy.isValidSubject("0123456789abcdef0123456789abcdef"))
        XCTAssertFalse(AuthPolicy.isValidSubject(String(repeating: "A", count: 32)))
        XCTAssertFalse(AuthPolicy.isValidSubject(String(repeating: "a", count: 31)))
        XCTAssertFalse(AuthPolicy.isValidSubject(String(repeating: "g", count: 32)))
    }

    func testSessionInvalidationOnlyForExplicitExpired() {
        XCTAssertTrue(AuthPolicy.shouldInvalidateSession(status: 401, errorCode: "expired"))
        XCTAssertFalse(AuthPolicy.shouldInvalidateSession(status: 403, errorCode: "expired"))
        XCTAssertFalse(AuthPolicy.shouldInvalidateSession(status: 401, errorCode: "bad_credentials"))
        XCTAssertFalse(AuthPolicy.shouldInvalidateSession(status: 500, errorCode: "expired"))
    }
}

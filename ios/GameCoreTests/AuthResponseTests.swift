import XCTest
import Foundation
import GameCore

final class AuthResponseTests: XCTestCase {
    private let subject = "0123456789abcdef0123456789abcdef"

    func testParsesValidSession() throws {
        let data = Data("""
        {"subject":"\(subject)","token":"token-1","name":"survivor","nickname":"独行者","id":42,"epoch":7}
        """.utf8)
        let session = try AuthResponseParser.parseSession(from: data)
        XCTAssertEqual(
            session,
            AuthSession(subject: subject, token: "token-1", name: "survivor", nickname: "独行者")
        )
    }

    func testRejectsInvalidSubjectOrMissingToken() {
        let badSubject = Data("""
        {"subject":"not-a-subject","token":"token-1","name":"survivor","nickname":"n"}
        """.utf8)
        XCTAssertThrowsError(try AuthResponseParser.parseSession(from: badSubject)) { error in
            XCTAssertEqual(error as? AuthError, .invalidResponse)
        }

        let missingToken = Data("""
        {"subject":"\(subject)","token":"","name":"survivor","nickname":"n"}
        """.utf8)
        XCTAssertThrowsError(try AuthResponseParser.parseSession(from: missingToken)) { error in
            XCTAssertEqual(error as? AuthError, .invalidResponse)
        }
    }

    func testParsesServerError() {
        let info = AuthResponseParser.parseError(from: Data("""
        {"error":"expired","message":"请重新登录"}
        """.utf8))
        XCTAssertEqual(info, ServerErrorInfo(code: "expired", message: "请重新登录"))

        let nonJSON = AuthResponseParser.parseError(from: Data("<html>oops</html>".utf8))
        XCTAssertEqual(nonJSON, ServerErrorInfo(code: nil, message: nil))
    }
}

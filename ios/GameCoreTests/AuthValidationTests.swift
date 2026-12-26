import XCTest
@testable import GameCore

final class AuthValidationTests: XCTestCase {
    func testUsernameTrimsAndAcceptsTwoToSixteenCharacters() throws {
        XCTAssertEqual(try AuthValidation.validateUsername("  alice  "), "alice")
        XCTAssertEqual(try AuthValidation.validateUsername("ab"), "ab")
        XCTAssertEqual(try AuthValidation.validateUsername(String(repeating: "字", count: 16)),
                       String(repeating: "字", count: 16))
    }

    func testUsernameRejectsOutOfRange() {
        XCTAssertThrowsError(try AuthValidation.validateUsername("a"))
        XCTAssertThrowsError(try AuthValidation.validateUsername(String(repeating: "a", count: 17)))
        XCTAssertThrowsError(try AuthValidation.validateUsername("   "))
    }

    func testPasswordRequiresSixToSixtyFourCharacters() throws {
        XCTAssertEqual(try AuthValidation.validatePassword("123456"), "123456")
        XCTAssertEqual(try AuthValidation.validatePassword(String(repeating: "x", count: 64)),
                       String(repeating: "x", count: 64))
        XCTAssertThrowsError(try AuthValidation.validatePassword("12345"))
        XCTAssertThrowsError(try AuthValidation.validatePassword(String(repeating: "x", count: 65)))
    }

    func testRegistrationRequiresMatchingConfirmation() throws {
        let valid = try AuthValidation.validateRegistration(username: "alice", password: "secret1",
                                                            confirmation: "secret1")
        XCTAssertEqual(valid.0, "alice")
        XCTAssertEqual(valid.1, "secret1")
        do {
            _ = try AuthValidation.validateRegistration(username: "alice", password: "secret1",
                                                        confirmation: "secret2")
            XCTFail("Expected mismatch error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .validation("两次输入的密码不一样。"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testAuthSessionSubjectValidation() {
        XCTAssertTrue(AuthSession.isValidSubject("0123456789abcdef0123456789abcdef"))
        XCTAssertFalse(AuthSession.isValidSubject("0123456789ABCDEF0123456789ABCDEF"))
        XCTAssertFalse(AuthSession.isValidSubject("0123456789abcdef0123456789abcde"))
        XCTAssertFalse(AuthSession.isValidSubject("0123456789abcdef0123456789abcdeg"))
    }
}

import XCTest
import Foundation
import GameCore

final class CookieConfigurationTests: XCTestCase {
    func testAuthSessionKeepsCookiesAndDisablesCache() {
        let configuration = AuthURLSessionFactory.makeConfiguration()

        XCTAssertTrue(configuration.httpShouldSetCookies)
        XCTAssertEqual(configuration.httpCookieAcceptPolicy, .always)
        XCTAssertNotNil(configuration.httpCookieStorage)
        XCTAssertEqual(configuration.requestCachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertNil(configuration.urlCache)
        XCTAssertEqual(configuration.timeoutIntervalForRequest, AuthURLSessionFactory.requestTimeout)
    }
}

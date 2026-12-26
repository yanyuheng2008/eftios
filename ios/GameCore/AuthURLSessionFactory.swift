import Foundation

public enum AuthURLSessionFactory {
    public static let requestTimeout: TimeInterval = 15

    public static func makeConfiguration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = HTTPCookieStorage.shared
        configuration.httpShouldSetCookies = true
        configuration.httpCookieAcceptPolicy = .always
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = requestTimeout
        configuration.timeoutIntervalForResource = 60
        return configuration
    }

    public static func makeSession() -> URLSession {
        URLSession(configuration: makeConfiguration())
    }
}

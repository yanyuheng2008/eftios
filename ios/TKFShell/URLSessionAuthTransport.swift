import Foundation
import GameCore

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

final class URLSessionAuthTransport: AuthTransport, @unchecked Sendable {
    private let session: URLSession

    init(session: URLSession = AuthURLSessionFactory.makeSession()) {
        self.session = session
    }

    func send(_ request: APIRequest, baseURL: URL) async throws -> HTTPResponse {
        guard let url = URL(string: request.path, relativeTo: baseURL)?.absoluteURL else {
            throw AuthError.invalidConfiguration("服务器地址无效。")
        }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = request.method
        urlRequest.httpBody = request.body
        urlRequest.cachePolicy = .reloadIgnoringLocalCacheData
        urlRequest.timeoutInterval = AuthURLSessionFactory.requestTimeout
        for (name, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: name)
        }
        let data: Data
        let response: URLResponse
        if request.followRedirects {
            (data, response) = try await session.data(for: urlRequest)
        } else {
            (data, response) = try await session.data(for: urlRequest, delegate: NoRedirectDelegate())
        }
        guard let http = response as? HTTPURLResponse else {
            throw AuthError.invalidResponse
        }
        var headers: [String: String] = [:]
        for (key, value) in http.allHeaderFields {
            if let key = key as? String, let value = value as? String {
                headers[key] = value
            }
        }
        return HTTPResponse(statusCode: http.statusCode, body: data, headers: headers)
    }
}

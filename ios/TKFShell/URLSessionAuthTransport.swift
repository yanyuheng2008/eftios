import Foundation
import GameCore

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
        let (data, response) = try await session.data(for: urlRequest)
        guard let http = response as? HTTPURLResponse else {
            throw AuthError.invalidResponse
        }
        var headers: [String: String] = [:]
        for (key, value) in http.allHeaderFields {
            if let key = key as? String, let value = value as? String {
                headers[key] = value
            }
        }
        return HTTPResponse(
            statusCode: http.statusCode,
            body: data,
            headers: headers,
            finalURL: http.url
        )
    }
}

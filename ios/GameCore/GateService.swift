import Foundation

public protocol GateUnlocking {
    func unlock(accessCode: String) async throws -> GateCredential
}

public final class GateService: GateUnlocking {
    public static let cookieName = "sdc_gate"

    private let baseURL: URL
    private let http: HTTPClient

    public init(baseURL: URL, http: HTTPClient) {
        self.baseURL = baseURL
        self.http = http
    }

    public func unlock(accessCode: String) async throws -> GateCredential {
        let code = accessCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !code.isEmpty else { throw AuthError.emptyAccessCode }

        let url = Self.endpoint(baseURL, path: "__api/gate")
        let body = "code=" + Self.formEncode(code)
        let request = HTTPRequest(
            method: "POST",
            url: url,
            headers: [
                "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
                "Accept": "*/*"
            ],
            body: Data(body.utf8),
            followRedirects: false
        )
        let response = try await http.send(request)

        if let cookie = Self.gateCookie(from: response, url: url) {
            return GateCredential(value: cookie)
        }
        if let location = response.header(named: "Location") {
            if location.contains("gate=slow") {
                throw AuthError.rateLimited
            }
            if location.contains("gate=wrong") {
                throw AuthError.invalidAccessCode
            }
        }
        if response.statusCode == 429 {
            throw AuthError.rateLimited
        }
        if response.statusCode == 401 || response.statusCode == 403 {
            throw AuthError.invalidAccessCode
        }
        throw AuthError.server(code: nil,
                               message: "访问码校验失败（HTTP \(response.statusCode)）。",
                               status: response.statusCode)
    }

    public static func gateCookie(from response: HTTPResponse, url: URL) -> String? {
        guard let setCookie = response.header(named: "Set-Cookie"), !setCookie.isEmpty else {
            return nil
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": setCookie], for: url)
        if let cookie = cookies.first(where: { $0.name == cookieName }),
           isValidCookieValue(cookie.value) {
            return cookie.value
        }

        // Fallback for responses where URLSession combined multiple Set-Cookie lines.
        let pattern = "(?:^|[;, ])" + cookieName + "=([^;,\\s]+)"
        if let regex = try? NSRegularExpression(pattern: pattern),
           let match = regex.firstMatch(in: setCookie, range: NSRange(setCookie.startIndex..., in: setCookie)),
           let range = Range(match.range(at: 1), in: setCookie) {
            let value = String(setCookie[range])
            if isValidCookieValue(value) { return value }
        }
        return nil
    }

    static func isValidCookieValue(_ value: String) -> Bool {
        guard !value.isEmpty else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            scalar.value >= 33 && scalar.value <= 126 && scalar != ";" && scalar != ","
        }
    }

    static func formEncode(_ value: String) -> String {
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~".utf8)
        var out = ""
        for byte in value.utf8 {
            if allowed.contains(byte) {
                out.append(Character(UnicodeScalar(byte)))
            } else {
                out += String(format: "%%%02X", byte)
            }
        }
        return out
    }

    private static func endpoint(_ baseURL: URL, path: String) -> URL {
        var url = baseURL
        for part in path.split(separator: "/") {
            url.appendPathComponent(String(part))
        }
        return url
    }
}

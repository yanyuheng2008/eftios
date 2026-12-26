import Foundation

public enum GateError: Error, Equatable, Sendable {
    case invalidInput(String)
    case wrongCode
    case rateLimited
    case offline
    case invalidResponse
    case server(String)
}

extension GateError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .invalidInput(let message):
            return message
        case .wrongCode:
            return "访问码不对。"
        case .rateLimited:
            return "试的次数太多了，过几分钟再来。"
        case .offline:
            return "网络连接失败，请检查网络后重试。"
        case .invalidResponse:
            return "服务器返回了无法识别的访问码结果，请稍后重试。"
        case .server(let message):
            return message
        }
    }
}

public enum GateRequestBuilder {
    public static func submit(code: String) throws -> APIRequest {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw GateError.invalidInput("请输入访问码。")
        }
        var components = URLComponents()
        components.queryItems = [URLQueryItem(name: "code", value: trimmed)]
        let bodyText = components.percentEncodedQuery ?? ""
        return APIRequest(
            method: "POST",
            path: "gate",
            headers: [
                "Accept": "text/html,application/json",
                "Content-Type": "application/x-www-form-urlencoded"
            ],
            body: Data(bodyText.utf8)
        )
    }
}

public enum GateResult: Equatable, Sendable {
    case passed
    case wrongCode
    case rateLimited
    case invalid
}

public enum GateResponseParser {
    public static func evaluate(
        statusCode: Int,
        headers: [String: String],
        finalURL: URL? = nil
    ) -> GateResult {
        if let finalURL,
           let components = URLComponents(url: finalURL, resolvingAgainstBaseURL: false),
           let gate = components.queryItems?.first(where: { $0.name == "gate" })?.value {
            switch gate {
            case "wrong":
                return .wrongCode
            case "slow":
                return .rateLimited
            default:
                return .invalid
            }
        }
        if (200..<300).contains(statusCode) {
            return .passed
        }
        if statusCode == 429 {
            return .rateLimited
        }
        guard (300..<400).contains(statusCode) else {
            return .invalid
        }
        guard let location = headers.first(where: { $0.key.caseInsensitiveCompare("Location") == .orderedSame })?.value,
              let components = URLComponents(string: location) else {
            return .invalid
        }
        let gate = components.queryItems?.first(where: { $0.name == "gate" })?.value
        switch gate {
        case "wrong":
            return .wrongCode
        case "slow":
            return .rateLimited
        case nil:
            return components.path.isEmpty || components.path == "/" ? .passed : .invalid
        default:
            return .invalid
        }
    }
}

public enum GateCookiePolicy {
    public static let cookieName = "sdc_gate"

    public static func hasValidGateCookie(
        in cookies: [HTTPCookie],
        for url: URL,
        now: Date = Date()
    ) -> Bool {
        guard let host = url.host?.lowercased() else {
            return false
        }
        let path = url.path.isEmpty ? "/" : url.path
        return cookies.contains { cookie in
            guard cookie.name == cookieName else {
                return false
            }
            let cookieDomain = cookie.domain.lowercased()
            let bareDomain = cookieDomain.hasPrefix(".") ? String(cookieDomain.dropFirst()) : cookieDomain
            let domainMatches = host == bareDomain || host.hasSuffix("." + bareDomain)
            guard domainMatches else {
                return false
            }
            let cookiePath = cookie.path.isEmpty ? "/" : cookie.path
            guard path.hasPrefix(cookiePath) else {
                return false
            }
            if let expires = cookie.expiresDate, expires <= now {
                return false
            }
            return true
        }
    }
}

public actor GateClient {
    private let baseURL: URL
    private let transport: any AuthTransport

    public init(baseURL: URL, transport: any AuthTransport) {
        let baseString = baseURL.absoluteString
        self.baseURL = baseString.hasSuffix("/")
            ? baseURL
            : (URL(string: baseString + "/") ?? baseURL)
        self.transport = transport
    }

    public func submit(code: String) async throws {
        let request = try GateRequestBuilder.submit(code: code)
        let response: HTTPResponse
        do {
            response = try await transport.send(request, baseURL: baseURL)
        } catch {
            throw GateError.offline
        }
        switch GateResponseParser.evaluate(
            statusCode: response.statusCode,
            headers: response.headers,
            finalURL: response.finalURL
        ) {
        case .passed:
            return
        case .wrongCode:
            throw GateError.wrongCode
        case .rateLimited:
            throw GateError.rateLimited
        case .invalid:
            throw GateError.invalidResponse
        }
    }
}

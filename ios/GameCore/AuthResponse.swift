import Foundation

public struct ServerErrorInfo: Sendable, Equatable {
    public let code: String?
    public let message: String?

    public init(code: String?, message: String?) {
        self.code = code
        self.message = message
    }
}

private struct AuthEnvelope: Decodable {
    let subject: String?
    let token: String?
    let name: String?
    let nickname: String?
    let error: String?
    let message: String?
}

public enum AuthResponseParser {
    public static func parseSession(from data: Data) throws -> AuthSession {
        guard let envelope = try? JSONDecoder().decode(AuthEnvelope.self, from: data),
              let subject = envelope.subject,
              AuthPolicy.isValidSubject(subject),
              let token = envelope.token,
              !token.isEmpty else {
            throw AuthError.invalidResponse
        }
        return AuthSession(
            subject: subject,
            token: token,
            name: envelope.name ?? "",
            nickname: envelope.nickname ?? ""
        )
    }

    public static func parseError(from data: Data) -> ServerErrorInfo {
        guard let envelope = try? JSONDecoder().decode(AuthEnvelope.self, from: data) else {
            return ServerErrorInfo(code: nil, message: nil)
        }
        return ServerErrorInfo(code: envelope.error, message: envelope.message)
    }
}

import Foundation

public protocol CloudSaveAPI {
    func me(token: String, gateCookie: String) async throws -> CloudMe
    func getSave(token: String, gateCookie: String) async throws -> CloudSaveDocument
    func pushSave(token: String, device: DeviceIdentity, gateCookie: String,
                  base: Int, epoch: Int, data: [String: String],
                  mark: String, keep: Bool) async throws -> Int
    func history(token: String, gateCookie: String) async throws -> [CloudSaveHistoryItem]
}

public final class CloudSaveAPIClient: CloudSaveAPI {
    private let baseURL: URL
    private let http: HTTPClient
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    public init(baseURL: URL, http: HTTPClient) {
        self.baseURL = baseURL
        self.http = http
    }

    public func me(token: String, gateCookie: String) async throws -> CloudMe {
        let response = try await send(path: "me", method: "GET", token: token,
                                      gateCookie: gateCookie, body: nil)
        try validate(response, treatExpiredAsSession: true)
        let dto: MeDTO = try decode(response.body)
        guard AuthSession.isValidSubject(dto.subject) else {
            throw CloudSaveError.invalidResponse
        }
        let save = dto.save.map {
            CloudSaveMeta(rev: $0.rev, mark: $0.mark, device: $0.device, at: $0.at)
        }
        return CloudMe(subject: dto.subject, nickname: dto.nickname,
                       epoch: dto.epoch ?? 0, save: save)
    }

    public func getSave(token: String, gateCookie: String) async throws -> CloudSaveDocument {
        let response = try await send(path: "save", method: "GET", token: token,
                                      gateCookie: gateCookie, body: nil)
        try validate(response, treatExpiredAsSession: true)
        let dto: SaveDocumentDTO = try decode(response.body)
        return CloudSaveDocument(
            subject: dto.subject,
            rev: dto.rev,
            data: dto.data ?? [:],
            mark: dto.mark
        )
    }

    public func pushSave(token: String, device: DeviceIdentity, gateCookie: String,
                         base: Int, epoch: Int, data: [String: String],
                         mark: String, keep: Bool) async throws -> Int {
        let payload = try encoder.encode(PushSaveRequest(
            base: base, epoch: epoch, data: data, mark: mark, keep: keep, device: device
        ))
        let response = try await send(path: "save", method: "POST", token: token,
                                      gateCookie: gateCookie, body: payload)
        try validate(response, treatExpiredAsSession: true)
        let dto: PushSaveResponseDTO = try decode(response.body)
        return dto.rev
    }

    public func history(token: String, gateCookie: String) async throws -> [CloudSaveHistoryItem] {
        let response = try await send(path: "history", method: "GET", token: token,
                                      gateCookie: gateCookie, body: nil)
        try validate(response, treatExpiredAsSession: true)
        let dto: HistoryDTO = try decode(response.body)
        return (dto.saves ?? []).map {
            CloudSaveHistoryItem(rev: $0.rev, at: $0.at, device: $0.device,
                                 mark: $0.mark, kind: $0.kind)
        }
    }

    private func send(path: String, method: String, token: String,
                      gateCookie: String, body: Data?) async throws -> HTTPResponse {
        var headers: [String: String] = [
            "Accept": "application/json",
            "Authorization": "Bearer \(token)",
            "Cookie": "\(GateService.cookieName)=\(gateCookie)"
        ]
        if body != nil {
            headers["Content-Type"] = "application/json"
        }
        do {
            return try await http.send(HTTPRequest(
                method: method,
                url: endpoint(path),
                headers: headers,
                body: body
            ))
        } catch let error as AuthError {
            if case .network(let message) = error {
                throw CloudSaveError.network(message)
            }
            throw CloudSaveError.network(error.localizedDescription)
        } catch {
            throw CloudSaveError.network(error.localizedDescription)
        }
    }

    private func endpoint(_ path: String) -> URL {
        var url = baseURL
        for part in path.split(separator: "/") {
            url.appendPathComponent(String(part))
        }
        return url
    }

    private func validate(_ response: HTTPResponse, treatExpiredAsSession: Bool) throws {
        guard (200...299).contains(response.statusCode) else {
            if response.isHTMLError && (response.statusCode == 401 || response.statusCode == 403) {
                throw CloudSaveError.gateRequired
            }
            let body = try? decoder.decode(APIErrorBody.self, from: response.body)
            if treatExpiredAsSession, response.statusCode == 401, body?.error == "expired" {
                throw CloudSaveError.sessionExpired
            }
            if let body = body {
                throw CloudSaveError.server(
                    code: body.error,
                    message: body.message ?? "服务器出错了。",
                    status: response.statusCode
                )
            }
            throw CloudSaveError.server(
                code: nil,
                message: "请求失败（HTTP \(response.statusCode)）。",
                status: response.statusCode
            )
        }
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        guard !data.isEmpty else { throw CloudSaveError.invalidResponse }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw CloudSaveError.invalidResponse
        }
    }
}

private struct APIErrorBody: Decodable {
    let error: String?
    let message: String?
}

private struct SaveMetaDTO: Decodable {
    let rev: Int
    let mark: String?
    let device: String?
    let at: Int64?
}

private struct MeDTO: Decodable {
    let subject: String
    let nickname: String?
    let epoch: Int?
    let save: SaveMetaDTO?
}

private struct SaveDocumentDTO: Decodable {
    let subject: String?
    let rev: Int
    let data: [String: String]?
    let mark: String?
}

private struct PushSaveRequest: Encodable {
    let base: Int
    let epoch: Int
    let data: [String: String]
    let mark: String
    let keep: Bool
    let device: DeviceIdentity
}

private struct PushSaveResponseDTO: Decodable {
    let rev: Int
}

private struct HistoryRowDTO: Decodable {
    let rev: Int
    let at: Int64?
    let device: String?
    let mark: String?
    let kind: String?
}

private struct HistoryDTO: Decodable {
    let saves: [HistoryRowDTO]?
}

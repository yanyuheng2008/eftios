import Foundation

public enum CloudSaveError: Error, Equatable, LocalizedError {
    case gateRequired
    case sessionExpired
    case server(code: String?, message: String, status: Int)
    case network(String)
    case invalidResponse
    case invalidLocalSave(String)
    case invalidOwner(expected: String)
    case storage(String)
    case conflict(remoteRev: Int, localDirty: Bool)
    case rollback
    case changed
    case missingSession

    public var errorDescription: String? {
        switch self {
        case .gateRequired:
            return "访问码已失效，请重新输入访问码。"
        case .sessionExpired:
            return "登录已失效，请重新登录。"
        case .server(_, let message, _):
            return message
        case .network(let message):
            return "网络连接失败：\(message)"
        case .invalidResponse:
            return "服务器返回的存档数据不完整或格式不对。"
        case .invalidLocalSave(let message):
            return "本机存档无效：\(message)"
        case .invalidOwner(let expected):
            return "这份进度和账号对不上（期望 \(expected)，已保留原件）。"
        case .storage(let message):
            return "本机存档保存失败：\(message)"
        case .conflict(let remoteRev, _):
            return "本机和云端进度不一致（云端版本 \(remoteRev)），请选择保留哪一边。"
        case .rollback:
            return "服务器回退后找不到原进度，本机已保留。请联系管理员核实。"
        case .changed:
            return "账号或进度已经变化，请先刷新并同步。"
        case .missingSession:
            return "请先登录账号。"
        }
    }
}

public struct CloudSaveMeta: Equatable, Codable {
    public let rev: Int
    public let mark: String?
    public let device: String?
    public let at: Int64?

    public init(rev: Int, mark: String? = nil, device: String? = nil, at: Int64? = nil) {
        self.rev = rev
        self.mark = mark
        self.device = device
        self.at = at
    }
}

public struct CloudMe: Equatable {
    public let subject: String
    public let nickname: String?
    public let epoch: Int
    public let save: CloudSaveMeta?

    public init(subject: String, nickname: String? = nil, epoch: Int, save: CloudSaveMeta? = nil) {
        self.subject = subject
        self.nickname = nickname
        self.epoch = epoch
        self.save = save
    }
}

public struct CloudSaveDocument: Equatable {
    public let subject: String?
    public let rev: Int
    public let data: [String: String]
    public let mark: String?

    public init(subject: String? = nil, rev: Int, data: [String: String], mark: String? = nil) {
        self.subject = subject
        self.rev = rev
        self.data = data
        self.mark = mark
    }
}

public struct CloudSaveHistoryItem: Equatable {
    public let rev: Int
    public let at: Int64?
    public let device: String?
    public let mark: String?
    public let kind: String?

    public init(rev: Int, at: Int64? = nil, device: String? = nil,
                mark: String? = nil, kind: String? = nil) {
        self.rev = rev
        self.at = at
        self.device = device
        self.mark = mark
        self.kind = kind
    }
}

public struct SaveSyncRecord: Codable, Equatable {
    public var subject: String
    public var epoch: Int
    public var rev: Int
    public var mark: String?
    public var pending: Bool?

    public init(subject: String, epoch: Int, rev: Int, mark: String? = nil, pending: Bool? = nil) {
        self.subject = subject
        self.epoch = epoch
        self.rev = rev
        self.mark = mark
        self.pending = pending
    }
}

public enum CloudSaveResolution: Equatable {
    case useLocal
    case useServer
}

public struct CloudSaveInspection: Equatable {
    public let hasLocalData: Bool
    public let localFileCount: Int
    public let localBytes: Int
    public let localDirty: Bool
    public let record: SaveSyncRecord?
    public let remoteEpoch: Int
    public let remoteSave: CloudSaveMeta?

    public init(hasLocalData: Bool, localFileCount: Int, localBytes: Int,
                localDirty: Bool, record: SaveSyncRecord?, remoteEpoch: Int,
                remoteSave: CloudSaveMeta?) {
        self.hasLocalData = hasLocalData
        self.localFileCount = localFileCount
        self.localBytes = localBytes
        self.localDirty = localDirty
        self.record = record
        self.remoteEpoch = remoteEpoch
        self.remoteSave = remoteSave
    }
}

public enum CloudSaveSyncResult: Equatable {
    case noChanges
    case pulled(rev: Int)
    case pushed(rev: Int, keptHistory: Bool)
}

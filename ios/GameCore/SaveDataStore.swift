import Foundation

public protocol SaveDataStore {
    func loadData() -> [String: String]
    func saveData(_ data: [String: String]) throws
    func loadRecord() -> SaveSyncRecord?
    func saveRecord(_ record: SaveSyncRecord?) throws
}

public final class InMemorySaveDataStore: SaveDataStore {
    private var data: [String: String]
    private var record: SaveSyncRecord?

    public init(data: [String: String] = [:], record: SaveSyncRecord? = nil) {
        self.data = data
        self.record = record
    }

    public func loadData() -> [String: String] {
        data
    }

    public func saveData(_ data: [String: String]) throws {
        self.data = data
    }

    public func loadRecord() -> SaveSyncRecord? {
        record
    }

    public func saveRecord(_ record: SaveSyncRecord?) throws {
        self.record = record
    }
}

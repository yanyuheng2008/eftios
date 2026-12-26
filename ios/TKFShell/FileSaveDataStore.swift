import Foundation
import GameCore

final class FileSaveDataStore: SaveDataStore {
    private let rootURL: URL
    private let fileManager: FileManager

    init(rootURL: URL, fileManager: FileManager = .default) {
        self.rootURL = rootURL
        self.fileManager = fileManager
    }

    private var dataURL: URL { rootURL.appendingPathComponent("data.json") }
    private var recordURL: URL { rootURL.appendingPathComponent("record.json") }

    func loadData() -> [String: String] {
        guard let raw = try? Data(contentsOf: dataURL),
              let value = try? JSONDecoder().decode([String: String].self, from: raw) else {
            return [:]
        }
        return value
    }

    func saveData(_ data: [String: String]) throws {
        do {
            try fileManager.createDirectory(at: rootURL, withIntermediateDirectories: true)
            let raw = try JSONEncoder().encode(data)
            try raw.write(to: dataURL, options: .atomic)
        } catch {
            throw CloudSaveError.storage(error.localizedDescription)
        }
    }

    func loadRecord() -> SaveSyncRecord? {
        guard let raw = try? Data(contentsOf: recordURL) else { return nil }
        return try? JSONDecoder().decode(SaveSyncRecord.self, from: raw)
    }

    func saveRecord(_ record: SaveSyncRecord?) throws {
        do {
            try fileManager.createDirectory(at: rootURL, withIntermediateDirectories: true)
            if let record = record {
                let raw = try JSONEncoder().encode(record)
                try raw.write(to: recordURL, options: .atomic)
            } else if fileManager.fileExists(atPath: recordURL.path) {
                try fileManager.removeItem(at: recordURL)
            }
        } catch {
            throw CloudSaveError.storage(error.localizedDescription)
        }
    }
}

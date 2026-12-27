import Foundation
import GameCore

final class FileOfflineProfileStore: OfflineProfileStoring {
    private let fileURL: URL
    private let fileManager: FileManager

    init(fileManager: FileManager = .default) {
        self.fileManager = fileManager
        let support = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? fileManager.temporaryDirectory
        self.fileURL = support
            .appendingPathComponent("TKFShellOffline", isDirectory: true)
            .appendingPathComponent("guest", isDirectory: true)
            .appendingPathComponent("profile.json")
    }

    func load() -> OfflineProfile? {
        guard let raw = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(OfflineProfile.self, from: raw)
    }

    func save(_ profile: OfflineProfile) throws {
        do {
            try fileManager.createDirectory(at: fileURL.deletingLastPathComponent(),
                                            withIntermediateDirectories: true)
            let raw = try JSONEncoder().encode(profile)
            try raw.write(to: fileURL, options: .atomic)
        } catch {
            throw OfflineProfileError.storage(error.localizedDescription)
        }
    }
}

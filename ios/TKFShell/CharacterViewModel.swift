import Foundation
import SwiftUI
import GameCore

@MainActor
final class CharacterViewModel: ObservableObject {
    @Published private(set) var cacheStats = AssetCacheStats(fileCount: 0, totalBytes: 0)
    @Published private(set) var localSaveFiles = 0
    @Published private(set) var localSaveBytes: Int64 = 0

    func refresh(auth: AuthViewModel) {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        let cacheRoot = support.appendingPathComponent("TKFShellAssets", isDirectory: true)
        let cache = AssetCacheStore(rootURL: cacheRoot)
        cacheStats = cache.cacheStats()

        let saveRoot: URL
        if let session = auth.session {
            saveRoot = support
                .appendingPathComponent("TKFShellSave", isDirectory: true)
                .appendingPathComponent("accounts", isDirectory: true)
                .appendingPathComponent(session.subject, isDirectory: true)
        } else {
            saveRoot = support
                .appendingPathComponent("TKFShellSave", isDirectory: true)
                .appendingPathComponent("guest", isDirectory: true)
        }
        localSaveFiles = 0
        localSaveBytes = 0
        if let files = try? FileManager.default.contentsOfDirectory(at: saveRoot,
                                        includingPropertiesForKeys: [.fileSizeKey],
                                        options: [.skipsHiddenFiles]) {
            localSaveFiles = files.count
            for file in files {
                if let values = try? file.resourceValues(forKeys: [.fileSizeKey]),
                   let size = values.fileSize {
                    localSaveBytes += Int64(size)
                }
            }
        }
    }
}

import Foundation
import SwiftUI
import GameCore

@MainActor
final class OfflineProfileViewModel: ObservableObject {
    @Published private(set) var profile: OfflineProfile
    @Published var nickname: String
    @Published var side: String
    @Published private(set) var message = ""
    @Published private(set) var errorMessage: String?

    private let store: OfflineProfileStoring

    init(store: OfflineProfileStoring? = nil) {
        let resolvedStore = store ?? FileOfflineProfileStore()
        self.store = resolvedStore
        if let existing = resolvedStore.load() {
            self.profile = existing
            self.nickname = existing.nickname
            self.side = existing.side
        } else {
            let fallback = OfflineProfile.makeDefault()
            self.profile = fallback
            self.nickname = fallback.nickname
            self.side = fallback.side
            try? resolvedStore.save(fallback)
        }
    }

    func save() {
        do {
            let validName = try OfflineProfileValidator.normalizeNickname(nickname)
            let validSide = try OfflineProfileValidator.validateSide(side)
            let updated = OfflineProfile(nickname: validName, side: validSide,
                                         created: profile.created)
            try store.save(updated)
            profile = updated
            nickname = updated.nickname
            side = updated.side
            errorMessage = nil
            message = "离线档案已保存。"
        } catch let error as OfflineProfileError {
            errorMessage = error.errorDescription ?? "保存失败"
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

import Foundation
import SwiftUI
import GameCore

@MainActor
final class CloudSaveViewModel: ObservableObject {
    let session: AuthSession
    let gateCookie: String

    @Published private(set) var inspection: CloudSaveInspection?
    @Published private(set) var busy = false
    @Published private(set) var message = ""
    @Published private(set) var errorMessage: String?
    @Published private(set) var needsConflictChoice = false
    @Published private(set) var conflictRemoteRev: Int?

    private let service: CloudSaveService

    init(session: AuthSession, gateCookie: String) {
        self.session = session
        self.gateCookie = gateCookie
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        let saveRoot = support
            .appendingPathComponent("TKFShellSave", isDirectory: true)
            .appendingPathComponent("accounts", isDirectory: true)
            .appendingPathComponent(session.subject, isDirectory: true)
        let store = FileSaveDataStore(rootURL: saveRoot)
        let http = URLSessionHTTPClient(timeout: 15)
        let api = CloudSaveAPIClient(baseURL: AppConfiguration.baseURL, http: http)
        let device = DeviceIdentity(id: AppConfiguration.deviceID(),
                                    name: AppConfiguration.deviceName)
        service = CloudSaveService(api: api, store: store, device: device)
    }

    func refresh() async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        needsConflictChoice = false
        do {
            inspection = try await service.inspect(session: session, gateCookie: gateCookie)
            message = "已读取云端状态。"
        } catch {
            errorMessage = text(for: error)
        }
        busy = false
    }

    func sync() async {
        await perform(resolution: nil)
    }

    func useLocal() async {
        await perform(resolution: .useLocal)
    }

    func useServer() async {
        await perform(resolution: .useServer)
    }

    private func perform(resolution: CloudSaveResolution?) async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        needsConflictChoice = false
        conflictRemoteRev = nil
        do {
            let result = try await service.sync(
                session: session, gateCookie: gateCookie, resolution: resolution
            )
            switch result {
            case .noChanges:
                message = "本机和云端已经一致。"
            case .pulled(let rev):
                message = "已从云端拉取存档（版本 \(rev)）。"
            case .pushed(let rev, let keptHistory):
                message = "已同步到云端（版本 \(rev)）" + (keptHistory ? "，旧云端存档已保留。" : "。")
            }
            inspection = try? await service.inspect(session: session, gateCookie: gateCookie)
        } catch let error as CloudSaveError {
            if case .conflict(let remoteRev, _) = error {
                needsConflictChoice = true
                conflictRemoteRev = remoteRev
                message = "本机和云端进度不一致，请选择保留哪一边。"
            } else {
                errorMessage = error.errorDescription ?? "同步失败"
            }
        } catch {
            errorMessage = error.localizedDescription
        }
        busy = false
    }

    private func text(for error: Error) -> String {
        if let saveError = error as? CloudSaveError, let description = saveError.errorDescription {
            return description
        }
        return error.localizedDescription
    }
}

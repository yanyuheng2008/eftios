import Foundation

public final class CloudSaveService {
    private let api: CloudSaveAPI
    private let store: SaveDataStore
    private let device: DeviceIdentity

    public init(api: CloudSaveAPI, store: SaveDataStore, device: DeviceIdentity) {
        self.api = api
        self.store = store
        self.device = device
    }

    public func inspect(session: AuthSession, gateCookie: String) async throws -> CloudSaveInspection {
        let remote = try await api.me(token: session.token, gateCookie: gateCookie)
        guard remote.subject == session.subject else { throw CloudSaveError.changed }
        let local = store.loadData()
        let record = store.loadRecord()
        let hasLocal = !local.isEmpty
        let localBytes = local.values.reduce(0) { $0 + $1.utf8.count }
        let localMark = hasLocal ? SaveMark.mark(for: local) : nil
        let dirty = hasLocal && (record?.subject != session.subject || record?.mark != localMark)
        return CloudSaveInspection(
            hasLocalData: hasLocal,
            localFileCount: local.count,
            localBytes: localBytes,
            localDirty: dirty,
            record: record,
            remoteEpoch: remote.epoch,
            remoteSave: remote.save
        )
    }

    public func sync(session: AuthSession, gateCookie: String,
                     resolution: CloudSaveResolution? = nil) async throws -> CloudSaveSyncResult {
        let remote = try await api.me(token: session.token, gateCookie: gateCookie)
        guard remote.subject == session.subject else { throw CloudSaveError.changed }
        let epoch = remote.epoch
        let localData = store.loadData()
        let record = store.loadRecord()
        let localExists = !localData.isEmpty

        if !localExists {
            if let remoteSave = remote.save {
                return try await pull(session: session, gateCookie: gateCookie,
                                      epoch: epoch, expectedRev: remoteSave.rev)
            }
            if let record = record, record.subject == session.subject, record.rev > 0 {
                throw CloudSaveError.rollback
            }
            return .noChanges
        }

        try SaveValidator.validateForOwner(localData, subject: session.subject)
        let localMark = SaveMark.mark(for: localData)

        guard let record = record, record.subject == session.subject else {
            if let remoteSave = remote.save {
                guard let resolution = resolution else {
                    throw CloudSaveError.conflict(remoteRev: remoteSave.rev, localDirty: true)
                }
                if resolution == .useServer {
                    return try await pull(session: session, gateCookie: gateCookie,
                                          epoch: epoch, expectedRev: remoteSave.rev)
                }
                return try await push(session: session, gateCookie: gateCookie,
                                      data: localData, mark: localMark,
                                      base: remoteSave.rev, epoch: epoch, keep: true)
            }
            return try await push(session: session, gateCookie: gateCookie,
                                  data: localData, mark: localMark,
                                  base: 0, epoch: epoch, keep: false)
        }

        let remoteRev = remote.save?.rev ?? 0
        let dirty = record.mark != localMark

        if remote.save == nil {
            if record.rev > 0 { throw CloudSaveError.rollback }
            if dirty {
                return try await push(session: session, gateCookie: gateCookie,
                                      data: localData, mark: localMark,
                                      base: 0, epoch: epoch, keep: false)
            }
            return .noChanges
        }

        if remoteRev == record.rev && record.epoch == epoch {
            if dirty {
                return try await push(session: session, gateCookie: gateCookie,
                                      data: localData, mark: localMark,
                                      base: remoteRev, epoch: epoch, keep: false)
            }
            return .noChanges
        }

        guard let resolution = resolution else {
            throw CloudSaveError.conflict(remoteRev: remoteRev, localDirty: dirty)
        }
        if resolution == .useServer {
            return try await pull(session: session, gateCookie: gateCookie,
                                  epoch: epoch, expectedRev: remoteRev)
        }
        return try await push(session: session, gateCookie: gateCookie,
                              data: localData, mark: localMark,
                              base: remoteRev, epoch: epoch, keep: true)
    }

    public func history(session: AuthSession, gateCookie: String) async throws -> [CloudSaveHistoryItem] {
        try await api.history(token: session.token, gateCookie: gateCookie)
    }

    private func pull(session: AuthSession, gateCookie: String,
                      epoch: Int, expectedRev: Int) async throws -> CloudSaveSyncResult {
        let document = try await api.getSave(token: session.token, gateCookie: gateCookie)
        if let subject = document.subject, subject != session.subject {
            throw CloudSaveError.changed
        }
        guard document.rev == expectedRev else { throw CloudSaveError.changed }
        try SaveValidator.validateForOwner(document.data, subject: session.subject)
        do {
            try store.saveData(document.data)
            let mark = SaveMark.mark(for: document.data)
            try store.saveRecord(SaveSyncRecord(
                subject: session.subject, epoch: epoch, rev: document.rev,
                mark: mark, pending: false
            ))
        } catch let error as CloudSaveError {
            throw error
        } catch {
            throw CloudSaveError.storage(error.localizedDescription)
        }
        return .pulled(rev: document.rev)
    }

    private func push(session: AuthSession, gateCookie: String,
                      data: [String: String], mark: String,
                      base: Int, epoch: Int, keep: Bool) async throws -> CloudSaveSyncResult {
        let newRev = try await api.pushSave(
            token: session.token, device: device, gateCookie: gateCookie,
            base: base, epoch: epoch, data: data, mark: mark, keep: keep
        )
        do {
            try store.saveRecord(SaveSyncRecord(
                subject: session.subject, epoch: epoch, rev: newRev,
                mark: mark, pending: false
            ))
        } catch let error as CloudSaveError {
            throw error
        } catch {
            throw CloudSaveError.storage(error.localizedDescription)
        }
        return .pushed(rev: newRev, keptHistory: keep)
    }
}

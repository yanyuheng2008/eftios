import Foundation
import SwiftUI
import GameCore

@MainActor
final class AssetCacheViewModel: ObservableObject {
    struct SetOption: Identifiable, Equatable {
        let id: String
        let title: String
    }

    @Published private(set) var manifest: AssetManifest?
    @Published private(set) var sets: [SetOption] = []
    @Published var selectedSetId: String?
    @Published private(set) var isRefreshing = false
    @Published private(set) var isDownloading = false
    @Published private(set) var isImporting = false
    @Published private(set) var importProgress: ZipImportProgress?
    @Published private(set) var progress: AssetDownloadProgress?
    @Published private(set) var message = ""
    @Published private(set) var errorMessage: String?

    private let library: AssetLibrary
    private let gateCookieProvider: () -> String?
    private var downloadTask: Task<Void, Never>?

    init(gateCookieProvider: @escaping () -> String?) {
        self.gateCookieProvider = gateCookieProvider
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        let cache = AssetCacheStore(rootURL: support.appendingPathComponent("TKFShellAssets", isDirectory: true))
        let http = URLSessionHTTPClient(timeout: 20)
        let downloader = URLSessionAssetFileDownloader()
        let assetsURL = URL(string: "https://tkf.windyc.cymru/assets/")!
        library = AssetLibrary(assetsBaseURL: assetsURL, http: http,
                               fileDownloader: downloader, cache: cache)
    }

    var selectedSet: AssetSetDescriptor? {
        guard let selectedSetId = selectedSetId else { return nil }
        guard let manifest = manifest else { return nil }
        return manifest.sets[selectedSetId]
    }

    var progressFraction: Double {
        guard let progress = progress, progress.totalBytes > 0 else { return 0 }
        return min(1, max(0, Double(progress.completedBytes) / Double(progress.totalBytes)))
    }

    var hasGate: Bool {
        gateCookieProvider() != nil
    }

    func start() async {
        if manifest == nil, let cached = try? library.cachedManifest() {
            apply(cached)
            message = "已载入本机素材清单"
        }
        if !hasGate {
            message = "离线模式：显示本机已缓存清单，联网刷新需要访问码。"
            return
        }
        await refreshManifest()
    }

    func refreshManifest() async {
        guard !isRefreshing, !isDownloading, !isImporting else { return }
        guard hasGate else {
            if let cached = try? library.cachedManifest() {
                apply(cached)
            }
            errorMessage = nil
            message = "需要先在主页输入访问码，才能联网刷新素材清单。"
            return
        }
        isRefreshing = true
        errorMessage = nil
        message = "正在获取素材清单…"
        do {
            let updated = try await library.refreshManifest(gateCookie: gateCookieProvider())
            apply(updated)
            message = "素材清单已更新"
        } catch {
            if let cached = try? library.cachedManifest() {
                apply(cached)
                message = "网络不可用，已使用本机清单"
            }
            errorMessage = text(for: error)
        }
        isRefreshing = false
    }

    func startDownload() {
        guard !isDownloading, !isRefreshing, !isImporting, hasGate,
              let manifest = manifest, let setName = selectedSetId else { return }
        isDownloading = true
        errorMessage = nil
        progress = nil
        message = "准备下载…"
        let gate = gateCookieProvider()
        downloadTask = Task { [weak self] in
            guard let self = self else { return }
            await self.performDownload(setName: setName, manifest: manifest, gateCookie: gate)
        }
    }

    func pause() {
        guard isDownloading else { return }
        message = "正在暂停…"
        downloadTask?.cancel()
    }

    func importZips(_ urls: [URL]) async {
        guard !isImporting, !isDownloading, !isRefreshing else { return }
        let accepted = urls.filter { isArchiveName($0.lastPathComponent) }
        guard !accepted.isEmpty else {
            errorMessage = "请选择 .zip 或分卷压缩包（.z01 / .zip.001 等）。"
            return
        }
        isImporting = true
        importProgress = nil
        errorMessage = nil
        message = "正在导入 \(accepted.count) 个资源包…"
        var scopedURLs: [URL] = []
        for url in accepted {
            if url.startAccessingSecurityScopedResource() {
                scopedURLs.append(url)
            }
        }
        defer {
            for url in scopedURLs {
                url.stopAccessingSecurityScopedResource()
            }
            isImporting = false
        }
        do {
            let cacheRoot = library.cache.rootURL
            let summary = try await Task.detached(priority: .userInitiated) { [weak self] in
                let cache = AssetCacheStore(rootURL: cacheRoot)
                let importer = ZipResourceImporter()
                return try importer.importArchives(at: accepted, into: cache) { progress in
                    Task { @MainActor in
                        self?.importProgress = progress
                    }
                }
            }.value
            message = "导入完成：素材 \(summary.assetFiles) 个，分清单 \(summary.partFiles) 个，清单 \(summary.manifestFiles) 个，跳过 \(summary.skippedEntries) 个，共 \(summary.totalBytes) 字节（已合并到现有缓存）"
            if let cached = try? library.cachedManifest() {
                apply(cached)
            }
        } catch let error as ZipImportError {
            errorMessage = error.errorDescription ?? "ZIP 导入失败"
        } catch {
            errorMessage = error.localizedDescription
        }
        importProgress = nil
    }

    func reportImportError(_ text: String) async {
        errorMessage = text
    }

    private func isArchiveName(_ name: String) -> Bool {
        let lower = name.lowercased()
        if lower.hasSuffix(".zip") { return true }
        if lower.contains(".zip.") { return true }
        let ext = (lower as NSString).pathExtension
        if ext.count >= 2 && ext.first == "z" && ext.dropFirst().allSatisfy({ $0.isNumber }) {
            return true
        }
        if ext.count == 3 && ext.allSatisfy({ $0.isNumber }) {
            return true
        }
        return false
    }

    private func performDownload(setName: String, manifest: AssetManifest,
                                 gateCookie: String?) async {
        do {
            let summary = try await library.downloadSet(
                name: setName,
                manifest: manifest,
                gateCookie: gateCookie,
                phone: true
            ) { [weak self] event in
                Task { @MainActor in
                    self?.progress = event
                }
            }
            message = "下载完成：新增 \(summary.downloadedFiles) 个，已缓存跳过 \(summary.skippedFiles) 个，共 \(summary.totalFiles) 个"
        } catch let error as AssetError {
            if error == .cancelled {
                message = "已暂停，已下载部分会保留，可点继续下载。"
            } else {
                errorMessage = error.errorDescription ?? "下载失败"
            }
        } catch {
            errorMessage = error.localizedDescription
        }
        isDownloading = false
        downloadTask = nil
    }

    private func apply(_ manifest: AssetManifest) {
        self.manifest = manifest
        var options: [SetOption] = []
        for (id, descriptor) in manifest.sets {
            let title = descriptor.title ?? id
            options.append(SetOption(id: id, title: title))
        }
        options.sort { (lhs: SetOption, rhs: SetOption) -> Bool in
            if lhs.title != rhs.title {
                return lhs.title < rhs.title
            }
            return lhs.id < rhs.id
        }
        sets = options
        if let selected = selectedSetId, options.contains(where: { $0.id == selected }) {
            return
        }
        selectedSetId = options.first?.id
    }

    private func text(for error: Error) -> String {
        if let assetError = error as? AssetError, let description = assetError.errorDescription {
            return description
        }
        return error.localizedDescription
    }
}

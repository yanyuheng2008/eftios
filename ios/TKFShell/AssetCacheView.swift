import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct AssetCacheView: View {
    @StateObject private var model: AssetCacheViewModel
    @Environment(\.dismiss) private var dismiss
    @State private var showImporter = false

    init(gateCookie: String?) {
        _model = StateObject(wrappedValue: AssetCacheViewModel(gateCookieProvider: { gateCookie }))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("素材下载")
                    .font(.title2.bold())
                Spacer()
                Button("完成") { dismiss() }
            }
            .padding()

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if model.isRefreshing {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("正在获取素材清单…")
                        }
                    }
                    if model.isImporting {
                        if let progress = model.importProgress {
                            VStack(alignment: .leading, spacing: 6) {
                                ProgressView(value: progress.overallFraction)
                                Text("第 \(progress.archiveIndex)/\(progress.archiveCount) 个包 · \(progress.completedFiles)/\(progress.totalFiles) 个条目 · \(formatBytes(progress.completedBytes)) / \(formatBytes(progress.totalBytes))")
                                    .font(.footnote)
                                if !progress.currentEntry.isEmpty {
                                    Text(progress.currentEntry)
                                        .font(.caption2)
                                        .foregroundColor(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        } else {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text("正在准备导入 ZIP 资源包…")
                            }
                        }
                    }

                    if !model.hasGate {
                        Text("离线模式：仅显示本机缓存；下载素材请先在主页输入访问码。")
                            .font(.footnote)
                            .foregroundColor(.orange)
                    }
                    if let manifest = model.manifest {
                        Text("清单版本：\(manifest.id)")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                        if manifest.partial {
                            Text("服务器还在整理素材清单，请稍后刷新。")
                                .font(.footnote)
                                .foregroundColor(.orange)
                        }
                    } else {
                        Text("还没有素材清单，请点「刷新清单」。")
                            .foregroundColor(.secondary)
                    }

                    if !model.sets.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(model.sets) { option in
                                    Button(option.id == model.selectedSetId ? "✓ \(option.title)" : option.title) {
                                        model.selectedSetId = option.id
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(model.isDownloading)
                                }
                            }
                        }
                    }

                    if let setName = model.selectedSetId,
                       let set = model.manifest?.sets[setName] {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(set.title ?? setName)
                                .font(.headline)
                            Text("分清单：\(set.parts.joined(separator: "、"))")
                                .font(.footnote)
                                .foregroundColor(.secondary)
                            if let shared = set.shared {
                                Text("共享清单：\(shared)")
                                    .font(.footnote)
                                    .foregroundColor(.secondary)
                            }
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.gray.opacity(0.2))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }

                    if let progress = model.progress {
                        VStack(alignment: .leading, spacing: 6) {
                            ProgressView(value: model.progressFraction)
                            Text("\(progress.completedFiles)/\(progress.totalFiles) 个文件 · \(formatBytes(progress.completedBytes)) / \(formatBytes(progress.totalBytes))")
                                .font(.footnote)
                            if let current = progress.currentPath {
                                Text(current)
                                    .font(.caption2)
                                    .foregroundColor(.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }

                    if !model.message.isEmpty {
                        Text(model.message)
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                    if let error = model.errorMessage {
                        Text(error)
                            .font(.footnote)
                            .foregroundColor(.red)
                    }

                    HStack(spacing: 10) {
                        Button("刷新清单") {
                            Task { await model.refreshManifest() }
                        }
                        .buttonStyle(.bordered)
                        .disabled(model.isRefreshing || model.isDownloading)

                        if model.isDownloading {
                            Button("暂停") {
                                model.pause()
                            }
                            .buttonStyle(.borderedProminent)
                        } else {
                            Button(model.progress == nil ? "下载" : "继续下载") {
                                model.startDownload()
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(model.isRefreshing || model.isImporting || !model.hasGate || model.manifest == nil || model.selectedSetId == nil)
                        }
                    }
                    Button("导入 ZIP / 分卷资源包") {
                        showImporter = true
                    }
                    .buttonStyle(.bordered)
                    .disabled(model.isRefreshing || model.isDownloading || model.isImporting)
                }
                .padding(16)
            }
        }
        .task {
            await model.start()
        }
        .fileImporter(
            isPresented: $showImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls):
                Task { await model.importZips(urls) }
            case .failure(let error):
                Task { await model.reportImportError(error.localizedDescription) }
            }
        }
    }

    private func formatBytes(_ value: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        return formatter.string(fromByteCount: value)
    }
}

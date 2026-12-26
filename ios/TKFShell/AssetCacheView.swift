import Foundation
import SwiftUI

struct AssetCacheView: View {
    @StateObject private var model: AssetCacheViewModel
    @Environment(\.dismiss) private var dismiss

    init(gateCookie: String?) {
        _model = StateObject(wrappedValue: AssetCacheViewModel(gateCookieProvider: { gateCookie }))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if model.isRefreshing {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("正在获取素材清单…")
                        }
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
                        Picker("素材组", selection: Binding(
                            get: { model.selectedSetId ?? "" },
                            set: { newValue in model.selectedSetId = newValue.isEmpty ? nil : newValue }
                        )) {
                            ForEach(model.sets) { option in
                                Text(option.title).tag(option.id)
                            }
                        }
                        .pickerStyle(.menu)
                        .disabled(model.isDownloading)
                    }

                    if let setName = model.selectedSetId, let set = model.manifest?.sets[setName] {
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
                        .background(Color.secondary.opacity(0.12))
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
                            .disabled(model.isRefreshing || model.manifest == nil || model.selectedSetId == nil)
                        }
                    }
                }
                .padding(16)
            }
            .navigationTitle("素材下载")
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("完成") { dismiss() }
                }
            }
        }
        .task {
            await model.start()
        }
    }

    private func formatBytes(_ value: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        return formatter.string(fromByteCount: value)
    }
}

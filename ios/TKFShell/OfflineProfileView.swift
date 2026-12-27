import SwiftUI

struct OfflineProfileView: View {
    @ObservedObject var model: OfflineProfileViewModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("离线档案")
                    .font(.title2.bold())
                Spacer()
                Button("完成") { dismiss() }
            }
            .padding()

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("离线游玩不需要登录账号，档案只保存在这台设备上。")
                        .font(.footnote)
                        .foregroundColor(.secondary)

                    Text("昵称（1–8 个字）")
                        .font(.headline)
                    TextField("昵称", text: $model.nickname)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()

                    Text("阵营")
                        .font(.headline)
                    HStack(spacing: 10) {
                        Button(model.side == "USEC" ? "✓ USEC" : "USEC") {
                            model.side = "USEC"
                        }
                        .buttonStyle(.borderedProminent)
                        Button(model.side == "BEAR" ? "✓ BEAR" : "BEAR") {
                            model.side = "BEAR"
                        }
                        .buttonStyle(.bordered)
                    }

                    if !model.message.isEmpty {
                        Text(model.message)
                            .font(.footnote)
                            .foregroundColor(.green)
                    }
                    if let error = model.errorMessage {
                        Text(error)
                            .font(.footnote)
                            .foregroundColor(.red)
                    }

                    Button("保存离线档案") {
                        model.save()
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(16)
            }
        }
    }
}

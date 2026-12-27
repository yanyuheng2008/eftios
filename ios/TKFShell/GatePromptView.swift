import SwiftUI

struct GatePromptView: View {
    @ObservedObject var model: AuthViewModel
    @Environment(\.dismiss) private var dismiss
    @State private var code = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("输入访问码")
                    .font(.title2.bold())
                Spacer()
                Button("取消") {
                    model.clearError()
                    dismiss()
                }
            }
            .padding()

            VStack(spacing: 16) {
                Text("联网刷新清单、下载素材和云存档需要访问码；离线游玩不需要。")
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
                TextField("访问码", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .disabled(model.isBusy)
                if let error = model.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundColor(.red)
                        .multilineTextAlignment(.center)
                }
                Button("确认") {
                    submit()
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.isBusy || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if model.isBusy {
                    ProgressView()
                }
            }
            .padding(16)
        }
    }

    private func submit() {
        let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, !model.isBusy else { return }
        Task {
            if await model.unlockGateOnly(value) {
                dismiss()
            }
        }
    }
}

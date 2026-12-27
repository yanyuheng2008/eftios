import SwiftUI

struct GateView: View {
    @ObservedObject var model: AuthViewModel
    @State private var code = ""

    var body: some View {
        VStack(spacing: 18) {
            Text("风味搜打撤")
                .font(.system(size: 34, weight: .bold))
                .foregroundColor(Color(red: 0.78, green: 0.66, blue: 0.35))
            Text("登录前需要输入访问码")
                .font(.headline)
                .foregroundColor(.secondary)
            TextField("访问码", text: $code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .textFieldStyle(.roundedBorder)
                .disabled(model.isBusy)
                .onSubmit(submit)
            if let error = model.errorMessage {
                Text(error)
                    .font(.footnote)
                    .foregroundColor(.red)
                    .multilineTextAlignment(.center)
            }
            Button(action: submit) {
                Group {
                    if model.isBusy {
                        ProgressView()
                    } else {
                        Text("进入").frame(maxWidth: .infinity)
                    }
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.isBusy || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("先不登录，离线游玩") {
                model.cancelGate()
            }
            .buttonStyle(.bordered)
            .disabled(model.isBusy)
        }
        .padding(24)
        .frame(maxWidth: 420)
    }

    private func submit() {
        let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, !model.isBusy else { return }
        Task { await model.unlockGate(value) }
    }
}

import SwiftUI

struct AccountView: View {
    enum Mode: String {
        case login
        case register
    }

    @ObservedObject var model: AuthViewModel
    let expiredUsername: String?

    @State private var mode: Mode = .login
    @State private var username = ""
    @State private var password = ""
    @State private var confirmation = ""

    var body: some View {
        VStack(spacing: 16) {
            Text(mode == .login ? "登录账号" : "注册账号")
                .font(.title2.bold())
            if let expiredUsername = expiredUsername {
                Text("「\(expiredUsername)」的登录失效了，重新登录后继续，或先离线游玩。")
                    .font(.footnote)
                    .foregroundColor(.orange)
                    .multilineTextAlignment(.center)
            }
            Picker("模式", selection: $mode) {
                Text("登录").tag(Mode.login)
                Text("注册").tag(Mode.register)
            }
            .pickerStyle(.segmented)
            .disabled(model.isBusy)
            .onChange(of: mode) { _ in model.clearError() }

            TextField("账号（2–16 个字）", text: $username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textFieldStyle(.roundedBorder)
                .disabled(model.isBusy)
            SecureField("密码（至少 6 位）", text: $password)
                .textFieldStyle(.roundedBorder)
                .disabled(model.isBusy)
            if mode == .register {
                SecureField("再输一次密码", text: $confirmation)
                    .textFieldStyle(.roundedBorder)
                    .disabled(model.isBusy)
                Text("注册会自动分配唯一昵称，可在游戏设置中修改。请勿重复使用其他地方的密码。")
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
            }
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
                        Text(mode == .login ? "登录" : "注册").frame(maxWidth: .infinity)
                    }
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(!canSubmit)
            Button("先不登录，离线游玩") {
                model.continueOffline()
            }
            .buttonStyle(.bordered)
            .disabled(model.isBusy)
        }
        .padding(24)
        .frame(maxWidth: 420)
    }

    private var canSubmit: Bool {
        guard !model.isBusy else { return false }
        guard !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !password.isEmpty else {
            return false
        }
        if mode == .register && confirmation.isEmpty { return false }
        return true
    }

    private func submit() {
        guard canSubmit else { return }
        let name = username.trimmingCharacters(in: .whitespacesAndNewlines)
        if mode == .login {
            Task { await model.login(username: name, password: password) }
        } else {
            Task { await model.register(username: name, password: password, confirmation: confirmation) }
        }
    }
}

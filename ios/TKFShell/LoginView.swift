import SwiftUI
import GameCore

@MainActor
struct LoginView: View {
    @ObservedObject var model: LoginViewModel
    var onRequestGate: (() -> Void)?

    var body: some View {
        NavigationStack {
            Form {
                if let problem = model.configurationProblem, model.session == nil {
                    Section {
                        Text(problem)
                            .foregroundStyle(.red)
                    }
                }
                if let session = model.session {
                    signedIn(session)
                } else {
                    signInForm
                }
            }
            .navigationTitle("账号")
            .onAppear {
                let clientModel = model
                Task { await clientModel.restore() }
            }
        }
    }

    @ViewBuilder
    private func signedIn(_ session: AuthSession) -> some View {
        Section("已登录") {
            HStack {
                Text("账号")
                Spacer()
                Text(session.name)
            }
            HStack {
                Text("昵称")
                Spacer()
                Text(session.nickname)
            }
        }
        if let message = model.message {
            Section {
                Text(message)
                    .foregroundStyle(.red)
                    .accessibilityLabel("错误")
            }
        }
        Section {
            Button("退出登录") {
                let clientModel = model
                Task { await clientModel.logout() }
            }
            .disabled(model.busy)
        }
    }

    @ViewBuilder
    private var signInForm: some View {
        Section {
            Picker("操作", selection: Binding(
                get: { model.kind },
                set: { model.setKind($0) }
            )) {
                Text("登录").tag(AccountKind.login)
                Text("注册").tag(AccountKind.register)
            }
            .pickerStyle(.segmented)
        }
        Section("账号") {
            TextField("账号", text: $model.name)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textContentType(.username)
            SecureField("密码", text: $model.password)
                .textContentType(model.kind == .register ? .newPassword : .password)
            if model.kind == .register {
                SecureField("再输一次密码", text: $model.confirmation)
                    .textContentType(.newPassword)
            }
        }
        if model.kind == .register {
            Section {
                Text("账号 2–16 个字，密码至少 6 位。注册自动分配唯一昵称，可在游戏设置中修改，市场只显示昵称。请勿重复使用其他地方的密码。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        if let message = model.message {
            Section {
                Text(message)
                    .foregroundStyle(.red)
                    .accessibilityLabel("错误")
            }
        }
        if let onRequestGate {
            Section {
                Button("更换访问码") {
                    onRequestGate()
                }
                .disabled(model.busy)
            }
        }
        Section {
            Button {
                let clientModel = model
                Task { await clientModel.submit() }
            } label: {
                HStack {
                    Spacer()
                    if model.busy {
                        ProgressView()
                    }
                    Text(model.kind == .register ? "注册" : "登录")
                        .bold()
                    Spacer()
                }
            }
            .disabled(
                model.busy ||
                model.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                model.password.isEmpty ||
                (model.kind == .register && model.confirmation.isEmpty)
            )
        }
    }
}

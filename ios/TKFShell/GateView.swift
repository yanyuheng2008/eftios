import SwiftUI

@MainActor
struct GateView: View {
    @ObservedObject var model: GateViewModel
    let onPassed: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                if let problem = model.configurationProblem {
                    Section {
                        Text(problem)
                            .foregroundStyle(.red)
                    }
                }
                Section {
                    Text("请输入访问码")
                        .font(.headline)
                }
                Section {
                    TextField("访问码", text: $model.code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .textContentType(.oneTimeCode)
                }
                if let message = model.message {
                    Section {
                        Text(message)
                            .foregroundStyle(.red)
                            .accessibilityLabel("错误")
                    }
                }
                Section {
                    Button {
                        let clientModel = model
                        Task { _ = await clientModel.submit() }
                    } label: {
                        HStack {
                            Spacer()
                            if model.busy {
                                ProgressView()
                            }
                            Text("进入")
                                .bold()
                            Spacer()
                        }
                    }
                    .disabled(
                        model.busy ||
                        model.code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                }
            }
            .navigationTitle("访问验证")
            .onChange(of: model.passed) { passed in
                if passed {
                    onPassed()
                }
            }
        }
    }
}

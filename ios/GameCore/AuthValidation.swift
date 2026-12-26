import Foundation

public enum AuthValidation {
    public static func normalizeUsername(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func validateUsername(_ raw: String) throws -> String {
        let value = normalizeUsername(raw)
        guard (2...16).contains(value.count) else {
            throw AuthError.validation("账号需为 2–16 个字。")
        }
        return value
    }

    public static func validatePassword(_ password: String) throws -> String {
        guard password.count >= 6 else {
            throw AuthError.validation("密码至少需要 6 位。")
        }
        guard password.count <= 64 else {
            throw AuthError.validation("密码不能超过 64 位。")
        }
        return password
    }

    public static func validateRegistration(username: String, password: String,
                                            confirmation: String) throws -> (String, String) {
        let name = try validateUsername(username)
        let pass = try validatePassword(password)
        guard password == confirmation else {
            throw AuthError.validation("两次输入的密码不一样。")
        }
        return (name, pass)
    }
}

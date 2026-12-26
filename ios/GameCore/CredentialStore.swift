import Foundation

public protocol CredentialStore {
    func data(forKey key: String) throws -> Data?
    func set(_ data: Data, forKey key: String) throws
    func remove(forKey key: String) throws
}

public final class InMemoryCredentialStore: CredentialStore {
    private var values: [String: Data] = [:]

    public init(initialValues: [String: Data] = [:]) {
        self.values = initialValues
    }

    public func data(forKey key: String) throws -> Data? {
        values[key]
    }

    public func set(_ data: Data, forKey key: String) throws {
        values[key] = data
    }

    public func remove(forKey key: String) throws {
        values.removeValue(forKey: key)
    }
}

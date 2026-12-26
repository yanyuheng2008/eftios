import Foundation
import UIKit
import GameCore

enum AppConfiguration {
    static var apiBaseURL: URL? {
        validatedBaseURL(infoKey: "TKFAPIBaseURL")
    }

    static var assetsBaseURL: URL? {
        validatedBaseURL(infoKey: "TKFAssetsBaseURL")
    }

    private static func validatedBaseURL(infoKey: String) -> URL? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: infoKey) as? String else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased() else {
            return nil
        }
        let isLocalHTTP = scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host)
        guard scheme == "https" || isLocalHTTP else {
            return nil
        }
        return url.absoluteString.hasSuffix("/") ? url : url.appendingPathComponent("")
    }
}

enum DeviceIdentityStore {
    private static let deviceKey = "sdc_device_v1"

    static func load(defaults: UserDefaults = .standard) -> DeviceIdentity {
        let stored = defaults.string(forKey: deviceKey)
        let id: String
        if let stored, !stored.isEmpty {
            id = stored
        } else {
            let generated = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16)).lowercased()
            defaults.set(generated, forKey: deviceKey)
            id = generated
        }
        let name = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        return DeviceIdentity(id: id, name: name)
    }
}

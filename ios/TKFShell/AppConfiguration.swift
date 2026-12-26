import Foundation
import UIKit

enum AppConfiguration {
    static let baseURL = URL(string: "https://tkf.windyc.cymru")!

    static var deviceName: String {
        switch UIDevice.current.userInterfaceIdiom {
        case .pad:
            return "iPad"
        case .phone:
            return "iPhone"
        default:
            return "iOS"
        }
    }

    static func deviceID(defaults: UserDefaults = .standard) -> String {
        let key = "sdc_device_id_v1"
        if let existing = defaults.string(forKey: key), !existing.isEmpty {
            return existing
        }
        let generated = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        defaults.set(generated, forKey: key)
        return generated
    }
}

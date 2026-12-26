import Foundation

public enum SaveDataKeys {
    public static let profile = "sdc_profile_v1"
    public static let settings = "sdc_settings_v1"
    public static let online = "sdc_online_v1"
    public static let map = "sdc_map"

    // Same insertion order as saveStore.js KEYS.
    public static let orderedKeys: [String] = [
        "sdc_profile_v1",
        "sdc_online_v1",
        "sdc_settings_v1",
        "sdc_schemes_v1",
        "sdc_weapon_builds_v1",
        "sdc_planmarks",
        "sdc_map",
        "sdc_prestige_backup_v1"
    ]

    public static let quietKeys: Set<String> = ["sdc_online_v1", "sdc_map"]
}

public enum SaveMark {
    public static func mark(for data: [String: String]) -> String {
        var pairs: [[String]] = []
        for key in SaveDataKeys.orderedKeys {
            guard !SaveDataKeys.quietKeys.contains(key), let value = data[key] else { continue }
            pairs.append([key, value])
        }
        return digest(jsJSON(pairs))
    }

    public static func digest(_ text: String) -> String {
        var a: UInt32 = 0xdeadbeef
        var b: UInt32 = 0x41c6ce57
        for unit in text.utf16 {
            let c = UInt32(unit)
            a = (a ^ c) &* 2654435761
            b = (b ^ c) &* 1597334677
        }
        a = ((a ^ (a >> 16)) &* 2246822507) ^ ((b ^ (b >> 13)) &* 3266489909)
        b = ((b ^ (b >> 16)) &* 2246822507) ^ ((a ^ (a >> 13)) &* 3266489909)
        let value = 4294967296 * UInt64(2097151 & b) + UInt64(a)
        return String(value, radix: 36)
    }

    static func jsJSON(_ pairs: [[String]]) -> String {
        let body = pairs.map { pair in
            "[" + pair.map(jsJSONString).joined(separator: ",") + "]"
        }.joined(separator: ",")
        return "[" + body + "]"
    }

    static func jsJSONString(_ value: String) -> String {
        var out = "\""
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22:
                out += "\\\""
            case 0x5c:
                out += "\\\\"
            case 0x08:
                out += "\\b"
            case 0x0c:
                out += "\\f"
            case 0x0a:
                out += "\\n"
            case 0x0d:
                out += "\\r"
            case 0x09:
                out += "\\t"
            case 0x00...0x1f:
                out += String(format: "\\u%04x", scalar.value)
            case 0xd800...0xdfff:
                out += String(format: "\\u%04x", scalar.value)
            default:
                out.unicodeScalars.append(scalar)
            }
        }
        out += "\""
        return out
    }
}

public enum SaveValidator {
    public static func validateForOwner(_ data: [String: String], subject: String) throws {
        guard let profile = data[SaveDataKeys.profile], !profile.isEmpty else {
            throw CloudSaveError.invalidLocalSave("缺少存档数据")
        }
        guard let raw = profile.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: raw),
              let dictionary = object as? [String: Any] else {
            throw CloudSaveError.invalidLocalSave("存档不是有效的 JSON 对象")
        }
        guard let owner = dictionary["_sdcOwner"] as? String, owner == subject else {
            throw CloudSaveError.invalidOwner(expected: subject)
        }
        guard let stash = dictionary["stash"] as? [String: Any],
              (stash["items"] as? [Any]) != nil else {
            throw CloudSaveError.invalidLocalSave("存档缺少 stash.items")
        }
        guard (dictionary["loadout"] as? [String: Any]) != nil else {
            throw CloudSaveError.invalidLocalSave("存档缺少 loadout")
        }
    }
}

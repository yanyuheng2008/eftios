import Foundation
import SwiftUI
import UIKit
import GameCore

@MainActor
final class HomeAssetLoader: ObservableObject {
    @Published private(set) var background: UIImage?
    @Published private(set) var glow: UIImage?
    @Published private(set) var logo: UIImage?

    private let cacheDirectory: URL
    private var loadedKey = ""

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        cacheDirectory = support.appendingPathComponent("TKFShellHomeCache", isDirectory: true)
    }

    func load(gateCookie: String?) async {
        let key = gateCookie ?? ""
        if key == loadedKey && background != nil {
            return
        }
        loadedKey = key
        background = await loadImage(path: "frontend/menu/env/part2.jpg", gateCookie: gateCookie)
        glow = await loadImage(path: "frontend/menu/env/Top_glow_PVE.png", gateCookie: gateCookie)
        logo = await loadImage(path: "frontend/menu/env/eft_logo.png", gateCookie: gateCookie)
    }

    private func loadImage(path: String, gateCookie: String?) async -> UIImage? {
        let fileName = path.replacingOccurrences(of: "/", with: "_")
        let localURL = cacheDirectory.appendingPathComponent(fileName)
        if let data = try? Data(contentsOf: localURL), let image = UIImage(data: data) {
            return image
        }
        guard let cookie = gateCookie, !cookie.isEmpty else { return nil }
        guard let url = URL(string: "https://tkf.windyc.cymru/assets/" + path) else { return nil }
        let http = URLSessionHTTPClient(timeout: 20)
        let headers: [String: String] = [
            "Accept": "*/*",
            "Cookie": "\(GateService.cookieName)=\(cookie)"
        ]
        do {
            let response = try await http.send(HTTPRequest(method: "GET", url: url, headers: headers))
            guard response.statusCode == 200, let image = UIImage(data: response.body) else {
                return nil
            }
            try? FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
            try? response.body.write(to: localURL, options: .atomic)
            return image
        } catch {
            return nil
        }
    }
}

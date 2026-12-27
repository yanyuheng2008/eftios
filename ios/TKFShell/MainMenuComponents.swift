import SwiftUI
import UIKit

struct MainMenuBackground: View {
    let size: CGSize
    let background: UIImage?
    let glow: UIImage?
    let logo: UIImage?

    var body: some View {
        ZStack(alignment: .top) {
            if let background = background {
                Image(uiImage: background)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size.width, height: size.height)
                    .clipped()
            } else {
                LinearGradient(
                    colors: [
                        Color(red: 0.12, green: 0.14, blue: 0.12),
                        Color(red: 0.04, green: 0.05, blue: 0.04),
                        Color(red: 0.01, green: 0.01, blue: 0.01)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(width: size.width, height: size.height)
            }

            LinearGradient(
                colors: [
                    Color.black.opacity(0.18),
                    Color.black.opacity(0.12),
                    Color.black.opacity(0.45),
                    Color.black.opacity(0.88)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(width: size.width, height: size.height)

            if let glow = glow {
                Image(uiImage: glow)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size.width, height: max(220, size.height * 0.96), alignment: .top)
                    .clipped()
                    .opacity(0.88)
                    .blendMode(.screen)
            }

            if let logo = logo {
                Image(uiImage: logo)
                    .resizable()
                    .scaledToFit()
                    .frame(width: min(size.width * 0.44, 480), height: min(size.height * 0.22, 190))
                    .opacity(0.97)
                    .shadow(color: .black.opacity(0.7), radius: 8, x: 0, y: 3)
                    .padding(.top, max(54, size.height * 0.075))
            } else {
                VStack(spacing: 4) {
                    Text("ESCAPE FROM")
                        .font(.system(size: min(size.width * 0.032, 28), weight: .heavy, design: .serif))
                        .tracking(5)
                        .foregroundColor(Color(red: 0.86, green: 0.84, blue: 0.77))
                    Text("TARKOV")
                        .font(.system(size: min(size.width * 0.06, 58), weight: .black, design: .serif))
                        .tracking(8)
                        .foregroundColor(Color(red: 0.9, green: 0.88, blue: 0.8))
                }
                .shadow(color: .black.opacity(0.8), radius: 6, x: 0, y: 3)
                .padding(.top, max(48, size.height * 0.07))
            }
        }
        .frame(width: size.width, height: size.height)
        .clipped()
        .ignoresSafeArea()
    }
}

struct MainMenuButtonStyle: ButtonStyle {
    let primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: primary ? 32 : 27, weight: primary ? .semibold : .medium))
            .tracking(primary ? 3 : 2)
            .foregroundColor(configuration.isPressed ? Color.black : Color(red: 0.91, green: 0.9, blue: 0.85))
            .frame(minWidth: primary ? 330 : 280, minHeight: primary ? 58 : 48)
            .padding(.horizontal, 22)
            .background(
                Group {
                    if configuration.isPressed {
                        LinearGradient(
                            colors: [
                                Color(red: 0.73, green: 0.66, blue: 0.51),
                                Color(red: 0.88, green: 0.82, blue: 0.69),
                                Color(red: 0.79, green: 0.72, blue: 0.57)
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    } else {
                        Color.clear
                    }
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 2)
                    .stroke(Color(red: 0.83, green: 0.78, blue: 0.63).opacity(configuration.isPressed ? 0.75 : 0), lineWidth: 1)
            )
            .shadow(color: .black.opacity(configuration.isPressed ? 0 : 0.75), radius: 2, x: 0, y: 2)
    }
}

struct MainMenuButton: View {
    let title: String
    let primary: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .buttonStyle(MainMenuButtonStyle(primary: primary))
    }
}

struct LobbyTaskBar: View {
    enum Tab: String, CaseIterable, Identifiable {
        case menu = "主菜单"
        case hideout = "藏身处"
        case character = "角色"
        case merchants = "商人"
        case flea = "跳蚤市场"
        case presets = "预设"
        case handbook = "手册"
        case settings = "设置"

        var id: String { rawValue }

        var icon: String {
            switch self {
            case .menu: return "house.fill"
            case .hideout: return "building.2.fill"
            case .character: return "person.fill"
            case .merchants: return "cart.fill"
            case .flea: return "tag.fill"
            case .presets: return "wrench.and.screwdriver.fill"
            case .handbook: return "book.fill"
            case .settings: return "gearshape.fill"
            }
        }
    }

    let active: Tab
    let onSelect: (Tab) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 5) {
                ForEach(Tab.allCases) { tab in
                    Button {
                        onSelect(tab)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: tab.icon)
                                .font(.system(size: 13, weight: .semibold))
                            Text(tab.rawValue)
                                .font(.system(size: 13, weight: .medium))
                                .lineLimit(1)
                        }
                        .foregroundColor(tab == active ? Color.black : Color(red: 0.77, green: 0.76, blue: 0.7))
                        .padding(.horizontal, 11)
                        .frame(height: 38)
                        .background(
                            Group {
                                if tab == active {
                                    Color(red: 0.62, green: 0.62, blue: 0.56)
                                } else {
                                    Color(red: 0.33, green: 0.35, blue: 0.36).opacity(0.26)
                                }
                            }
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
        }
        .background(Color.black.ignoresSafeArea(edges: .bottom))
        .overlay(
            Rectangle()
                .frame(height: 1)
                .foregroundColor(Color(red: 0.22, green: 0.23, blue: 0.24)),
            alignment: .top
        )
    }
}

struct CornerTextButton: View {
    let title: String
    let icon: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .medium))
                Text(title)
                    .font(.system(size: 13, weight: .regular))
                    .lineLimit(1)
            }
            .foregroundColor(Color(red: 0.77, green: 0.76, blue: 0.7))
            .padding(.horizontal, 10)
            .frame(minHeight: 32)
            .background(Color(red: 0.09, green: 0.1, blue: 0.1).opacity(0.72))
            .overlay(
                Rectangle()
                    .stroke(Color.white.opacity(0.16), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}

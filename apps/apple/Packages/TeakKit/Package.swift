// swift-tools-version: 6.2
import PackageDescription

let strict: [SwiftSetting] = [
    .enableUpcomingFeature("ExistentialAny"),
]

let package = Package(
    name: "TeakKit",
    defaultLocalization: "en",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [
        .library(name: "TeakCore", targets: ["TeakCore"]),
        .library(name: "TeakUI", targets: ["TeakUI"]),
    ],
    targets: [
        .target(
            name: "TeakCore",
            resources: [.process("Resources")],
            swiftSettings: strict
        ),
        .target(
            name: "TeakUI",
            dependencies: ["TeakCore"],
            resources: [.process("Resources")],
            swiftSettings: strict
        ),
        .testTarget(
            name: "TeakCoreTests",
            dependencies: ["TeakCore"],
            swiftSettings: strict
        ),
    ]
)

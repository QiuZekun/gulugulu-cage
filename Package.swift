// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "GuluguluCage",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "GuluguluCore",
            targets: ["GuluguluCore"]
        ),
        .executable(
            name: "GuluguluSpikeApp",
            targets: ["GuluguluSpikeApp"]
        )
    ],
    targets: [
        .target(
            name: "GuluguluCore",
            linkerSettings: [
                .linkedFramework("Carbon"),
                .linkedFramework("Virtualization")
            ]
        ),
        .executableTarget(
            name: "GuluguluSpikeApp",
            dependencies: ["GuluguluCore"],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("Virtualization")
            ]
        )
    ]
)

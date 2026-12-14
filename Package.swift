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
        ),
        .executable(
            name: "gulugulu-engine-host",
            targets: ["GuluguluEngineHost"]
        )
    ],
    targets: [
        .target(
            name: "GuluguluCore",
            linkerSettings: [
                .linkedFramework("Virtualization")
            ]
        ),
        .executableTarget(
            name: "GuluguluSpikeApp",
            dependencies: ["GuluguluCore"],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("Virtualization")
            ]
        ),
        .executableTarget(
            name: "GuluguluEngineHost",
            dependencies: ["GuluguluCore"],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("Virtualization")
            ]
        )
    ]
)

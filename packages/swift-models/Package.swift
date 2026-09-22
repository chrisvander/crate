// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "CrateModels",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.library(name: "CrateModels", targets: ["CrateModels"])],
    dependencies: [
        .package(url: "https://github.com/nnabeyang/swift-atproto", revision: "89285291f357e96a3449ac2ef9b2f18ca7979827")
    ],
    targets: [
        .target(name: "CrateModels", dependencies: [.product(name: "SwiftAtproto", package: "swift-atproto")]),
        .testTarget(name: "CrateModelsTests", dependencies: ["CrateModels"], resources: [.copy("Fixtures")])
    ]
)

import Foundation

@main
enum Track {
    static func main() throws {
        for file in CommandLine.arguments.dropFirst() {
            let url = URL(fileURLWithPath: file)
            let (good,total) = try BodyTake.extract(url) { _ in }
            print("\(url.lastPathComponent)   \(good) / \(total) full-body frames")
        }
    }
}

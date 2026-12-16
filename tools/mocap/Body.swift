import AVFoundation
import Vision

struct BodyTake: Encodable {
    struct Frame: Encodable {
        let t: Double
        let joints: [String: [Float]]
        // Normalized to the video, lower-left origin. Preserve travel (especially jumps) separately.
        let image: [String: [Double]]
    }
    let space = "Vision, hip-relative metres, unmirrored"
    let duration: Double
    var frames: [Frame] = []

    static let names: [(String, VNHumanBodyPose3DObservation.JointName)] = [
        ("hips", .root), ("spine", .spine), ("chest", .centerShoulder),
        ("head", .centerHead), ("crown", .topHead),
        ("leftShoulder", .leftShoulder), ("leftElbow", .leftElbow), ("leftWrist", .leftWrist),
        ("rightShoulder", .rightShoulder), ("rightElbow", .rightElbow), ("rightWrist", .rightWrist),
        ("leftHip", .leftHip), ("leftKnee", .leftKnee), ("leftAnkle", .leftAnkle),
        ("rightHip", .rightHip), ("rightKnee", .rightKnee), ("rightAnkle", .rightAnkle)
    ]

    // Decode after capture. Vision inference must never block the camera or dictate movie FPS.
    static func extract(_ url: URL, progress: @escaping (Int) -> Void) throws -> (Int, Int) {
        let asset = AVURLAsset(url: url)
        guard let track = asset.tracks(withMediaType: .video).first else { throw Failure("No video track") }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
        ])
        output.alwaysCopiesSampleData = false
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? Failure("Cannot open movie") }
        let matrix = track.preferredTransform
        let orientation: CGImagePropertyOrientation = matrix.b > 0.5 ? .right : matrix.b < -0.5 ? .left : matrix.a < -0.5 ? .down : .up
        let request = VNDetectHumanBodyPose3DRequest()
        let sequence = VNSequenceRequestHandler()
        var take = BodyTake(duration: asset.duration.seconds)
        var good = 0
        while let sample = output.copyNextSampleBuffer() {
            try autoreleasepool {
                let time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
                try sequence.perform([request], on: sample, orientation: orientation)
                var joints: [String: [Float]] = [:]
                var image: [String: [Double]] = [:]
                if let pose = request.results?.first {
                    for (name, joint) in names {
                        if let v = try? pose.recognizedPoint(joint).position.columns.3,
                           v.x.isFinite && v.y.isFinite && v.z.isFinite {
                            joints[name] = [v.x, v.y, v.z]
                        }
                        if let p = try? pose.pointInImage(joint), p.x.isFinite && p.y.isFinite {
                            image[name] = [Double(p.x), Double(p.y)]
                        }
                    }
                }
                if joints.count == names.count { good += 1 }
                take.frames.append(Frame(t: time, joints: joints, image: image))
                if take.frames.count % 8 == 0 { progress(Int(100 * time / max(0.01, take.duration))) }
            }
        }
        guard reader.status == .completed else { throw reader.error ?? Failure("Could not finish reading") }
        let dest = url.deletingPathExtension().appendingPathExtension("body.json")
        try JSONEncoder().encode(take).write(to: dest, options: [.withoutOverwriting])
        return (good, take.frames.count)
    }
}
struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

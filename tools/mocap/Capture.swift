import AppKit
import AVFoundation

// Local-only capture. The preview is mirrored, the saved video and anatomical sides are not.
final class Recorder: NSObject, NSApplicationDelegate, AVCaptureFileOutputRecordingDelegate, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 696),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    let session = AVCaptureSession()
    let queue = DispatchQueue(label: "Auburn.capture")
    let movie = AVCaptureMovieFileOutput()
    let folder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Movies/Auburn Motion")
    let primary = NSButton()
    let secondary = NSButton()
    let stage = NSView(frame: NSRect(x: 0, y: 98, width: 960, height: 540))
    let title = NSTextField(labelWithString: "")
    let tip = NSTextField(labelWithString: "")
    let clock = NSTextField(labelWithString: "")
    let sound = NSProgressIndicator()
    let large = NSTextField(labelWithString: "")
    var preview: AVCaptureVideoPreviewLayer?
    var timer: Timer?
    var until = 0.0
    var monitorUntil = 0.0
    var current: URL?
    var closeAfter = false
    var now: Double { ProcessInfo.processInfo.systemUptime }
    enum Phase { case loading, ready, countdown, starting, recording, saving, finished, failed }
    var phase = Phase.loading
    let mint = NSColor(srgbRed: 0.43, green: 0.92, blue: 0.78, alpha: 1)
    func label(_ l: NSTextField, _ frame: NSRect, _ size: CGFloat, _ weight: NSFont.Weight = .regular) {
        l.frame = frame
        l.font = .systemFont(ofSize: size, weight: weight)
        l.textColor = .white
        window.contentView!.addSubview(l)
    }
    func state(_ p: Phase, _ status: String, _ action: String, _ help: String) {
        phase = p
        title.stringValue = status
        title.textColor = p == .recording || p == .failed ? .systemRed : mint
        primary.title = action
        primary.isEnabled = [.ready,.countdown,.recording,.finished,.failed].contains(p)
        secondary.title = p == .finished ? "Show file" : "Close"
        secondary.isEnabled = ![.starting,.saving,.recording].contains(p)
        tip.stringValue = help
        large.stringValue = ""
        if p == .ready { monitorUntil = now + 300 }
    }
    func applicationDidFinishLaunching(_ note: Notification) {
        window.title = "Auburn Motion"
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(srgbRed: 0.065, green: 0.08, blue: 0.108, alpha: 1)
        let root = window.contentView!
        stage.wantsLayer = true
        stage.layer?.backgroundColor = NSColor.black.cgColor
        root.addSubview(stage)
        label(title, NSMakeRect(24,653,535,30),21,.semibold)
        label(tip, NSMakeRect(24,52,650,29),16,.medium)
        let detail = NSTextField(labelWithString:"MACBOOK AIR     /     MIC")
        label(detail,NSMakeRect(24,17,160,22),12,.semibold)
        detail.textColor = .secondaryLabelColor
        sound.frame = NSMakeRect(183,18,132,18)
        sound.isIndeterminate = false
        sound.maxValue = 60
        root.addSubview(sound)
        let save = NSTextField(labelWithString:"Local only    ·    Movies / Auburn Motion")
        label(save,NSMakeRect(342,16,310,22),13)
        save.textColor = .secondaryLabelColor
        label(clock,NSMakeRect(560,651,375,34),24,.medium)
        clock.font = .monospacedDigitSystemFont(ofSize: 24, weight:.medium)
        clock.alignment = .right
        label(large,NSMakeRect(0,282,960,194),150,.heavy)
        large.alignment = .center
        large.textColor = mint
        for (b,x,w) in [(secondary,656,104),(primary,766,176)] {
            b.frame = NSMakeRect(CGFloat(x),25,CGFloat(w),46)
            b.bezelStyle = .rounded
            b.controlSize = .large
            b.target = self
            b.action = b == primary ? #selector(next) : #selector(other)
            root.addSubview(b)
        }
        primary.keyEquivalent = " "
        secondary.keyEquivalent = "\u{1b}"
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        timer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats:true) { [weak self] _ in self?.tick() }
        prepare()
    }
    func prepare() {
        state(.loading,"Camera and microphone","Please wait","Allow camera and microphone access to set up your preview.")
        clock.stringValue = "00:00"
        AVCaptureDevice.requestAccess(for: .video) { video in
            guard video else { return self.fail("Allow camera access in System Settings > Privacy & Security > Camera.") }
            AVCaptureDevice.requestAccess(for:.audio) { mic in
                guard mic else { return self.fail("Allow access in System Settings > Privacy & Security > Microphone.") }
                self.queue.async {
                    do { try self.startPreview() }
                    catch { self.fail(error.localizedDescription) }
                }
            }
        }
    }
    func fail(_ reason: String) {
        DispatchQueue.main.async {
            self.shutdown()
            self.state(.failed,"Capture paused","Retry",reason)
            self.tip.toolTip = reason
        }
    }
    func startPreview() throws {
        guard let cam = AVCaptureDevice.default(.builtInWideAngleCamera,for:.video,position:.unspecified),
              let mic = AVCaptureDevice.default(for:.audio) else { return fail("Connect the MacBook camera and an audio input, then retry.") }
        session.beginConfiguration()
        for i in session.inputs { session.removeInput(i) }
        for o in session.outputs { session.removeOutput(o) }
        do {
            for device in [cam,mic] {
                let input = try AVCaptureDeviceInput(device:device)
                guard session.canAddInput(input) else { session.commitConfiguration(); return fail("Could not open \(device.localizedName).") }
                session.addInput(input)
            }
        } catch { session.commitConfiguration(); throw error }
        if session.canSetSessionPreset(.hd1920x1080) { session.sessionPreset = .hd1920x1080 }
        else if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
        guard session.canAddOutput(movie) else { session.commitConfiguration(); return fail("Cannot create a movie output.") }
        session.addOutput(movie)
        movie.maxRecordedDuration = CMTime(seconds:1200,preferredTimescale:600)
        movie.minFreeDiskSpaceLimit = 1_500_000_000
        if let link = movie.connection(with:.video), link.isVideoMirroringSupported {
            link.automaticallyAdjustsVideoMirroring = false
            link.isVideoMirrored = false
        }
        session.commitConfiguration()
        session.startRunning()
        guard session.isRunning, movie.connection(with:.audio) != nil, movie.connection(with:.video) != nil else { return fail("Check access to both the camera and microphone, then retry.") }
        DispatchQueue.main.async {
            let layer = AVCaptureVideoPreviewLayer(session:self.session)
            layer.frame = self.stage.bounds
            layer.videoGravity = .resizeAspect
            if let link = layer.connection, link.isVideoMirroringSupported {
                link.automaticallyAdjustsVideoMirroring = false
                link.isVideoMirrored = true
            }
            self.stage.layer!.addSublayer(layer)
            self.preview = layer
            self.sound.toolTip = mic.localizedName
            self.state(.ready,"Preview   /   Camera and mic on","Record    ␣","Fit head to feet in view. Press Space for a 7-second countdown. Limit 20 min.")
        }
    }
    func shutdown() {
        preview?.removeFromSuperlayer()
        preview = nil
        queue.async { if self.session.isRunning { self.session.stopRunning() } }
        sound.doubleValue = 0
    }
    func tick() {
        if [.recording,.ready,.countdown].contains(phase), let ch = movie.connection(with:.audio)?.audioChannels.first {
            sound.doubleValue = max(0,Double(ch.averagePowerLevel)+60)
        }
        if phase == .ready && now >= monitorUntil {
            shutdown()
            state(.failed,"Preview timed out","Restart preview","The camera and microphone are off.")
        }
        if phase == .countdown {
            let n = Int(ceil(until-now))
            if n > 0 { large.stringValue = "\(n)" }
            else { startTake() }
        }
        if phase == .recording {
            let elapsed = movie.recordedDuration.seconds
            if elapsed.isFinite {
                let t = max(0,Int(elapsed))
                clock.stringValue = String(format:"%02d:%02d   /   20:00",t/60,t%60)
            }
        }
    }
    @objc func next() {
        switch phase {
        case .ready:
            until = now+7
            state(.countdown,"Get into position","Cancel","Keep your hands and feet in frame. Wait for the red recording indicator.")
        case .countdown: state(.ready,"Preview   /   Camera and mic on","Record    ␣","Press Space when ready. The camera records for up to 20 minutes.")
        case .recording:
            state(.saving,"Saving recording","Saving…","Keep the window open until the movie is saved.")
            movie.stopRecording()
        case .finished, .failed: prepare()
        default: break
        }
    }
    @objc func other() {
        if phase == .finished, let url = current { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        else { window.performClose(nil) }
    }
    func startTake() {
        do {
            try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
            let format = DateFormatter()
            format.dateFormat = "yyyy-MM-dd_HH-mm-ss"
            let file = folder.appendingPathComponent("Session_\(format.string(from:Date()))_\(UUID().uuidString.prefix(5)).mov")
            current = file
            state(.starting,"Starting…","Please wait","Wait for the red recording indicator.")
            movie.startRecording(to:file,recordingDelegate:self)
        } catch { fail(error.localizedDescription) }
    }
    func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL:URL, from connections:[AVCaptureConnection]) {
        DispatchQueue.main.async {
            self.state(.recording,"●   RECORDING    /    Video + mic","Stop & save    ␣","Name each move, pause one second, then perform it. Press Space to finish.")
            self.clock.textColor = .systemRed
            if self.closeAfter { self.next() }
        }
    }
    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo fileURL:URL, from connections:[AVCaptureConnection], error: Error?) {
        DispatchQueue.main.async {
            self.clock.textColor = .white
            if let e = error as NSError?, (e.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool) != true {
                self.fail(e.localizedDescription)
                return
            }
            self.shutdown()
            self.state(.finished,"Session saved   /   Camera and mic off","New session",fileURL.lastPathComponent)
            if self.closeAfter { self.window.close() }
        }
    }
    func windowShouldClose(_ sender:NSWindow) -> Bool {
        if [.starting,.recording,.saving].contains(phase) {
            closeAfter = true
            if phase == .recording { next() }
            return false
        }
        return true
    }
    func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
        windowShouldClose(window) ? .terminateNow : .terminateCancel
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let recorder = Recorder()
app.setActivationPolicy(.regular)
app.delegate = recorder
app.run()

import Foundation
import AVFoundation
import Speech

let st = SpeechTranscriber(locale: Locale(identifier:"en_US"), preset:.timeIndexedProgressiveTranscription)
let analyzer = SpeechAnalyzer(modules:[st])
guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith:[st]),
      fmt.sampleRate == 16000, fmt.channelCount == 1, fmt.commonFormat == .pcmFormatInt16 else {
    print("Expected 16 kHz mono int16"); exit(2)
}
let (sequence,continuation) = AsyncStream<AnalyzerInput>.makeStream()
let context=AnalysisContext()
context.contextualStrings[.general]=["customer service","verification","application status","reference number","tracking number","refund","billing","appointment","technical support"]
try? await analyzer.setContext(context)
try await analyzer.prepareToAnalyze(in:fmt)
let start=ProcessInfo.processInfo.systemUptime
let listener=Task {
    var i=0, last = -1.0
    for try await r in st.results {
        let t=ProcessInfo.processInfo.systemUptime-start
        if r.isFinal || t-last >= 0.8 {
            let firstWord = r.text.runs.compactMap { $0.audioTimeRange?.start.seconds }.first
            let offset = firstWord ?? r.range.start.seconds
            let words = String(r.text.characters).split(whereSeparator: { $0.isNewline }).joined(separator: " ")
            print(String(format:"%.3fs",offset.isFinite ? max(0,offset) : 0),r.isFinal ? "final":"live",words)
            fflush(stdout)
            last=t
        }
        i+=1
    }
    print("Speech updates:",i)
    return i
}
try await analyzer.start(inputSequence:sequence)
let reader=Task.detached {
    var samples=0
    var tail=Data()
    while true {
        let data=FileHandle.standardInput.availableData
        if data.isEmpty {break}
        tail.append(data)
        let size=tail.count & ~1
        if size==0 {continue}
        let buffer=AVAudioPCMBuffer(pcmFormat:fmt,frameCapacity:AVAudioFrameCount(size/2))!
        buffer.frameLength=buffer.frameCapacity
        _=tail.withUnsafeBytes{ ptr in memcpy(buffer.int16ChannelData![0],ptr.baseAddress!,size) }
        if samples==0 { print(String(format:"%.2fs first audio",ProcessInfo.processInfo.systemUptime-start));fflush(stdout) }
        samples+=size/2
        continuation.yield(AnalyzerInput(buffer:buffer))
        tail.removeFirst(size)
    }
    continuation.finish()
    return samples
}
let samples=await reader.value
if samples==0 {await analyzer.cancelAndFinishNow(); exit(3)}
try await analyzer.finalizeAndFinishThroughEndOfInput()
let count=try await listener.value
if count==0 {exit(4)}

import Foundation

public struct HTTPDownloadResult: Equatable {
    public let statusCode: Int
    public let headers: [String: String]
    public let bytesWritten: Int64

    public init(statusCode: Int, headers: [String: String] = [:], bytesWritten: Int64 = 0) {
        self.statusCode = statusCode
        self.headers = headers
        self.bytesWritten = bytesWritten
    }
}

public protocol AssetFileDownloader {
    func download(_ request: HTTPRequest, to destination: URL, resumeFrom: Int64,
                  progress: @escaping (Int64) -> Void) async throws -> HTTPDownloadResult
}

public final class URLSessionAssetFileDownloader: AssetFileDownloader {
    private let requestTimeout: TimeInterval
    private let resourceTimeout: TimeInterval

    public init(requestTimeout: TimeInterval = 30, resourceTimeout: TimeInterval = 600) {
        self.requestTimeout = requestTimeout
        self.resourceTimeout = resourceTimeout
    }

    public func download(_ request: HTTPRequest, to destination: URL, resumeFrom: Int64,
                         progress: @escaping (Int64) -> Void) async throws -> HTTPDownloadResult {
        var urlRequest = URLRequest(url: request.url)
        urlRequest.httpMethod = request.method
        urlRequest.timeoutInterval = requestTimeout
        for (key, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: key)
        }
        if let body = request.body {
            urlRequest.httpBody = body
        }

        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = requestTimeout
        configuration.timeoutIntervalForResource = resourceTimeout

        let delegate = FileDownloadDelegate(destination: destination,
                                            resumeFrom: resumeFrom,
                                            progress: progress)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        let task = session.dataTask(with: urlRequest)
        delegate.task = task
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<HTTPDownloadResult, Error>) in
                delegate.attach(continuation)
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }
}

private final class FileDownloadDelegate: NSObject, URLSessionDataDelegate {
    private let destination: URL
    private let resumeFrom: Int64
    private let progress: (Int64) -> Void

    var task: URLSessionDataTask?
    private var continuation: CheckedContinuation<HTTPDownloadResult, Error>?
    private var finished = false
    private var statusCode = 0
    private var headers: [String: String] = [:]
    private var handle: FileHandle?
    private var written: Int64 = 0
    private var writeError: Error?

    init(destination: URL, resumeFrom: Int64, progress: @escaping (Int64) -> Void) {
        self.destination = destination
        self.resumeFrom = resumeFrom
        self.progress = progress
    }

    func attach(_ continuation: CheckedContinuation<HTTPDownloadResult, Error>) {
        self.continuation = continuation
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            writeError = AssetError.invalidResponse
            completionHandler(.cancel)
            return
        }
        statusCode = http.statusCode
        var responseHeaders: [String: String] = [:]
        for (key, value) in http.allHeaderFields {
            if let key = key as? String {
                responseHeaders[key] = String(describing: value)
            }
        }
        headers = responseHeaders

        guard statusCode == 200 || statusCode == 206 else {
            completionHandler(.allow)
            return
        }

        do {
            try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            var append = false
            if statusCode == 206 {
                if let contentRange = header(named: "Content-Range"),
                   let start = Self.contentRangeStart(contentRange) {
                    if start == resumeFrom && resumeFrom > 0 &&
                        FileManager.default.fileExists(atPath: destination.path) {
                        append = true
                    } else if start == 0 {
                        append = false
                    } else {
                        throw AssetError.invalidResponse
                    }
                } else if resumeFrom > 0 && FileManager.default.fileExists(atPath: destination.path) {
                    append = true
                }
            }
            if append {
                let fileHandle = try FileHandle(forWritingTo: destination)
                written = Int64(try fileHandle.seekToEnd())
                handle = fileHandle
            } else {
                FileManager.default.createFile(atPath: destination.path, contents: nil)
                let fileHandle = try FileHandle(forWritingTo: destination)
                written = 0
                handle = fileHandle
            }
            completionHandler(.allow)
        } catch let error as AssetError {
            writeError = error
            completionHandler(.cancel)
        } catch {
            writeError = AssetError.cache(error.localizedDescription)
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let handle = handle else { return }
        do {
            try handle.write(contentsOf: data)
            written += Int64(data.count)
            progress(written)
        } catch {
            writeError = AssetError.cache(error.localizedDescription)
            task?.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let handle = handle {
            try? handle.close()
            self.handle = nil
        }
        guard !finished, let continuation = continuation else { return }
        finished = true
        self.continuation = nil

        if let writeError = writeError {
            continuation.resume(throwing: writeError)
            return
        }
        if let error = error {
            if (error as? URLError)?.code == .cancelled {
                continuation.resume(throwing: CancellationError())
            } else {
                continuation.resume(throwing: AssetError.network(error.localizedDescription))
            }
            return
        }
        if statusCode == 401 || statusCode == 403 {
            continuation.resume(throwing: AssetError.gateRequired)
            return
        }
        if statusCode != 200 && statusCode != 206 {
            continuation.resume(throwing: AssetError.http(status: statusCode, message: nil))
            return
        }
        continuation.resume(returning: HTTPDownloadResult(
            statusCode: statusCode,
            headers: headers,
            bytesWritten: written
        ))
    }

    private func header(named name: String) -> String? {
        if let direct = headers[name] { return direct }
        return headers.first(where: { $0.key.caseInsensitiveCompare(name) == .orderedSame })?.value
    }

    private static func contentRangeStart(_ value: String) -> Int64? {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        guard trimmed.lowercased().hasPrefix("bytes ") else { return nil }
        let range = trimmed.dropFirst(6)
        guard let first = range.split(separator: "-").first else { return nil }
        return Int64(String(first).trimmingCharacters(in: .whitespaces))
    }
}

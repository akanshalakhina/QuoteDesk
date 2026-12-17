import Foundation
import Security
import SwiftUI
import CoreImage.CIFilterBuiltins
import ImageIO
import UIKit

struct SignInReply: Decodable {
    let ok: Bool?
    let step: String?
}

struct Service: Decodable, Identifiable {
    let id: String
    let name: String
    let category: String?
    let unit: String?
    let fixedPrice: Double?
    let count: Int?
    let keywords: [String]?
}

struct RateCard: Decodable { let catalog: [Service] }

struct Dashboard: Decodable {
    struct Stats: Decodable {
        struct Totals: Decodable { let quoted, accepted, paid, pending: Double }
        struct Payments: Decodable { let toVerify: Int }
        let value: Totals
        let topServices: [Service]
        let staticWebsite: Service?
        let pending: Int
        let payments: Payments
    }
    struct Setup: Decodable {
        struct Company: Decodable { let name: String? }
        struct Notice: Decodable { let at, text: String }
        let company: Company
        let notices: [Notice]?
    }
    let stats: Stats
    let setup: Setup?
    let quotes: [Quote]
}

struct Pricing: Decodable, Equatable {
    struct Line: Decodable, Equatable {
        let description: String
        let qty, amount: Double
        let scopeNote: String?
    }
    let lines: [Line]
    let contingency, rush, discount, gstPercent: Double?
    let subtotal, gst, total: Double
}

struct Quote: Decodable, Identifiable {
    struct Client: Decodable, Equatable {
        let name: String
        let email, company, buyerGstin, billingAddress: String?
    }
    struct Estimate: Decodable, Equatable {
        let revision: Int
        let confirmedAt, dueAt: String?
    }
    struct Event: Decodable { let text, at: String }
    struct Receipt: Decodable { let amount: Double; let at: String? }
    struct Pending: Decodable { let id, status: String }
    let id, number, status: String
    let pricing: Pricing
    let client: Client
    let invoiceNumber, reason: String?
    let provisional: Estimate?
    let balance, paidAmount: Double?
    let payments: [Receipt]?
    let events: [Event]?
    let activePayment: Pending?
    var confirmed: Bool { provisional?.confirmedAt != nil && invoiceNumber == nil }
    var draft: Bool { status == "needs_review" || status == "ready" }
    var toReview: Bool { draft || confirmed || (activePayment != nil && activePayment?.status != "open") }
    var title: String {
        if confirmed { return "Scope confirmed" }
        if status == "ready" { return "Ready to send" }
        return status.replacingOccurrences(of: "_", with: " ").capitalized
    }
    var resource: String { "quotes/" + id }
}

struct LedgerPage: Decodable {
    struct Entry: Decodable {
        let quoteId, event, at: String
        let invoice, number, actor: String?
        let amount: Double?
    }
    let rows: [Entry]
    let total: Int
}

struct PaymentReply: Decodable { let qr: PaymentCode }
struct PaymentCode: Decodable {
    let id, status, ref, gateway, expiresAt: String
    let upi, upiId, image, milestone: String?
    let amount: Double
    var expiration: Date { timestamp(expiresAt) ?? .distantPast }
}

func money(_ amount: Double) -> String {
    let format = NumberFormatter()
    format.locale = Locale(identifier: "en_IN")
    format.numberStyle = .decimal
    format.minimumFractionDigits = 0
    format.maximumFractionDigits = 2
    format.groupingSize = 3
    format.secondaryGroupingSize = 2
    return "₹" + (format.string(from: NSNumber(value: amount)) ?? "—")
}

func timestamp(_ string: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: string) ?? ISO8601DateFormatter().date(from: string)
}

func dateLabel(_ value: String?) -> String {
    guard let value, let date = timestamp(value) else { return "" }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_IN")
    format.timeZone = TimeZone(identifier: "Asia/Kolkata")
    format.dateFormat = "d MMM yyyy · h:mm a"
    return format.string(from: date)
}

struct DeskError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    init(_ message: String, status: Int = 0) {
        self.status = status
        self.message = message
    }
}

private final class PairedTrust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let hostname: String
    let root: SecCertificate
    init(hostname: String, root: SecCertificate) {
        self.hostname = hostname
        self.root = root
    }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let peer = challenge.protectionSpace
        guard peer.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              peer.host == hostname, let trust = peer.serverTrust,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, hostname as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [root] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class OwnerLink {
    private struct Pairing: Decodable { let origin: String; let root: Data }
    private struct Message: Decodable { let error: String }
    private let origin: String
    private let session: URLSession
    init() throws {
        guard let path = Bundle.main.url(forResource: "link", withExtension: "json"),
              let pair = try? JSONDecoder().decode(Pairing.self, from: Data(contentsOf: path)),
              let site = URL(string: pair.origin), site.scheme == "https", let host = site.host,
              site.user == nil, site.password == nil, site.query == nil, site.fragment == nil,
              site.path.isEmpty, let root = SecCertificateCreateWithData(nil, pair.root as CFData) else {
            throw DeskError("This build isn't paired. Ask the owner to prepare the private link again.")
        }
        origin = pair.origin
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 32
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.httpShouldSetCookies = true
        config.httpCookieAcceptPolicy = .onlyFromMainDocumentDomain
        session = URLSession(configuration: config, delegate: PairedTrust(hostname: host, root: root), delegateQueue: nil)
    }
    deinit { session.invalidateAndCancel() }
    func cancel() { session.invalidateAndCancel() }

    func request<Response: Decodable>(_ path: String, body: Data? = nil) async throws -> Response {
        guard path.hasPrefix("/") == false, !path.contains(".."), let url = URL(string: origin + "/api/" + path) else {
            throw DeskError("Workspace path unavailable.")
        }
        var request = URLRequest(url: url)
        request.mainDocumentURL = url
        request.httpMethod = body == nil ? "GET" : "POST"
        request.setValue("quotedesk", forHTTPHeaderField: "X-Requested-With")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, data.count <= 12 * 1024 * 1024 else {
            throw DeskError("Workspace response unavailable. Check your records on the desktop.")
        }
        guard (200...299).contains(http.statusCode) else {
            let reply = try? JSONDecoder().decode(Message.self, from: data)
            throw DeskError(reply?.error ?? "Refresh the workspace and try again.", status: http.statusCode)
        }
        return try JSONDecoder().decode(Response.self, from: data)
    }
    func post<Response: Decodable>(_ path: String, _ payload: [String: Any] = [:]) async throws -> Response {
        let body = try JSONSerialization.data(withJSONObject: payload)
        return try await request(path, body: body)
    }

    static func render(_ code: PaymentCode) async throws -> UIImage {
        let invalid = DeskError("No verified image available. Reopen the invoice on your PC.")
        guard code.status == "open", code.expiration > Date(), code.amount > 0 else { throw invalid }
        if code.gateway == "upi" {
            guard let uri = code.upi, uri.hasPrefix("upi://pay?"), uri.utf8.count <= 1800,
                  let parts = URLComponents(string: uri), parts.fragment == nil, let fields = parts.queryItems,
                  let payee = code.upiId, !payee.isEmpty else { throw invalid }
            var pairs = [String: String]()
            for field in fields {
                guard ["pa", "pn", "am", "cu", "tr", "tn"].contains(field.name),
                      pairs[field.name] == nil, let value = field.value else { throw invalid }
                pairs[field.name] = value
            }
            let amount = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), code.amount)
            guard pairs["pa"] == payee, pairs["cu"] == "INR", pairs["tr"] == code.ref,
                  pairs["am"] == amount else { throw invalid }
            let filter = CIFilter.qrCodeGenerator()
            filter.message = Data(uri.utf8)
            filter.correctionLevel = "M"
            guard let output = filter.outputImage else { throw invalid }
            let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
            guard let cg = CIContext().createCGImage(scaled, from: scaled.extent) else { throw invalid }
            return UIImage(cgImage: cg)
        }
        guard code.gateway == "razorpay", let location = code.image, let url = URL(string: location),
              url.scheme == "https", url.user == nil, url.password == nil, (url.port ?? 443) == 443,
              let host = url.host?.lowercased(), ["rzp.io", "razorpay.com", "razorpaycdn.com"].contains(where: {
                  host == $0 || host.hasSuffix("." + $0)
              }) else { throw invalid }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 12
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        let reader = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { reader.invalidateAndCancel() }
        let (stream, response) = try await reader.bytes(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.mimeType?.hasPrefix("image/") == true else { throw invalid }
        var bytes = Data()
        for try await byte in stream {
            guard bytes.count < 1_048_576 else { throw invalid }
            bytes.append(byte)
        }
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int, let height = props[kCGImagePropertyPixelHeight] as? Int,
              (1...2048).contains(width), (1...2048).contains(height), let image = UIImage(data: bytes) else { throw invalid }
        return image
    }
}

@MainActor
final class Workspace: ObservableObject {
    @Published var signedIn = false
    @Published var needsCode = false
    @Published var busy = false
    @Published var error: String?
    @Published var dashboard: Dashboard?
    @Published var services = [Service]()
    @Published var ledger: LedgerPage?
    private(set) var link: OwnerLink?

    func execute(_ action: @escaping (OwnerLink) async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            if link == nil { link = try OwnerLink() }
            guard let link else { return }
            try await action(link)
        } catch is CancellationError {
            return
        } catch {
            report(error)
        }
    }
    func report(_ cause: Error) {
        if let problem = cause as? DeskError {
            if problem.status == 401 && signedIn { endSession(send: false) }
            error = problem.message
        } else if !Task.isCancelled {
            error = "Could not confirm the result. Check Tailscale and the desktop, then refresh before retrying a change."
        }
    }
    func authenticate(email: String, password: String, appCode: String, emailCode: String) async {
        await execute { link in
            let reply: SignInReply
            if self.needsCode {
                reply = try await link.post("auth/direct/email-otp", ["code": emailCode])
            } else {
                reply = try await link.post("auth/direct/login", ["email": email, "password": password, "appCode": appCode])
            }
            guard self.link === link else { return }
            self.needsCode = reply.step == "email-otp"
            if self.needsCode { return }
            guard reply.ok == true else { throw DeskError("Sign-in is incomplete.") }
            self.signedIn = true
            try await self.load(link)
        }
    }
    func load(_ link: OwnerLink) async throws {
        let dashboard: Dashboard = try await link.request("quotes?view=overview")
        let rates: RateCard = try await link.request("ratecard")
        guard self.link === link else { return }
        self.dashboard = dashboard
        services = rates.catalog
    }
    func refresh() async { await execute { try await self.load($0) } }
    func refreshLedger() async {
        await execute { link in
            let page: LedgerPage = try await link.request("admin/activity?view=transactions")
            guard self.link === link else { return }
            self.ledger = page
        }
    }
    func endSession(send: Bool = true) {
        let old = link
        link = nil
        dashboard = nil
        ledger = nil
        services = []
        needsCode = false
        signedIn = false
        error = nil
        if let old {
            Task {
                if send { let _: SignInReply? = try? await old.post("auth/logout") }
                old.cancel()
            }
        }
    }
}

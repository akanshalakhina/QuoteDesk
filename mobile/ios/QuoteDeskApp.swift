import SwiftUI
import UIKit

@main
struct QuoteDeskApp: App {
    @StateObject private var work = Workspace()
    @Environment(\.scenePhase) private var phase
    @State private var backgroundTime: Date?
    var body: some Scene {
        WindowGroup {
            ZStack {
                if work.signedIn { OwnerTabs() } else { SignInView() }
                if work.busy {
                    Color.black.opacity(0.09).ignoresSafeArea()
                    ProgressView().controlSize(.large).padding(22).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                }
                if phase != .active {
                    Color.desk.ignoresSafeArea()
                    Label("QuoteDesk", systemImage: "lock.fill").font(.title.bold()).foregroundStyle(.white)
                }
            }
            .environmentObject(work)
            .tint(.brand)
            .alert("QuoteDesk", isPresented: Binding(get: { work.error != nil }, set: { if !$0 { work.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(work.error ?? "") }
            .onChange(of: phase) { _, next in
                if next == .background { backgroundTime = Date() }
                if next == .active {
                    if let since = backgroundTime, Date().timeIntervalSince(since) >= 120 { work.endSession() }
                    backgroundTime = nil
                }
            }
        }
    }
}

extension Color {
    static let brand = Color(red: 0.14, green: 0.37, blue: 0.86)
    static let desk = Color(red: 0.06, green: 0.16, blue: 0.25)
}

struct SignInView: View {
    @EnvironmentObject private var work: Workspace
    @State private var email = ""
    @State private var secret = ""
    @State private var appCode = ""
    @State private var emailCode = ""
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 14) {
                        Image(systemName: "checkmark.circle.fill").font(.largeTitle).foregroundStyle(.mint)
                        VStack(alignment: .leading, spacing: 5) {
                            Text("QuoteDesk").font(.title2.bold())
                            Text("Private owner workspace").font(.subheadline)
                        }
                    }
                    .foregroundStyle(.white).padding(.vertical, 15)
                }.listRowBackground(Color.desk)
                if work.needsCode {
                    Section("Check your email") {
                        TextField("Email verification code", text: $emailCode).keyboardType(.numberPad).textContentType(.oneTimeCode)
                    }
                } else {
                    Section("Administrator") {
                        TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        SecureField("Password", text: $secret).textContentType(.password)
                        TextField("Authenticator code, if enabled", text: $appCode).keyboardType(.numberPad)
                    }
                }
                Section {
                    Button(work.needsCode ? "Verify email code" : "Sign in") {
                        let pass = secret
                        let app = appCode
                        let code = emailCode
                        secret = ""
                        appCode = ""
                        emailCode = ""
                        Task { await work.authenticate(email: email, password: pass, appCode: app, emailCode: code) }
                    }
                    .disabled(work.busy || (work.needsCode ? emailCode.count != 6 : email.isEmpty || secret.isEmpty))
                    if work.needsCode { Button("Back to sign in") { work.endSession(send: false) } }
                } footer: {
                    Text("Connect this iPhone and the PC with the same Tailscale account. This private preview uses your saved records.")
                }
            }.navigationTitle(work.needsCode ? "Verification" : "Welcome back")
        }
    }
}

private enum RecordsFilter: String, CaseIterable, Identifiable {
    case all = "All", review = "Review", sent = "Sent", invoices = "Invoices", due = "Unpaid", received = "Receipts"
    var id: String { rawValue }
    func includes(_ q: Quote) -> Bool {
        switch self {
        case .all: return true
        case .review: return q.toReview
        case .sent: return q.status == "sent"
        case .invoices: return q.invoiceNumber != nil
        case .due: return (q.balance ?? 0) > 0
        case .received: return (q.paidAmount ?? 0) > 0
        }
    }
}

struct OwnerTabs: View {
    @EnvironmentObject private var work: Workspace
    @State private var tab = 0
    @State private var selection: Service?
    @State private var filter: RecordsFilter = .all
    @State private var search = ""
    @State private var showEditor = false
    @State private var selected: Quote?
    private func open(_ category: RecordsFilter) {
        search = ""
        filter = category
        tab = 1
    }
    private func edit(_ item: Service?) {
        selection = item
        showEditor = true
    }
    private var records: [Quote] {
        (work.dashboard?.quotes ?? []).filter { q in
            let labels = [q.client.name, q.client.company ?? "", q.number, q.invoiceNumber ?? ""]
            return filter.includes(q) && (search.isEmpty || labels.joined(separator: " ").localizedCaseInsensitiveContains(search))
        }
    }
    @ViewBuilder private func record(_ q: Quote) -> some View {
        Button { selected = q } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(q.client.name).font(.headline)
                    Spacer()
                    Text(money(q.pricing.total)).fontWeight(.semibold).monospacedDigit()
                }
                HStack {
                    Text(q.number).foregroundStyle(.secondary)
                    Spacer()
                    Text(q.title).foregroundStyle(q.toReview ? Color.orange : Color.brand)
                }.font(.subheadline)
                if let number = q.invoiceNumber {
                    Text("\(number)  ·  Due \(money(q.balance ?? 0))").font(.caption).foregroundStyle(.secondary)
                }
            }.padding(.vertical, 5).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
    private func tile(_ title: String, _ number: Double, _ icon: String, _ color: Color, _ category: RecordsFilter) -> some View {
        Button { open(category) } label: {
            VStack(alignment: .leading, spacing: 9) {
                Image(systemName: icon).font(.headline).foregroundStyle(color)
                Text(money(number)).font(.title3.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.56)
                Text(title).font(.subheadline)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(14)
            .background(color.opacity(0.105), in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain)
    }
    private func quick(_ row: Service, caption: String) -> some View {
        Button { edit(row) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 5) {
                    Text(row.name).foregroundStyle(.primary).fontWeight(.medium)
                    Text(caption).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "plus.circle.fill").foregroundStyle(Color.brand).font(.title2)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
    private var summary: some View {
        List {
            if let info = work.dashboard {
                let stats = info.stats
                let value = stats.value
                Section {
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        tile("Total quoted", value.quoted, "doc.text", .green, .all)
                        tile("Invoiced", value.accepted, "receipt", .teal, .invoices)
                        tile("Received", value.paid, "arrow.up.right", .blue, .received)
                        tile("Outstanding", value.pending, "clock", .orange, .due)
                    }.listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                } header: { Text(info.setup?.company.name ?? "Your business") }
                Section {
                    Button { edit(nil) } label: {
                        Label("New quote", systemImage: "plus").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 5)
                    }.foregroundStyle(.white).listRowBackground(Color.brand)
                    Button { open(.review) } label: {
                        LabeledContent("Review desk", value: "\(stats.pending) drafts · \(stats.payments.toVerify) payments")
                    }
                    ForEach(info.setup?.notices ?? [], id: \.at) { notice in
                        VStack(alignment: .leading) {
                            Text(notice.text).font(.subheadline.weight(.medium))
                            Text(dateLabel(notice.at)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                if stats.staticWebsite != nil || !stats.topServices.isEmpty {
                    Section("Quick add · last 30 days") {
                        if let website = stats.staticWebsite {
                            quick(website, caption: "Saved package · " + money(website.fixedPrice ?? 0))
                        }
                        ForEach(stats.topServices.filter { $0.id != stats.staticWebsite?.id }) { item in
                            quick(item, caption: "\(item.count ?? 0) invoices")
                        }
                    }
                }
                Section("Recent quotes") {
                    ForEach(info.quotes.prefix(5)) { q in record(q) }
                    if info.quotes.isEmpty { Text("Your first saved quote will appear here.").foregroundStyle(.secondary) }
                    Button("View all quotes") { open(.all) }
                }
            } else {
                Button("Reload the workspace") { Task { await work.refresh() } }
            }
            Button("Sign out on this phone", role: .destructive) { work.endSession() }
        }
        .navigationTitle("Overview").refreshable { await work.refresh() }
        .toolbar { Button("Sync", systemImage: "arrow.clockwise") { Task { await work.refresh() } } }
    }
    private var quoteList: some View {
        List {
            Picker("Show", selection: $filter) {
                ForEach(RecordsFilter.allCases) { item in Text(item.rawValue).tag(item) }
            }
            ForEach(records) { q in record(q) }
            if records.isEmpty { Text("No matching records.").foregroundStyle(.secondary) }
        }.navigationTitle("Quotes").searchable(text: $search, prompt: "Buyer, quote or invoice")
        .refreshable { await work.refresh() }
        .toolbar { Button("New quote", systemImage: "plus") { edit(nil) } }
    }
    private var ledger: some View {
        List {
            if let ledger = work.ledger {
                Section("Latest \(ledger.rows.count) of \(ledger.total) · India time") {
                    ForEach(ledger.rows.indices, id: \.self) { index in
                        let row = ledger.rows[index]
                        Button {
                            Task { await work.execute { link in
                                let q: Quote = try await link.request("quotes/" + row.quoteId)
                                selected = q
                            } }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                LabeledContent(row.event.replacingOccurrences(of: "-", with: " ").capitalized,
                                               value: money(row.amount ?? 0)).font(.headline)
                                Text(row.invoice ?? row.number ?? "").foregroundStyle(Color.brand)
                                Text(dateLabel(row.at) + " · " + (row.actor ?? "")).font(.caption).foregroundStyle(.secondary)
                            }
                        }.buttonStyle(.plain)
                    }
                }
            }
            Button("Reload ledger") { Task { await work.refreshLedger() } }
        }.navigationTitle("Ledger").refreshable { await work.refreshLedger() }
    }
    var body: some View {
        TabView(selection: $tab) {
            NavigationStack { summary }.tabItem { Label("Overview", systemImage: "square.grid.2x2") }.tag(0)
            NavigationStack { quoteList }.tabItem { Label("Quotes", systemImage: "doc.text") }.tag(1)
            NavigationStack { ledger }.tabItem { Label("Ledger", systemImage: "list.bullet.rectangle") }.tag(2)
        }
        .onChange(of: tab) { _, next in
            if next == 2 { Task { await work.refreshLedger() } }
        }
        .fullScreenCover(isPresented: $showEditor, onDismiss: reload) {
            EditorView(seed: selection).environmentObject(work)
        }
        .fullScreenCover(item: $selected, onDismiss: reload) { item in
            NavigationStack { QuoteView(quote: item) }.environmentObject(work)
        }
    }
    private func reload() {
        Task {
            await work.refresh()
            if tab == 2 { await work.refreshLedger() }
        }
    }
}

struct Breakdown: View {
    let cost: Pricing
    var body: some View {
        Section("Price breakdown") {
            ForEach(cost.lines.indices, id: \.self) { i in
                let line = cost.lines[i]
                VStack(alignment: .leading) {
                    LabeledContent("\(Int(line.qty)) × \(line.description)", value: money(line.amount))
                    if let note = line.scopeNote, !note.isEmpty { Text(note).font(.footnote).foregroundStyle(.secondary) }
                }
            }
            if let buffer = cost.contingency, buffer > 0 { LabeledContent("Buffer", value: money(buffer)) }
            if let rush = cost.rush, rush > 0 { LabeledContent("Rush", value: money(rush)) }
            if let discount = cost.discount, discount > 0 { LabeledContent("Discount", value: "−" + money(discount)) }
            LabeledContent("Subtotal", value: money(cost.subtotal))
            LabeledContent("GST", value: money(cost.gst))
            LabeledContent("Total incl. GST", value: money(cost.total)).font(.title3.bold())
        }
    }
}

struct ModalFeedback: ViewModifier {
    @EnvironmentObject private var work: Workspace
    func body(content: Content) -> some View {
        content.disabled(work.busy)
            .overlay { if work.busy { ProgressView().controlSize(.large).padding().background(.regularMaterial, in: Capsule()) } }
            .alert("QuoteDesk", isPresented: Binding(get: { work.error != nil }, set: { if !$0 { work.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(work.error ?? "") }
    }
}


private struct Pick: Identifiable {
    let id: String
    var name: String
    var unit: String
    var units = 1
    var price = ""
    let manual: Bool
    init(service: Service? = nil) {
        id = service?.id ?? ("custom_" + String(UUID().uuidString.prefix(8)))
        name = service?.name ?? ""
        unit = service?.unit ?? "item"
        manual = service == nil
    }
    var payload: [String: Any] {
        var dictionary: [String: Any] = ["id": id, "qty": units]
        if let amount = Int(price) { dictionary["unitPrice"] = amount }
        if manual {
            dictionary["description"] = name
            dictionary["unit"] = unit
        }
        return dictionary
    }
}

private struct EditPick: View {
    @Environment(\.dismiss) private var dismiss
    @State var item: Pick
    var done: (Pick) -> Void
    private var valid: Bool {
        guard !item.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        if !item.manual && item.price.isEmpty { return true }
        guard let rate = Int(item.price), rate > 0, rate <= 100_000_000 / item.units else { return false }
        return true
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Service name", text: $item.name).disabled(!item.manual)
                    TextField("Unit (item, page…)", text: $item.unit).disabled(!item.manual)
                    TextField(item.manual ? "Unit price in ₹" : "Price in ₹ · blank uses rate card", text: $item.price)
                        .keyboardType(.numberPad)
                    Stepper("Quantity  ·  \(item.units)", value: $item.units, in: 1...1000)
                    if let rate = Double(item.price), valid {
                        LabeledContent("Base amount", value: money(rate * Double(item.units)))
                    }
                } footer: { Text("Use a whole rupee unit price. Only this quote changes, not your rate card.") }
            }
            .navigationTitle("Item details").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") { done(item); dismiss() }.disabled(!valid)
                }
            }
        }.presentationDetents([.medium, .large])
    }
}

private struct ServicePicker: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var work: Workspace
    @State private var search = ""
    let add: (Service) -> Void
    private var filtered: [Service] {
        work.services.filter { item in
            let words = [item.name, item.id, item.category ?? ""] + (item.keywords ?? [])
            return search.isEmpty || words.joined(separator: " ").localizedCaseInsensitiveContains(search)
        }
    }
    var body: some View {
        NavigationStack {
            List(filtered) { item in
                Button { add(item); dismiss() } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(item.name).font(.headline).foregroundStyle(.primary)
                            if let cost = item.fixedPrice, cost > 0 {
                                Text(money(cost) + " / " + (item.unit ?? "unit")).foregroundStyle(Color.brand)
                            } else {
                                Text((item.category ?? "Service") + " · Rate card").foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Image(systemName: "plus.circle.fill").foregroundStyle(Color.brand)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
            }.searchable(text: $search, prompt: "Service, category or keyword")
            .navigationTitle("Service catalogue")
            .toolbar { Button("Close") { dismiss() } }
        }
    }
}

struct EditorView: View {
    @EnvironmentObject private var work: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var picks = [Pick]()
    @State private var catalog = false
    @State private var item: Pick?
    @State private var name = ""
    @State private var email = ""
    @State private var company = ""
    @State private var address = ""
    @State private var gstin = ""
    @State private var tier = "medium"
    @State private var rush = false
    @State private var estimate = false
    @State private var discount = "none"
    @State private var amount = ""
    @State private var discard = false
    @State private var preview: Pricing?
    @State private var snapshot: Data?
    @State private var saved: Quote?
    @State private var initialized = false
    let seed: Service?
    private func add(_ service: Service) {
        if let i = picks.firstIndex(where: { $0.id == service.id }) {
            picks[i].units = min(1000, picks[i].units + 1)
        } else { picks.append(Pick(service: service)) }
    }
    private var services: some View {
        Section("Services") {
            ForEach($picks) { $pick in
                VStack(alignment: .leading, spacing: 6) {
                    Text(pick.name).font(.headline)
                    Stepper("Quantity · \(pick.units)", value: $pick.units, in: 1...1000)
                    Button(pick.price.isEmpty ? "Rate card · edit price" : "₹\(pick.price) / \(pick.unit) · edit") {
                        item = pick
                    }.buttonStyle(.borderless)
                }.padding(.vertical, 4)
            }.onDelete { indices in picks.remove(atOffsets: indices) }
            Button { catalog = true } label: { Label("Find saved services", systemImage: "magnifyingglass") }
            Button { item = Pick() } label: { Label("Add custom item", systemImage: "plus.circle") }
            if !picks.isEmpty { Text("Swipe a service to remove it.").font(.footnote).foregroundStyle(.secondary) }
        }
    }
    private var customer: some View {
        Section("Bill to") {
            TextField("Client name", text: $name)
            TextField("Email · required to send", text: $email).keyboardType(.emailAddress)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            TextField("Company · optional", text: $company)
            TextField("Billing address", text: $address, axis: .vertical)
            TextField("GSTIN · if registered", text: $gstin).textInputAutocapitalization(.characters).autocorrectionDisabled()
        }
    }
    private var terms: some View {
        Section {
            Picker("Complexity", selection: $tier) {
                Text("Low").tag("low")
                Text("Medium").tag("medium")
                Text("High").tag("high")
            }
            Toggle("Rush delivery", isOn: $rush)
            Picker("Discount", selection: $discount) {
                Text("No discount").tag("none")
                Text("Percentage").tag("percent")
                Text("Fixed amount").tag("fixed")
                Text("Returning client").tag("returning")
            }.onChange(of: discount) { _, _ in amount = "" }
            if discount == "percent" || discount == "fixed" {
                TextField(discount == "fixed" ? "Rupees off before GST" : "Percent off before GST", text: $amount)
                    .keyboardType(.decimalPad)
            }
            Toggle("Working estimate · 48h", isOn: $estimate)
        } header: { Text("Terms & discount") } footer: {
            Text(estimate ? "Scope confirmation starts the 48-hour target. The owner finalises; a change requires fresh approval." : "Client acceptance can issue the invoice. This draft will not be sent automatically.")
        }
    }
    private func price() async {
        var payload: [String: Any] = [
            "name": name, "company": company, "email": email, "billingAddress": address, "buyerGstin": gstin,
            "mode": "catalog", "source": "manual", "complexity": tier, "urgency": rush ? "rush" : "normal",
            "returning": discount == "returning", "documentMode": estimate ? "provisional" : "standard",
            "items": picks.filter { !$0.manual }.map(\.payload), "custom": picks.filter(\.manual).map(\.payload),
            "autoSend": false, "useAssistant": false
        ]
        if discount == "percent" || discount == "fixed" {
            guard let value = Double(amount), value.isFinite, value > 0 else {
                work.error = "Enter a positive discount."
                return
            }
            payload["adjustment"] = ["kind": discount, "value": value] as [String: Any]
        }
        await work.execute { link in
            let data = try JSONSerialization.data(withJSONObject: payload)
            let current: Pricing = try await link.request("price", body: data)
            snapshot = data
            preview = current
        }
    }
    private func save() async {
        guard let snapshot else { return }
        await work.execute { link in
            let quote: Quote = try await link.request("inquiries", body: snapshot)
            if quote.pricing.total != preview?.total { work.error = "Rates changed. Check the updated total before approving." }
            saved = quote
        }
    }
    var body: some View {
        NavigationStack {
            if let saved {
                QuoteView(quote: saved, close: { dismiss() })
            } else if let preview {
                List {
                    Section(estimate ? "Working estimate" : "Standard quotation") {
                        Text(name).font(.headline)
                        if !email.isEmpty { Text(email) }
                    }
                    Breakdown(cost: preview)
                    Button("Save draft for review") { Task { await save() } }.fontWeight(.semibold)
                }.navigationTitle("Review quote").toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Edit") { self.preview = nil; snapshot = nil } }
                }.modifier(ModalFeedback())
            } else {
                Form {
                    services
                    customer
                    terms
                    Button("Review price & GST") { Task { await price() } }
                        .font(.headline).disabled(picks.isEmpty || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle("New quote")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { discard = true } }
                }
                .confirmationDialog("Discard this draft?", isPresented: $discard, titleVisibility: .visible) {
                    Button("Discard", role: .destructive) { dismiss() }
                }
                .sheet(isPresented: $catalog) { ServicePicker(add: add) }
                .sheet(item: $item) { line in
                    EditPick(item: line) { next in
                        if let index = picks.firstIndex(where: { $0.id == next.id }) { picks[index] = next }
                        else { picks.append(next) }
                    }
                }.modifier(ModalFeedback())
            }
        }.onAppear {
            guard !initialized else { return }
            initialized = true
            if let seed { add(seed) }
        }
    }
}


struct QuoteView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var work: Workspace
    @State var quote: Quote
    var close: (() -> Void)? = nil
    @State private var action = ""
    @State private var explanation = ""
    @State private var asking = false
    @State private var payment: PaymentCode?

    private func refresh() async {
        await work.execute { link in
            let next: Quote = try await link.request(quote.resource)
            quote = next
        }
    }
    private func decide(_ verb: String, _ note: String) {
        action = verb
        explanation = note
        asking = true
    }
    private func apply() async {
        let snapshot = quote
        let target = action
        await work.execute { link in
            let latest: Quote = try await link.request(snapshot.resource)
            guard latest.pricing == snapshot.pricing, latest.client == snapshot.client,
                  latest.provisional == snapshot.provisional, latest.status == snapshot.status else {
                quote = latest
                throw DeskError("The record changed. Check it again before approving.")
            }
            var body: [String: Any] = ["total": snapshot.pricing.total]
            if let version = snapshot.provisional?.revision { body["revision"] = version }
            quote = try await link.post(snapshot.resource + "/" + target, body)
        }
    }
    private var actions: some View {
        Section {
            if quote.draft {
                if let reason = quote.reason { Text(reason).font(.footnote).foregroundStyle(.secondary) }
                if (quote.client.email ?? "").isEmpty {
                    Text("Add an email on the desktop before sending.").foregroundStyle(.secondary)
                } else {
                    Button("Approve quotation") {
                        decide("approve", "Approve and publish this quotation? Local delivery doesn't send email or create a public link.")
                    }
                }
            } else if quote.status == "sent" {
                if quote.confirmed {
                    Button("Finalise invoice") { decide("finalize", "Issue the final invoice for the agreed scope?") }
                } else if quote.provisional == nil {
                    Button("Record acceptance & issue invoice") {
                        decide("accept", "Only continue if the client has accepted this quotation. Issue the tax invoice?")
                    }
                } else {
                    Button("Record scope confirmation") {
                        decide("accept", "Confirm the client's agreement and start the 48-hour target? No invoice will be issued yet.")
                    }
                }
            }
            Button("Refresh record") { Task { await refresh() } }
        }
    }
    @ViewBuilder private var invoice: some View {
        if let number = quote.invoiceNumber {
            Section(number) {
                LabeledContent("Received", value: money(quote.paidAmount ?? 0))
                LabeledContent("Outstanding", value: money(quote.balance ?? 0))
                if let receipts = quote.payments {
                    ForEach(receipts.indices, id: \.self) { i in
                        LabeledContent(dateLabel(receipts[i].at), value: money(receipts[i].amount)).font(.footnote)
                    }
                }
                if let active = quote.activePayment, active.status != "open" {
                    Text("Bank check needed · \(active.status). Reconcile this on the desktop before collecting again.")
                        .font(.subheadline).foregroundStyle(.orange)
                } else if (quote.balance ?? 0) > 0 {
                    Button(quote.activePayment == nil ? "Show next payment QR" : "View active QR") {
                        Task { await work.execute { link in
                            let reply: PaymentReply = try await link.post(quote.resource + "/qr", ["expectedPaid": quote.paidAmount ?? 0])
                            payment = reply.qr
                        } }
                    }
                }
            }
        }
    }
    var body: some View {
        List {
            Section(quote.title) {
                Text(quote.client.name).font(.title2.bold())
                let labels = [quote.client.company, quote.client.email, quote.client.billingAddress, quote.client.buyerGstin]
                ForEach(labels.compactMap { $0 }.filter { !$0.isEmpty }, id: \.self) { Text($0) }
                if quote.confirmed {
                    Text("Final invoice due · " + dateLabel(quote.provisional?.dueAt)).foregroundStyle(.orange)
                }
            }
            invoice
            Breakdown(cost: quote.pricing)
            actions
            if let events = quote.events {
                Section("Latest activity · India time") {
                    ForEach(events.indices.reversed().prefix(12), id: \.self) { index in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(events[index].text)
                            Text(dateLabel(events[index].at)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle(quote.number).navigationBarTitleDisplayMode(.inline)
        .refreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Done") { if let close { close() } else { dismiss() } }
            }
        }
        .confirmationDialog(quote.number + " · " + money(quote.pricing.total), isPresented: $asking, titleVisibility: .visible) {
            Button("Confirm") { Task { await apply() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text(explanation) }
        .sheet(item: $payment, onDismiss: { Task { await refresh() } }) { code in
            CollectView(quote: quote, code: code)
        }
        .modifier(ModalFeedback())
    }
}

extension PaymentCode: Identifiable {}

struct CollectView: View {
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var work: Workspace
    let quote: Quote
    let code: PaymentCode
    @State private var image: UIImage?
    @State private var message = "Checking this invoice…"
    @State private var captured = UIScreen.main.isCaptured
    private var canShow: Bool { phase == .active && !captured }
    private func poll() async {
        image = nil
        guard canShow, let link = work.link else { return }
        do {
            let rendered = try await OwnerLink.render(code)
            while !Task.isCancelled && Date() < code.expiration {
                let updated: Quote
                if code.gateway == "upi" {
                    updated = try await link.request(quote.resource)
                } else {
                    updated = try await link.post(quote.resource + "/check-qr", ["requestId": code.id, "automatic": true])
                }
                try Task.checkCancellation()
                guard updated.activePayment?.id == code.id, updated.activePayment?.status == "open",
                      (updated.paidAmount ?? 0) == (quote.paidAmount ?? 0) else {
                    image = nil
                    message = "Payment state changed. Return to the invoice for its current status."
                    return
                }
                image = rendered
                try await Task.sleep(nanoseconds: 12_000_000_000)
            }
            image = nil
            message = "Code expired. Verify payment before trying again."
        } catch {
            guard !Task.isCancelled else { return }
            image = nil
            message = "Status unavailable. Check the invoice before paying."
            if (error as? DeskError)?.status == 401 { work.endSession(send: false) }
        }
    }
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    Text((quote.invoiceNumber ?? "") + " · " + (code.milestone ?? "Payment")).font(.headline)
                    Text(money(code.amount)).font(.largeTitle.bold())
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        if !canShow {
                            Text("Return to the app and stop screen recording to display the QR.")
                        } else if tick.date >= code.expiration {
                            Text("QR expired. Confirm the bank result before retrying.").foregroundStyle(.orange)
                        } else if let image {
                            VStack(spacing: 15) {
                                Image(uiImage: image).interpolation(.none).resizable().scaledToFit()
                                    .padding(24).frame(maxWidth: 320).background(Color.white)
                                    .accessibilityLabel("Payment QR for " + money(code.amount))
                                Text("Awaiting confirmation · \(Int(ceil(code.expiration.timeIntervalSince(tick.date)))) s")
                                    .font(.subheadline.weight(.medium)).monospacedDigit()
                            }
                        } else { Text(message) }
                    }
                    Text(code.upiId ?? "Razorpay").font(.title3.bold())
                    Text(code.ref).font(.caption).foregroundStyle(.secondary)
                    Text("Check the payee in your UPI app. A scan is not a receipt. Direct UPI needs bank confirmation on the desktop.")
                        .font(.footnote).foregroundStyle(.secondary)
                }.multilineTextAlignment(.center).padding(24)
            }
            .navigationTitle("Collect payment").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
                captured = UIScreen.main.isCaptured
            }
            .task(id: canShow) { await poll() }
        }
    }
}

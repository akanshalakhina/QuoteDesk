# User journeys · mobile and desktop

## Switch businesses or invite someone

Use **Switch workspace** above **Sign out** in the sidebar or mobile menu. The current name and role identify the business you are working in. Use **+** to create another business, not to copy the current one. Save unsaved edits before switching.

**Staff workspaces** is directly below **Admin**. Add the Google email, choose Staff or Admin, verify **Save team access**, then choose **Copy sign-in link** or **Email invitation**. A person who owns one business can have Staff-only access here. Only the owner of this business can grant Admin. See [roles and permissions](sign-in.md#working-across-businesses).

## Owner: set up once

1. On the main sign-in page, use any verified Google account. Open your existing business or start in a new, empty **My business** workspace. On first use scan the QR with Microsoft Authenticator. Enter the six-digit QuoteDesk code to open Overview. Returning owners use their existing authenticator. Save a recovery code separately in **Admin → Security**. Approve staff through **Staff workspaces** instead of sharing the owner login.
2. Under **Business details** enter the customer-facing company details. In the separate private section choose sector, priority, scope focus and margin target. Previous billings and costs are entered together; write-offs are optional. Estimated cost drives a planning target. The current period uses 30 days of invoiced value before GST, not the bank balance or realised profit.
3. In **What do you sell?**, choose a starting point such as Static website. Confirm a name, unit, price before GST, expected hours, keywords and a customer-visible scope including exclusions. **Save service** creates a fixed, review-only catalogue entry. Use **+ Quote** to start from that rate. Under **Rate card** review service categories, fixed unit prices where appropriate, hours, scope, discounts, limits and review flags. Import desired variants explicitly from the starter library. Save dated implementation-price references with the same unit, excluding tax. A published example is not an approved selling price.
4. Under **Payments** choose the merchant destination and QR duration. In **Security** choose retention and backup policy. Keep manual confirmation and manual backup enabled until service connections are proven. For recurring exports choose a daily, weekly or 30-day interval. An operator must separately schedule the job. Check the verified date, retrieve a copy and rehearse restoring the full database.

## Owner: repeat a sale at a meeting

The owner sees the pipeline and collections on **Overview**. Staff land in **My workspace** with a separate list of permitted drafts and quotes. Their visible totals and history follow their own permissions. Older chart links open the matching workspace.

- **New quote → My services** works even before the first sale. An owner may explicitly select a **Recent client** from prior non-discarded records, or enter a new contact. Check the buyer GSTIN and billing address under **More client details**. Do not assume a previous scope, discount or payment applies.
- In **Overview → Top services · 30 days**, tap a service once. **New quote** opens with one unit. Add more services from Frequent services, Recently sold, search or a category. A new business without invoices shows no fabricated sales. A phone can jump between the selected services and the live quote.
- **Quotes → Set a static website rate** opens the owner form with the Static website starter selected. The flat price should reflect the actual package and inclusions. The saved rate is available separately on Overview and Quotes until the service ranks in the first five by distinct invoices. The five most recently updated active quotes appear under **Recent activity**, with invoice links when issued. No new quote is created until the owner chooses to create it.
- For a full repeat, use **Overview → Recent quotes → Copy** or the detail action. Enter the **new** recipient; review custom lines and any discount before opting in. A separate draft gets current catalogue rates. Previous email, customer account, free-text context, document links and receipts are not reused.
- In **New quote → Service catalog → Add item**, the administrator can quote a new service without any existing selections. Set a whole-rupee unit price, quantity and unit. Choose **Also save to rate card** and provide category and hours to save a review-only fixed price immediately. Otherwise the item stays on this quote.
- **Edit price** changes a selected catalogue line only for this quote. **Use rate card price** restores its normal pricing. Manually priced work stays in review; complexity does not multiply fixed prices. Drafts, tax invoices and copies retain custom quantities. Copies need separate confirmation for custom lines and use fresh catalogue prices for ordinary items.
- Set complexity, delivery, discount and review policy. A custom discount replaces the loyalty discount. Check the subtotal and GST before creating. **New quote** is a workspace action; the public and personal client enquiry forms have been removed.

## Owner: price incomplete scope

Example: “Static dashboard, Supabase and a Meta API.” Select or review the dashboard variant and database line. Do not charge a generic integration fee merely because the words “API” appear. Ask which Meta product, whether implementation is new, which data flows are required and which ongoing charges the customer will pay directly. If confirmed as WhatsApp Business API setup, compare current like-unit sources. Review the price and explicitly add a custom line if needed. If there is no reliable comparable, agree the scope manually before sending.

If the operator has enabled online research, a separate **Search Indian prices** option may be offered after checking the catalogue and saved references. Enter only a generic service and unit. Check two or more sources; the displayed date is the lookup date. Confirm the source before opening the line review. The helper never sets the price for you.

## Client: two document paths

| Step | Standard quote | Working estimate |
| --- | --- | --- |
| Open the latest emailed document | Check recipient, scope and total. | The notice says that complexity can change pricing. No payment requested. |
| Respond | Acceptance can raise the invoice. | Scope confirmation starts a 48-hour target for the owner. No invoice yet. |
| Scope changes | Respect issued financial history. | Owner reopens, edits, sends the new revision and obtains fresh confirmation. Previous approval is retired. |
| Pay | Open the invoice payment page. | Pay only after the owner finalises the confirmed total and issues the tax invoice. |

Use the original trusted email link to reopen if the cleaned address no longer grants access. An older revision may require the newest email. Use first-party cookies and JavaScript. Treat the emailed link as confidential.

## Client and finance: settle exactly once

1. Open the current invoice, check merchant and amount, and generate the QR. Another device showing the same unpaid request should see the same reference. One payer should complete the transfer. Existing codes never switch to a different UPI address when the owner changes settings. The current code remains tied to its original destination and is restored on refresh only while it is open. A pending or expired code must be resolved before another is issued.
2. After payment, return to the page. The visible page checks server status every ten seconds for up to twelve minutes; a manual status check is available. In manual mode **I’ve paid** needs no UTR. An approved feed or provider can confirm directly. Returning from the UPI app prompts a fresh status check. A report is not a receipt. If the account was debited but the result is pending, **do not pay again**.
3. With direct UPI, finance checks the real bank entry unless the approved bank connector supplies a final matching credit. A successful match updates the invoice and remaining balance. A failed or expired display alone cannot authorize a refund or guarantee no debit.
4. For multiple credits, verify unique references and posting order. Treat only the correct matching amount once as payment. Confirm any extra return at the bank before recording its return reference. If no funds reached the merchant, follow up with the payer's bank instead of issuing another payment.
5. Without a feed, after checking the original request, enter each separate statement entry through **Record an extra bank credit**. See **Overview → Bank credits to review** even when the invoice is fully paid. A real, completed bank return is logged using **Record a completed return**. The dialog shows the original ID and amount. Do not enter a pending or partial return.

## Team and owner: daily follow-up

- **Devices:** each login has its own time limits and sign-out. The current page remains in the URL. On a fresh login with browser cryptography and tab storage available, the app can restore a New quote draft and supported filters after refresh in the same tab. It rechecks current rates and resets send mode to review. It does not save verification forms, restore delete selections or synchronise unfinished drafts across devices. Confirmed documents are stored by the server.
- **Staff:** in **Admin → Workspace**, add an email, pick own or shared work, allow or deny creating review drafts, independently check invoice visibility and confirm Save team access. New staff start with own work and no financial visibility. Depending on the owner grant, read own submissions or shared work and optionally submit a draft for review. No dispatch, administrative discounts, settlement, administrative exports or owner settings. Scope-based visibility does not assign old unowned work to a new member.
- **Owner:** open **Needs attention** to finalise estimates, handle pending checks and overdue reviews. Inspect **Admin → Activity** for recent recorded actions. **Admin → Transactions** lists invoice, receipt, review and refund events. History is a separate sales view, not the 30-day activity log.
- **Reminders**, after **History**, lists open invoices by collection or follow-up date. For example, a ₹100 invoice with ₹50 received shows ₹50 pending (50%) and the amount of the next instalment. Select a row to check the invoice or **Preview email** to see the automatic summary. Once mail is connected, each verified workspace owner and admin gets a private email at 09:00 IST on days with unpaid invoices. No manual reminder, recipient list or client email is required.
- **Export:** open the dropdown, select the records and choose PDF, Excel, CSV or JSON. Checked or filtered records are the default. Choose the full list explicitly to expand the scope. Review the figures before sharing any file.
- **Batch deletion:** select up to 100 eligible unsent drafts, review the count and confirm once. No password is required to move them to Discarded, or restore them for review. Permanent deletion requires confirmation and a fresh authenticator code. The optional ten-minute verification period is local to that admin session. A changed, ineligible, previously delivered or financial item stops the entire deletion.
- **End of day:** check pending mail, exceptions, backup age and operating costs. Signing out does not delete business events, invoices or ongoing payment records.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)

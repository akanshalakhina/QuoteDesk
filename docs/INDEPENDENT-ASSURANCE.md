# QuoteDesk | Independent assurance request

**17 December 2026 · Private owner pilot · NOT A CERTIFICATE**

No third party has been appointed, no independent opinion has been issued, and no assurance mark or production approval is claimed. This is a purchasing and release brief, not authority to access any system. A locally signed app and a private HTTPS certificate do not certify application security.

## Decide what evidence the customer actually needs

- **For this particular application:** ask the buyer or bank to name the required report, scope, validity and any assessor-eligibility condition in writing. For Indian engagements requiring a CERT-In empanelled organisation, verify current eligibility on the [official CERT-In page](https://www.cert-in.org.in/s2cMainServlet?pageid=CERTEMPANEL) and [directory](https://www.cert-in.org.in/PDF/Empanel_org.pdf). An assessor's report is not an endorsement by CERT-In.
- **For an organisation's management system:** if a contract asks for ISO/IEC 27001, agree the organisation and scope with an appropriate independent certification body. This is different from approving an app build. See [ISO on third-party certification](https://www.iso.org/certification.html).
- **For payment acceptance:** confirm the acquiring bank or merchant provider's own onboarding and evidence requirements separately. No live merchant, bank or refund capability is represented here.

## Request for quotation · for the owner to send after approval

> We operate QuoteDesk for small service businesses in India. Please quote separately for independent assurance of (1) the owner-facing web workspace and its API, (2) private owner access and native Android, and (3) the iPhone app once the signed build exists. Identify your independence, current credentials, recognised deliverable, scope exclusions, prerequisites, fees in INR including GST, timeframe, verification of corrective actions, expiry and renewal terms. Please also state how confidential material is stored, who has access, when it is deleted and how the final signed report can be verified. No access or live transactions are authorised by this request.

**Cost control:** confirm the exact document with the buyer before purchasing anything. Request itemised quotes from independent providers; agree the final release version and delivery dates before paying for redundant repeat work. Do not buy an organisational certificate as a substitute for application assurance.

## System boundary for a future engagement

| Component | Current state | Release dependency |
|---|---|---|
| Owner workspace | Existing Node.js app, local file storage for this pilot, single writer | Confirm final hosting, storage, role policy, backups, restore and owner-approved data handling |
| Private owner link | Tailscale, application-specific TLS trust, owner-account check, normal app sign-in | Confirm commercial terms, approved devices and connection lifecycle; no public routes |
| Android | Java platform views, Android 8+, target API 35, ZXing Core 3.5.3, test signer | Production signing and physical device acceptance still needed |
| iPhone | SwiftUI source, iOS 17+, Xcode project, no signed binary yet | Compile and sign with owner team on macOS; run on approved iPhone |
| Payments | Issued invoice records, active QR and status, direct UPI requires reliable confirmation | Merchant and finance sign-off; private link cannot receive public provider callbacks |
| Not claimed | Public deployment, app-store distribution, native parity, real provider or device results | Define separate deliverables and approvals |

## Functional evidence on the development PC

- Existing meeting and invoice workflow cases: **48 passed**, no failures or skips. No full-suite or penetration-testing claim.
- Android networking class on a JVM: **13 checks passed** against a separate HTTPS fixture, with synthetic identities and local mock mail. Coverage: sign-in, empty workspace, catalogue, price/GST/discount, draft read, approval, invoice creation, QR encoding and decoding, same active QR after refresh, ledger, working estimate, owner finalisation and logout. This is not Android UI execution.
- Private link: the PC's own Tailscale connection reached the listener through the paired HTTPS client. Stopping the link left the desktop process running. After restart the same client again reached the health route. No live workspace login was used for these connection checks. No phone-to-PC network validation yet.
- Android resource/manifest packaging, Java compilation, D8 dex conversion and pilot v2/v3 signature verification succeeded. The local build used a compatible API 35 framework archive, not a signed store pipeline. Swift source grammar, project structure and resource references were checked only; Apple type checking and signing require Xcode.
- The development PC runs a local sign-in policy with email OTP off. **Do not treat the pilot configuration as production MFA.** Confirm the final authentication policy, approved recovery process and data environment with the owner before use with real customer records.

## Version references · SHA-256

The base revision is `a001f0519862907b89ea27f7f84b4a26f4e46190`. **The checkout contains local edits; that revision alone does not identify this build.** The following hashes identify local artifacts without attaching records, credentials, network names or private keys.

| Artifact | SHA-256 |
|---|---|
| Android pilot installer | `ef72755ee79de143629905e74f3a00cdbaa2bc3318fd8b7b66056e66e8e46e4f` |
| Private development source archive | `bdeaf43ef67eb61388b4e2689778286d426891f44aa96914f58bd528c9171fe4` |
| Windows private-link controller | `caceac9a4daf05c47bcbebedd1a522100e98139305abd51a9d806a8eeb178802` |
| Node owner gateway | `e2ee97554fa56ccd9011037776408f589b3f661cbbbf3f8a3a36175912f8e62d` |
| Web/API source fingerprint (55 files) | `fd54f9d83955bf98b1fa85d67b569fb3a79d66fb8a720cc3234692e07700b44a` |

The web/API fingerprint is SHA-256 over UTF-8 lines in ascending project-relative path order: lowercase file hash, two spaces, slash-separated path, LF. Inputs are the package manifest, lockfile, backend server, Vercel configuration and JavaScript, HTML, CSS and SVG implementation sources in the web frontend, API and backend source trees. No environment, pairing, runtime data or export is included in this source fingerprint. Regenerate evidence for the final release. The installer and source archive are private owner artifacts, not attachments to the request.

## Approval record — intentionally blank

| Decision | Responsible party | Status |
|---|---|---|
| Exact assurance document and required scope | Owner / buyer | Not selected |
| Independent organisation, independence check and agreed fee | Owner | Not commissioned |
| Final release identifiers, approved test environment and written terms | Owner / operator | Not authorised |
| Signed findings, disposition and final attestation, if appropriate | Independent provider | Not issued |
| Decision to deploy | Owner and finance | Pending |

Share only approved, redacted material over an agreed channel. Never send live customer records, administrator access, signing keys or the desktop identity with a price inquiry. Nothing was submitted externally.

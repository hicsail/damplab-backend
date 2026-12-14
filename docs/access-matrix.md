# DAMPLab Canvas — access matrix

> **Provenance — read this first.**
> The authoritative access matrix is a spreadsheet that lives **outside version
> control**. This file was **transcribed from the role & permission overhaul plan**,
> which itself encodes the spreadsheet in prose. It has **not** been diffed against
> the spreadsheet.
>
> `damplab-backend/src/auth/permissions/role-permissions.spec.ts` asserts against
> this file, so that spec currently tests *self-consistency with this transcription*,
> not correctness against the source. **Diff this file against the spreadsheet and
> delete this notice** — until then, treat every cell as unverified.

## The four columns

| Matrix column | Access group (what admins click) | Realm role (what the guard reads) |
|---|---|---|
| Administrator | `damplab-staff` | `damplab-staff` |
| Technician | `technician` | `technician` |
| Client | *(none — Client is the floor, not a grant)* | *(none required — the code baseline)* |
| Client Unassisted Equipment User | `client-unassisted-equipment-users` | `client-unassisted-equipment-user` |

**Client is not something you assign.** It is what every authenticated user has when
they carry no access group at all. It is implemented as `BASELINE_PERMISSIONS` in
`role-permissions.ts`, not as a role mapping, so no missing role can lock anyone out.

**Pricing is a separate axis entirely.** The five pricing groups
(`internal-customers`, `external-customers`, `external-customer-{academic,market,no-salary}`)
determine price and have **no access effect**. Any pricing group combines with any
access group. See `damplab-backend/src/pricing/pricing-groups.ts`.

## Permissions by role

`✓` = granted. Permissions **union** across a user's roles, so a user holding both
`damplab-staff` and `technician` has Administrator access.

| Permission | Admin | Technician | Equipment User | Client |
|---|:---:|:---:|:---:|:---:|
| `jobs:view` — see jobs you own | ✓ | ✓ | ✓ | ✓ |
| `jobs:view-all` — the staff jobs dashboard | ✓ | ✓ | | |
| `job:submit-for-client` — Staff submit job | ✓ | | | |
| `job:equipment-use` — put an equipment-use operation on a job (canvas palette + `createJob`) | ✓ | ✓ | ✓ | |
| `releasenotes:view` — Release Notes | ✓ | ✓ | | |
| `announcements:read` | ✓ | ✓ | ✓ | ✓ |
| *(An announcement may be addressed to any subset of these four columns. The permission gates the page; the audience gates the rows, server-side. Absent or empty audience = everyone, which is how notices written before targeting existed keep working.)* | | | | |
| `announcements:write` | ✓ | | | |
| `training:read` — Learning Hub | ✓ | ✓ | ✓ | ✓ |
| `training:write` | ✓ | | | |
| `bugs:report` | ✓ | ✓ | ✓ | ✓ |
| `bugbacklog:view` | ✓ | ✓ | | |
| `catalog:view` — the services catalog page | ✓ | ✓ | ✓ | ✓ |
| `catalog-editor:read` — Catalog Editor (read), Parameter Sets, upload history, sees operations hidden from clients | ✓ | ✓ | | |
| `catalog-editor:write` — edit operations/sets/bundles/categories, operations upload, Download Catalog | ✓ | | | |
| `protocol-library:read` | ✓ | ✓ | | |
| `protocol-library:write` | ✓ | ✓ | | |
| `lab-layout:read` | ✓ | ✓ | | |
| `lab-layout:write` | ✓ | | | |
| `inventory:read` | ✓ | ✓ | ✓ | |
| `inventory:write` | ✓ | | | |
| `inventory:book` — Book Inventory | ✓ | ✓ | ✓ | |
| `inventory:schedule` — Inventory Schedule | ✓ | ✓ | ✓ | |
| `labmonitor:view` | ✓ | ✓ | | |
| `labmonitor:archive` | ✓ | | | |
| `labstatustv:view` | ✓ | | | |
| `bench:use` — My Bench (technician bench) | ✓ | ✓ | | |
| `billing:view` — Billing / usage billing | ✓ | | | |
| `billing:write` — void an invoice | ✓ | | | |
| `customers:manage` — Customer Management | ✓ | | | |
| `apikeys:manage` — API Keys | ✓ | | | |
| `datatranslation:use` — Data Translation | ✓ | | | |
| `labassistant:use` — AI Lab Assistant | ✓ | ✓ | | |
| `internal-fields:read` — staff-only model fields | ✓ | ✓ | | |

> **Bug rows are scoped server-side.** `/bugs` is a baseline page: `bugItems`/`bugItem` return only
> the caller's own reports in this Canvas env (plus the parent a report was merged into), and every
> row only to holders of `bugbacklog:view`. Comments are refused on rows of another env. The raw
> `bugReports`/`bugReportById` queries require `bugbacklog:view`. A parent seen only because the caller's
> own report was merged into it (`BugItem.mergedParent`) is a summary: name, type, status and occurrences;
> body, files, comments, summary and every other field are withheld server-side (A7). That includes `BugItem.hasWorkaround` (the Bug-only Workaround checkbox) and the Workaround section of the body (A9).

`internal-fields:read` is **enforced** as of the catalog work. Without it:

- `DampLabService.notes` and inventory's `serialNumber` / `hasServiceContract` /
  `serviceContractExpiration` resolve to `null` (rather than being omitted from the
  query shape — one shared query drives both staff and client pages).
- Every **pricing tier the caller is not in** resolves to null, on both
  `DampLabService.pricing` and `InventoryItem.pricing`, and on the five deprecated
  flat price fields. The generic `external` and `legacy` fallbacks stay visible:
  they are not another customer's rate, they are where every tier's resolution chain
  ends.
- `catalogServices.pricing` and `catalogServices.parameters` are null entirely — the
  client-facing catalog page shows one price, the caller's own, resolved
  server-side.

### Amendments to the transcription

Three cells were changed after the Phase 2a transcription, on request. **They are
not yet in the source spreadsheet** — mirror them there. `billing:write` is newer
still: the spreadsheet has no row for it at all, because voiding an invoice did not
exist when the matrix was written.

| Cell | Was | Now | Why |
|---|---|---|---|
| `labassistant:use` | Admin only | **+ Technician** | Requested. |
| `inventory:schedule` | Admin + Technician | **+ Equipment User** | Requested. Equipment users should reach Inventory Schedule. |
| `bench:use` | Admin + Technician | **+ Equipment User** | Requested. Equipment users should reach My Bench. *Reversed 2026-09-18, below.* |
| `/technician_view/:id` (Q8) | Administrator only | **`jobs:view-all`** | The merged Jobs page makes it reachable for the first time: `/dashboard` is `jobs:view-all`, so keying the link off anything narrower means a technician clicks a job and bounces to `/`. |
| Homepage: My Jobs + Jobs | Two buttons, two sections | **One button, Client Tools** | The two pages rendered the same component; scope is enforced server-side now. Client Tools because the baseline holds `jobs:view`. |
| `billing:write` | *(absent)* | **Administrator only** | New. Voiding an invoice reverses a financial record and releases its lines for re-invoicing, so it sits above generating one — which is still a bare `damplab-staff` check inside `InvoiceService.createForJob`. |
| `job:equipment-use` | *(absent)* | **Admin + Technician + Equipment User** | New, 2026-09-18. Equipment-use operations are hidden from the canvas palette and refused by `createJob` for anyone else. |
| `job:submit-for-client` | Admin + Equipment User (Q7) | **Administrator only** | 2026-09-18. Equipment users lose Staff submit job. |
| `bench:use` | Admin + Technician + Equipment User | **Admin + Technician** | 2026-09-18. Reverses the amendment above; equipment users lose My Bench. |
| `labmonitor:view` | Admin + Technician + Equipment User | **Admin + Technician** | 2026-09-18. Equipment users lose the Lab Monitors. |
| `releasenotes:view` | Everyone (baseline) | **Admin + Technician** | 2026-09-18. Release Notes is a staff page. Leaves the baseline, so plain clients lose it too — the floor must stay a subset of every tier. `/release_notes` now sits behind `PrivateRouteReleaseNotes`. |
| Job membership | Jobs you own = the submitter's `sub`, or the `clientEmail` staff typed | **The primary client + every address in `memberEmails`; a staff submitter owns nothing** | 2026-09-29. A job has a primary client (`clientEmail ?? email`) and any number of members with the same powers. A job staff submit for a client is the client's: its `sub`/`email`/`username` are the client's, and the staff member is recorded in `submittedBy`, which grants nothing (staff keep access through `jobs:view-all` and their roles). Every "jobs you own" rule — reads, edits, review responses, cancel, SOW sign/decline, billing reads, comments, attachments, KYC, booking — goes through `isJobMember` (`src/job/job-membership.ts`). Members are added or removed by a member or `damplab-staff`; the primary cannot be removed. `changeJobCustomerCategory` acts on the client's account. |
| `job:submit-for-client` | UI-only | **Enforced on the server** | 2026-09-29. `createJob` with `clientEmail` from a caller without the permission is Forbidden (F2). |
| Walk-up booking (`createBooking`, no job) | Any authenticated user | **`jobs:view-all` (lab staff)** | 2026-10-05. Clients book equipment through a job only. Phase 2b had left `createBooking` open as a regression floor; that floor is lifted. |
| Job equipment booking by a client | Confirmed on create | **TENTATIVE until approved** | 2026-10-05. A booking — or a change to one — by a caller without `jobs:view-all` holds its slot as `TENTATIVE`. 2026-10-27 exception: a client whose Customer Management profile has **Can book without approval** (`customer_profiles.canBookWithoutApproval`, set by `updateCustomerProfile`, `customers:manage`) books and changes `RESERVED`; the same PM/PL (else all staff) get an in-app `EQUIPMENT_BOOKING_BOOKED` notice with nothing to approve. The flag is the booker's, read live on every create and change. The job SOW's Project Manager and Project Lead are notified (every `damplab-staff` member when the SOW names neither). `approveBooking` / `declineBooking` are `inventory:write` (Administrator only); a decline cancels the booking with a reason the client sees. Usage cannot be confirmed, nor billed, while tentative. |

Two notes on the equipment-user grants, because a bare table edit misses both:

- **My Bench self-scopes already.** `assignedOperations` resolves by `user.sub`, so
  an equipment user sees only their own operations.
- **Inventory Schedule does not.** `InventoryCalendar` shows every booking in the
  lab. Cancel is gated per row on ownership, and **Confirm usage stays
  Administrator-only** — it feeds usage billing, so it is a billing act, not a
  scheduling one. Widening it is a separate decision.

**Q8 — pages absent from the matrix are Administrator-only.** That covers
`/dominos`, `/elabs`, `/kernel`, `/technician_view/:id`, `/training/admin-edit` and
`/test_page`. None has a homepage button. Note `/test_page` sits outside both route
layouts today, i.e. it is unauthenticated.

## Homepage sections

**Sections are topical, not audience-scoped.** A section named "Technician Tools" may
contain a button a technician cannot use, and "Client Tools" may contain buttons a
plain client cannot use. Do not regroup buttons to match permissions — that silently
diverges from the matrix. A section with zero visible buttons hides itself entirely;
that is the only coupling between grouping and permission.

| Section | Buttons |
|---|---|
| **Client Tools** | Jobs, Order Services, Catalog, Book Inventory, Learning Hub, Announcements, Bugs, DAMP Lab Website |
| *(Announcements here is the read-only feed at `/announcements`, `announcements:read` — baseline. The editor is "Edit Announcements" under Admin Operational Tools, `announcements:write`.)* | |
| **Technician Tools** | Staff submit job, My Bench |
| **Operational Tools** | Inventory Availability, Inventory Schedule |
| **Admin Operational Tools** | Release Notes, Catalog Editor, Protocol Library, Lab Layout, Edit Announcements, Billing, AI Lab Assistant |
| **Admin Management Tools** | Customer Management, API Keys, Data Translation, Lab Monitor North, Lab Monitor South, Lab Status TV |

Two deliberate oddities, both consequences of the topical grouping:

- *Client Tools* contains **Book Inventory**, which the matrix restricts above Client. It is ungated today, so restricting it is a genuine narrowing of access clients currently have — the one place "nothing is revoked" does not hold. (Bug Backlog was the other until it merged into /bugs, whose rows are scoped server-side.)
- *Technician Tools* contains **Staff submit job**, which the matrix gave to
  Equipment Users and **not** Technicians (Q7) until 2026-09-18. It is Administrator
  only now; a technician sees the section without that button.

## Renames (Phase 1)

| Was | Now | Route |
|---|---|---|
| Catalog Editor | Catalog Editor *(Phase 1 had appended "and Inventory"; dropped again by the catalog-editor-updates run)* | `/edit` |
| Protocol Map | Protocol Library | `/protocol-map` |
| Lab Stations | Lab Layout | `/stations` |
| Usage Billing | Billing | `/usage-billing` |
| Lab Status Assistant | AI Lab Assistant | `/lab-assistant` |
| Canvas | Order Services *(homepage button only — the product is still Canvas)* | `/canvas` |
| Services Catalog | Catalog | `/services-catalog` |
| DAMPLab Site | DAMP Lab Website | external |
| — | Bug Backlog *(added in Phase 1; removed by notion-bug-tracking — /backlog redirects to /bugs)* | `/backlog` |

Routes are unchanged; only labels move. Each rename must land in three places —
the homepage button, `AppBreadcrumbs`' `STATIC` map, and the page's own heading.

## Catalog Editor resolver gates (catalog-editor-updates)

| Operation | Gate |
|---|---|
| `parameterSets`, `parameterSet`, `deletedServiceIds`, `uploadLogs`, `uploadLog` | `catalog-editor:read` |
| `createParameterSet`, `updateParameterSet`, `deleteParameterSet`, `catalogExport` | `catalog-editor:write` |
| `createUploadLog` | inline: `inventory:write` for an INVENTORY log, `catalog-editor:write` for an OPERATION, PARAMETER_SET, BUNDLE or SOW_SECTION log |
| `catalogServices` | `catalog:view`; operations hidden from clients are returned only to `catalog-editor:read` |
| `createJob` | refuses a node whose operation is hidden from clients unless the caller holds `catalog-editor:read` |
| `createJob` | refuses, for every caller, a number that breaks its parameter's validation and an "Other" answer with blank text (op-catalog-enhances) |
| `saveJobWorkflows` | when the caller writes as a customer (no `damplab-staff` role): refuses a number that save changes to a value breaking its parameter's validation, and an "Other" answer that save leaves with blank text. Unchanged answers are not checked; staff saves and `restoreJobVersion` are not checked (op-catalog-enhances) |

## Biosecurity resolver gates (biosecurity-update, biosecurity-tweaks)

Biosecurity belongs to `jobs:view-all` (Administrator, Technician) and to nobody else. There is no
per-account switch: the `showBiosecurity` Keycloak attribute was retired 2026-11-02 and is ignored.
A caller without the permission gets FORBIDDEN, and job reads drop `homologyScreening`,
`aclidScreening` and `screeningBatchIds`. The UI mirrors it with the Screener entry and route, the
Biosecurity card, and the Review override.

| Operation | Gate |
|---|---|
| `jobScreeningRuns(jobId)`, `screeningRun(id)` | `jobs:view-all` |
| `screeningBatch(id)`, `screeningBatches` | `jobs:view-all` |
| `createSequencesBatch`, `screenSequencesBatch` | `jobs:view-all` |
| `rerunJobHomologyScreening` | `jobs:view-all` |
| `jobAcceptanceScreening(jobId)` | `jobs:view-all`: state and message only, never results |
| `jobScreeningFreshness(jobId)` | `jobs:view-all`: whether flagged values changed since the newest completed screen, and when that screen started (biosecurity-evaluate-and-tweak) |
| `jobKyc(jobId)` | `jobs:view-all`: the customer's effective KYC check (newest by owner email, any job) and its state (biosecurity-evaluate-and-tweak) |
| `jobScreeningAcceptances(jobId)` | `jobs:view-all`: the frozen record of what each acceptance of the job was decided on (the Screen run, the KYC check and the details it covered, any override, who accepted), newest first (biosecurity-evaluate-and-tweak) |
| `screeningRunSequences(runId)` | `jobs:view-all`: the normalized text of every sequence one Screen sent, in screened order; never part of the runs list (biosecurity-evaluate-and-tweak) |
| `runJobKyc(jobId)` | `jobs:view-all`: posts one Aclid customer and writes one `kyc_checks` row; refuses CREATING and a job with no customer email. Never automatic. |
| `startJobCustomerVerification` | `jobs:view-all` (was `jobs:view` + membership, 2026-11-02) |
| `refreshJobAclidScreening` | `jobs:view-all` (was `jobs:view` + membership, 2026-11-02). Re-reads the job's Aclid screen when it has one, and the customer's effective KYC check when it is In progress or Needs review; refuses only when neither applies. Never starts a screen or posts a customer. |
| `jobById` | `jobs:view-all`: the full record |
| `Job.homologyScreening`, `Job.aclidScreening`, `Job.screeningBatchIds` | field-gated on `jobs:view-all` on every path (`jobsForViewer`, member mutations, nested Jobs); null for anyone else |
| `ownJobById` | membership; screening fields are removed without `jobs:view-all`, staff get the customer view |
| `reviewJob` ACCEPT | `@Roles(DamplabStaff)` plus the screening gate, with no role exemption (2026-11-01). Mirrored by the Review modal. Request-changes decisions and a job currently ACCEPTED are not gated. |
| `reviewJob` with `overrideScreening` | `@Roles(DamplabStaff)`: every Administrator (2026-11-02). Recorded only as one staff-only activity event, `Accepted with screening override: <gate message>`; history, the activity feed and the comment all read *Accepted*. |
| `jobActivityTimeline` | `jobs:view` scoped to the job (member or `jobs:view-all`). **Staff-only events** (`staffOnly`: the screening override, KYC runs and refreshes) need `jobs:view-all`; the lab-status TV feed (`activityEvents`) never returns them. Rows written before 2026-12-08 that read *Accepted with screening override* read *Accepted* without `jobs:view-all`, as does `Job.versions`' note. |
| Saving `screening` / `screeningFields` on a parameter | the existing catalog-edit gates of `updateService` / `createService` and the parameter-set mutations; no new gate |

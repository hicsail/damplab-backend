# Biosecurity screening: setup

What a server needs before the job page's Biosecurity card can screen anything. Nothing is
screened on its own: a job is screened only when staff press **Screen** on the job page, at any time after submission, and **KYC** runs
Aclid's customer check, which never runs on its own.

## What gets screened

Nothing until a catalog editor flags it. In the Catalog Editor's parameter editor, tick
**Requires screening** on a Text parameter (its value is a sequence) or a Table parameter (then
pick its **Screening columns**: every cell in those columns of the uploaded file is screened). The
workbook's Parameter List sheet has `screening` (Y/N) and `screeningFields` (`; ` list) columns.
A **File Upload** parameter can be flagged too: every DNA or RNA record in each uploaded sequence
file is screened. Any format seqparse reads counts: FASTA, GenBank, ApE, SnapGene `.dna`, `.seq`,
SeqBuilder, SBOL, JBEI, Benchling JSON, plain DNA text. Protein records are skipped and counted.
The customer's file is refused at upload when it is not a sequence file or has no DNA.
Values that do not look like DNA are skipped and counted on the run.

## Environment variables (backend `.env`)

| Variable | Required | Default | What it does |
|---|---|---|---|
| `ACLID_PROD_API_KEY` | Production | unset | Aclid's prod API key, sent raw in `Authorization`. Used when `ACLID_TEST_API_KEY` is blank; only production sets it. Passed only by `damplab-ui/ops/docker-compose.prod.yml`. |
| `ACLID_TEST_API_KEY` | Local and staging | unset | Aclid's test API key, sent raw in `Authorization`. Wins when set. Passed only by `docker-compose.staging.yml`; local `.env` sets it. `ACLID_API_URL` is the same for both. |
| `ACLID_API_URL` | No | `https://api.aclid.bio` | Aclid's origin; trailing slashes are trimmed. |
| `BIOSECURITY_HOMOLOGY_MODE` | No | `aclid` when an Aclid key is set, else `securedna` | `aclid`: SecureDNA runs only when Aclid gives no verdict. `securedna`: the Homology row is SecureDNA's alone, but an Aclid screen is still created when keyed, so a KYC check can name it. `both`: both always run and Homology fails if either denies. Anything else reads as the default; unkeyed, the mode is always `securedna`. Read in `src/job/job-screening.service.ts` via `parseHomologyMode` in `src/aclid/aclid-status.util.ts`. |
| `SECUREDNA_API_URL` | For SecureDNA | unset | Origin of a SecureDNA synthclient (the backend appends `/v1/screen`), e.g. `http://127.0.0.1:8787`. Unset: a SecureDNA leg records Unavailable. Read in `src/securedna/securedna.service.ts`. |
| `SECUREDNA_REQUEST_TIMEOUT_MS` | No | `120000` | Per-request timeout for the synthclient, in ms. A non-number or <= 0 uses the default. |

**Deploy:** ACLID_API_KEY is no longer read. Before deploying, each box's .env must set its named key (ACLID_TEST_API_KEY on staging, ACLID_PROD_API_KEY on prod); confirm with sudo docker compose logs damplab-backend | grep "Aclid:".

With neither set, Aclid is skipped (not failed), homology runs on SecureDNA only, and the KYC card reads *Not run* once KYC is pressed. The first non-empty one is chosen by `resolveAclidApiKey` in `src/aclid/aclid.service.ts`. On boot the backend logs `Aclid: key from <VARIABLE>` or `Aclid: not configured`, never the key.

Screening a **Table** or a **File Upload** reads the customer's uploaded file from S3, so it also needs the
parameter-file bucket that uploads use: `AWS_REGION`, `WORKFLOW_PARAMETER_FILES_BUCKET` (falls back
to `JOB_ATTACHMENTS_BUCKET`), and `AWS_S3_ENDPOINT` for MinIO/local S3. Without a bucket the file
cannot be read and the run's detail says so; text parameters still screen. Locally, `/dev-run` starts
MinIO for the run (see `CANVAS/docs/architecture/local-dev-s3.md`).

## SecureDNA synthclient

SecureDNA screens through a **synthclient** container you run next to the backend, from SecureDNA's
image `ghcr.io/securedna/synthclient`, published on a local port that `SECUREDNA_API_URL` points at
(the example in `.env.example` maps it to 8787). The synthclient authenticates to SecureDNA with
the lab's synthesis token, which lives in `damplab-backend/secure_dna/certs/` (`token.st`,
`token.priv`, `token.passphrase`). That directory is gitignored: get the files from a colleague who
has them, never commit them, and mount them into the container as SecureDNA's synthclient
documentation describes.

## Accepting a job

A job in Submitted or Changes requested can be accepted only when its newest Screen is complete, unchanged, has no unscreened values and passed (or found nothing to screen), **and** its customer's KYC is current: Passed within the last 12 months, with the name, institute and email unchanged. KYC belongs to the customer, matched on the job owner's email, so one KYC covers every job of theirs. An Administrator can override either half.

A changed flagged value, a replaced table file, a replaced sequence file or a newly flagged parameter with a value means **Screen** again. Changed customer details mean **KYC** again.

When KYC blocks acceptance the message follows the check: *did not pass* only for a Failed check, *needs review at Aclid* for Needs review, and *could not be completed* for Unavailable or Not run (an Aclid outage or no key).
A flagged table or sequence file that could not be read blocks, even when other sequences passed.
Any Administrator can tick **Override screening and accept anyway** in the Review modal
to accept regardless of screening; the job's history, activity and the customer's comment all read *Accepted*; the override is one staff-only activity entry, *Accepted with screening override: <the message it passed>*, naming who did it. Jobs already accepted or later are not re-checked and screening stays
optional for them.

**Acceptance record and kept sequence text.** Each acceptance from Submitted or Changes requested (override or not) freezes one `screening_acceptances` record: the Screen run and the KYC check the gate decided on, copied as values (status, verdict, dates, who ran them, the source job of a reused check, and the name, institute and email it covered), whether it was overridden, who accepted and which version. Refresh results never changes it, and re-accepting an already accepted job writes none. Each Screen also keeps the normalized text of every sequence it sent in `screening_run_sequences`, written apart from the run: a failure to keep it leaves the screen untouched and puts a note on the run (`sequenceTextNote`). Both are staff-only (`jobs:view-all`) and read through `jobScreeningAcceptances` and `screeningRunSequences`; the runs list never carries the text, and runs from before this change have none.

**At deploy:** every job awaiting acceptance needs **KYC** pressed once, and **Screen** if its newest run is missing or stale (or the override), even if its old run's customer leg passed. Old runs' customer legs are not converted.

## KYC (customer screening)

**KYC** posts `POST /v2/customers` with the job's name, institute and email (and `screen_id` when the job has an Aclid screen) and writes one `kyc_checks` row. *Not available* (Aclid's sanctions feature switched off) no longer clears acceptance: an Administrator overrides instead.

**Refresh results** re-reads an In progress or Needs review KYC check at Aclid (`GET /v2/customers/{id}`) and the job's Aclid screen, either without the other. It never posts a new customer. Each KYC press, and a refresh that changes a check's status, leaves a staff-only entry on the job's activity (`KYC run: Passed`, `KYC refreshed: Needs review`).

## Permission: `jobs:view-all`

Every biosecurity read, Screen, KYC, Refresh results, the batch screens and the verification link require `jobs:view-all`
(Administrator and Technician; see `docs/access-matrix.md`). Nobody else sees any of it. There is no
per-account switch: a `showBiosecurity` attribute left on a Keycloak user is ignored.

## Verify it works

1. With `ACLID_API_URL` and `ACLID_TEST_API_KEY` both in `.env` (the script, unlike the backend, has no
   default URL), from `damplab-backend/`:
   `npx ts-node --transpile-only aclid-screen.ts` - it screens a benign default sequence and prints
   Aclid's verdict. A 401/403 means the key is wrong; a connection error means the URL is.
2. For SecureDNA: start the synthclient and `curl -s -X POST "$SECUREDNA_API_URL/v1/screen"` should
   answer (not refuse the connection).
3. In the app: flag a Text parameter, put a sequence of 30+ bp on a job, and submit it as a customer. Open the job as staff and press **Screen**, then **KYC**. With Aclid unconfigured the KYC card reads *Not run* and Accept is refused with the KYC message.

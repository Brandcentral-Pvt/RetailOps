# Sellers Phase 4: onboarding and catalog imports

## Baseline and scope

This phase follows merged PR #331 and is based on current main commit `fa3065dbc7b2f244590a63ca241fa238b4db033e`, including the subsequent backend dependency update from PR #329. The user confirmed the Phase 3 correction is deployed. Phase 4 completes seller CSV onboarding with server validation, preview, duplicate detection, explicit confirmation and downloadable errors. It also repairs catalog import ownership and selection while retaining Phase 3's paginated catalog management.

Seller intelligence remains Phase 5. Durable provider synchronization, scheduling and recovery remain Phase 6.

## Seller onboarding

The **Import sellers** action is available to users who can create sellers: global seller access plus `seller_manage`. Explicit marketplace grants still narrow which sellers can be imported. Ordinary assigned seller managers cannot create sellers through this workflow.

The CSV template contains these columns:

| Column | Contract |
| --- | --- |
| Store Name | Required, 2 to 255 characters |
| Seller ID | Required external identifier, 1 to 100 characters, preserved as text |
| Marketplace | Required: amazon.in, ajio or myntra; existing Amazon aliases normalize consistently |
| Email | Optional valid contact email |
| Manager IDs | Optional exact active, eligible account IDs separated by semicolons |
| Manager Emails | Optional exact active, eligible account emails separated by semicolons |

The template has a header only. It cannot accidentally create sample sellers. Files must be UTF-8 CSV, at most 2 MiB and 1,000 nonblank data records. Quoted commas, escaped quotes, quoted newlines, CRLF and UTF-8 BOM are supported. Every nonblank data record is accounted for. Invalid records remain visible with their logical source record number and corrections. Unknown, repeated or privileged headers are rejected.

Integration credentials, provider task IDs, plans and lifecycle changes are excluded from onboarding. New sellers use the existing ordinary-create defaults: Active, Starter plan, scrape limit 100 and live sync disabled. Importing does not provision a provider task or start a remote scan.

### Preview and confirmation

Upload creates a durable preview, not seller records. SQL detects both existing identities and duplicates inside the file using the database collation. Seller IDs remain globally unique across marketplaces, matching the existing schema. Manager references must resolve exactly to eligible accounts; partial-name matching is removed.

A batch is create-only and all-or-nothing. Any invalid row prevents confirmation. The UI shows normalized values, resolved managers, summary counts and paged row errors before the user confirms. The error CSV contains every issue and neutralizes spreadsheet formula prefixes.

Confirmation accepts the saved batch ID, never replacement rows from the browser. A serializable SQL transaction rechecks the current account, effective permissions, marketplace access, seller identities and manager eligibility. It also compares resolved manager IDs against the reviewed IDs, so a reassigned email cannot silently assign another account. Changed validation produces an updated INVALID preview with no new sellers.

The transaction inserts all sellers, manager mappings and the completion receipt together. Duplicate confirmations serialize on the saved batch and return the same committed receipt. A lost HTTP response can be recovered by refreshing the saved batch or reopening it from **My import history**. The UI retains its batch identity after an uncertain confirmation.

### States and visibility

States are READY, INVALID, COMPLETED, CANCELLED and EXPIRED. Previews expire after 24 hours. Each user may keep at most 20 uncompleted previews. Cancelling or expiring a preview removes its staged row payload and retains metadata. A completed import cannot be cancelled; its sellers are managed through the ordinary seller controls.

History, details, error downloads, cancellation and confirmation are owner scoped. Current marketplace access is rechecked before exposing saved data. History filters out batches containing marketplaces the owner can no longer access. Batch timestamps are explicitly UTC ISO timestamps, while created seller records retain the existing database business-clock convention.

## API

All routes below require authentication and `seller_manage`; the service also requires global seller access and current permitted marketplaces.

| Method and path | Operation |
| --- | --- |
| GET /api/sellers/imports/template | Header-only CSV template |
| POST /api/sellers/imports | Stage `{fileName, csv}` for validation |
| GET /api/sellers/imports?page=1&limit=50 | Current owner's paginated history |
| GET /api/sellers/imports/:id?page=1&limit=50 | Saved preview or result with paginated rows |
| POST /api/sellers/imports/:id/confirm | Confirm the stored valid preview |
| POST /api/sellers/imports/:id/cancel | Cancel an uncompleted preview |
| GET /api/sellers/imports/:id/errors | Complete CSV validation report |

The legacy `/api/sellers/import` endpoint returns explicit guidance to use preview and confirmation. It cannot create sellers directly from unreviewed browser rows.

## Catalog corrections

Catalog import remains a separate permission, `asinmanager_import`. Each selected-seller import checks current seller scope, permitted marketplace and active status. Amazon and Ajio file formats are supported. Unsupported marketplaces retain ordinary catalog management without offering a misleading file-import action.

The selected seller is authoritative. A product Brand value is metadata and cannot redirect writes to another seller. Explicit Seller ID, Seller Name or Marketplace columns that conflict with the selected seller reject the upload before its first write. Ajio's dedicated importer rejects non-Ajio targets. Tags imports require one seller and never load or modify another seller's matching ASIN.

The catalog dialog searches and pages active seller options on the server, hydrates a row's exact initial seller, and shows lookup failures with a retry. It no longer silently stops at the first 500 sellers. The catalog drawer uses the same import dialog as row and toolbar actions. Ajio row launches select the correct marketplace. The shared dialog revalidates access events, discards prior-scope selections and results, and suppresses late upload callbacks in both Sellers and ASIN Manager.

Global Upload requires unrestricted global seller and marketplace access as well as import permission. Its template includes explicit seller identity columns. Unique external Seller ID is preferred; fallback names must resolve unambiguously. Conflicting, paused, unsupported and duplicate seller/identifier rows are reported. Valid rows are committed in one transaction, with target sellers and catalog identities locked before mutation. A database failure rolls back the entire valid set and cannot return invented committed counts. Existing archived status and blank profile/price fields are preserved.

Manual catalog files are bounded to 10 MB and 10,000 parsed records. Results include the complete row issue list, with downloadable CSV in the dialog. Numeric validation preserves zero prices and rejects malformed amounts. CSV decoding preserves source text before release-date validation. Spreadsheet date cells preserve their calendar day across server timezones, including the 1904 workbook date system. Release-date validation rejects impossible calendar dates and keeps the first valid occurrence of a duplicated identifier. Price-history inserts include every required identity and use the database business date. Selected catalog and tags writes are transactional. Post-commit audit failures cannot turn a committed operation into an apparent upload failure. Temporary uploads have unique filenames and are removed on success and error. The legacy single-seller CSV endpoint uses the same scoped writer and no longer automatically triggers provider synchronization.

Octoparse JSON ingestion retains its existing processing service after explicit import permission, seller scope, marketplace, active-state and file-size/row-count checks. This phase does not turn provider ingestion into a durable background job or claim worker-wide race/recovery certification.

## Verification and release

The Sellers workflow retains the Phase 1 to Phase 3 native, disposable SQL and actual-App Chromium suites, then adds Phase 4 cases. New checks execute the CSV parser and HTTP contract, actual import handlers against isolated transports, and SQL transactions against a disposable database. Browser checks use the production application shell, real file selection, server preview responses, pending/failed confirmation recovery, history, access changes and desktop/mobile geometry. Review the current PR head's workflow results and screenshots for final counts and outcomes.

Apply additive migration `112_seller_import_batches.js` through the existing migration runner, then deploy backend and frontend together. It creates the durable staging/history table and indexes; it does not rewrite existing sellers or catalog rows. No new dependency, environment variable or feature flag is required.

After deployment, verify an authorized global seller manager and a restricted viewer, preview a duplicate, confirm a small valid batch, reopen its receipt, download an error report and check an Ajio import entry. Use controlled test identities for writes. Record the deployed commit separately from CI results.

Rollback backend and frontend together to the previous release if needed. Keep migration 112 and its receipts so completed imports remain auditable. Rolling back code does not delete sellers created through a completed import.

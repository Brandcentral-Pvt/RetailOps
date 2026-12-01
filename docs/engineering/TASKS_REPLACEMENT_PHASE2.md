# Tasks replacement Phase 2: Template Studio (draft implementation)

Based on Phase 1 head d0b57fc's parent de46c826c1107b9a9ccf84e81b2e70cf8b8d3b24. This is a stacked draft PR until Phase 1 is merged and verified. The new Studio uses the same PEMS identity and version table. No production activation, scheduler, provider requests or employee execution are introduced.

## Implemented

- Atomic inactive template identity and first version; separate version creation, bounded version library, revision-CAS edit and immutable publication.
- Global task-management capability is freshly resolved in transactions. Preview and publication revalidate the assignee's eligible explicit seller portfolio and independent reviewer coverage. No cache on Studio responses.
- Built-in STANDARD_V1 and GUIDED_V1 layouts, typed activities and fields; no remote components or executable definitions. The preview renders a read-only representation of the selected layout and server plan.
- Optional manual/daily/weekly IANA time-zone and local time configuration is pinned in the immutable definition. No recurrence is activated.
- Migration 116 prevents legacy activation or unpinned task generation for any versioned template, including drafts. Migration 115 is a prerequisite. Existing OOS and unversioned tasks remain on their old path.
- Native definition/schedule tests, disposable SQL test expansion and frontend build workflow.

## Still required before Phase 2 exit

- Run and inspect all CI jobs on exact head; exercise Studio in an authenticated non-production browser and verify responsive layouts, permission revocation, and full conflict/rework experience.
- Expand acceptance for two distinct published templates, concurrent publish, invalid scope and invalid definitions. Verify old instance pin remains intact.
- Existing user picker is only a convenience; server validates current active identities and coverage. Dedicated merchant mapping and Buy Box renderer belong to Phase 4; unsupported actions are not enabled. Conditional publication remains blocked until Phase 3 implementation.
- Confirm business choices about brand-level mapping, role-based assignment, reviewer hierarchy and schedule policies. Current configuration is explicit users, Amazon India, and independent reviewer. No claim of production readiness.

Keep PEMS_REPLACEMENT_FOUNDATION_ENABLED disabled in production. Foundation admission remains explicitly blocked in production even when flags are set. The new Studio appears only when the server reports that the non-production foundation gate and authorization are available.

# R17: Tasks endpoint acceptance

Baseline: R16 PR #384, head 51d3bc580e5bb0b7ebb9a5ea3d9f22e225bb977e. The new workspace is staged; no production flags or database records are changed.

## Inventory and guarantees

168 explicit method/path entries across 12 canonical routers plus seller directory. The reviewed fixture `backend/testUtils/r17EndpointInventory.json` records required route grants and intended service dispatch. CI compares the inventory against actual Express route stacks. The matrix uses synthetic authentication and mocked service returns to test routing, role denial, injection, command receipt checks, request identity, binary evidence, response envelopes and error sanitation. It does not represent successful domain execution of every endpoint. Resource ownership, current permission re-resolution and business-specific validation remain authoritative in production services. No fallback to legacy routes is introduced.

Common clean-namespace checks run after exact authorization: scalar nonduplicated query parameters, bounded pages, internal route IDs, no query on mutations, JSON object and media type, exact idempotency key and numeric revision; workbook multipart uses the existing bounded importer. The shared response layer handles malformed JSON/URI and errors before handlers, refuses success without a data envelope, and keeps private no-store headers. Binary evidence remains an authorized attachment. Unexpected internal/database errors are sanitized.

Database transactions retry only confirmed pre-commit deadlocks (at most three attempts). Uncertain commit acknowledgement returns a specific 503; clients must retain the original receipt, not generate a new command identity. Existing business constraints, rollback and SQL triggers remain intact.

The seller directory supports explicit page, limit and literal search in one serializable transaction, with current task and marketplace permissions, total and hasMore. The old no-argument array contract remains bounded and fails rather than truncates; migrating all specialist selectors to paginated UX is an R19 task.

## Verification

Dedicated CI runs the 168-route transport matrix, existing client/core HTTP regressions, transaction tests, clean build and the R2-R15 disposable SQL matrix. Actual HTTP-to-SQL tests use existing R2, R10 and R14 fixtures to test idempotent draft writes, permission revocation, PO import and independent review, scoped operational pagination/export and seller-directory pagination. Other specialist happy paths are tested in their existing real SQL service suites; a fully authenticated live HTTP exercise of every endpoint and real source/provider acceptance are not established by mocks. Do not mark R17 certified until latest-head CI results have been reviewed. R18 still owns account-specific Amazon processes, recurring dispatch and live recovery proof.

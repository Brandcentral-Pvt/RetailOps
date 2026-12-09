# Task workflow demo work areas

Open Tasks / Operations Center / Workflows and choose **Preview work area**. All fourteen canonical profiles now mount the exact specialist TaskDetailWork renderer used by production task details, through the shared taskWorkRenderers registry. The generic sample table from the first demo release is no longer rendered.

The existing filters, table columns, selection, action buttons, details, forms, tabs, and specialist work controls are supplied by the existing live components. Synthetic API response fixtures cover Buy Box, stock, ASP, support, seller communication, DF, PO, management, manual/bulk listing, Top ASIN, GMS analysis and both reports. The employee-work scenario is already in progress so users can see how they would perform the work. The review guidance describes what an independent reviewer checks.

## Isolation
- A preview is a separate component branch and never mounts the actual specialist assignment page or a live task detail loader. The current route still rejects an invalid profile, a mixed live task ID or a missing grant.
- The scoped WorkflowApiContext supplies a browser-local transport. In ordinary live work it supplies the existing production transport. All specialist components and their nested work drawers use the scope. No global fetch interception, shared API mutation, fake authentication, backend demo task or database seed is used.
- The demo transport accepts only its exact sample task ID. Unknown methods fail closed and never fall back to the network. Actual submission, approval, capture, evidence upload, real provider verification and delivery are intentionally unavailable.
- Supported work-note, resolution, ASP, inventory, conversation, selected shipment/PO milestones, listing follow-up/processing, report composition and wallet-observation updates affect only the current memory session. Reset or close discards them. A synthetic observation is not a certified outcome.
- Buy Box search, all filter controls, checkboxes and local CSV/JSON/XLSX downloads use the same demo population. The workbook is clearly marked demo-only and bulk apply is not simulated.
- Demo details suppress external Amazon/Inventory links. Drawers carry a demo warning. Do not input real customer/seller records. The shared task table keeps current responsive behavior.

## Release
No migrations or environment changes. Run the native workflowDemo tests and existing Tasks R19 Playwright acceptance, which now asserts the actual specialist controls, local Buy Box resolution and export, reset, restricted URLs and absence of specialist API requests. Full live work behavior continues to be covered by the existing specialist regression suites.

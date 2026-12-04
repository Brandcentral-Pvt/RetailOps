# Daily Operations Master template setup

The original trainer XLSX was unavailable in this session. The reviewed CSV export at backend/__tests__/fixtures/dailyOpsMaster.csv contains all 92 source rows and populated SOP text. It is copied into runtime source data, with the audited G45 terminal space restored in normalized data as in the existing R3 fixture. Provenance records the CSV and its actual hash, not the original XLSX hash.

The loader maps 14 profiles under 13 task IDs, keeps distinct DLY-0012 report identities, source priority, every original cell and the merged F42:F43 continuation. The 92 rows produce 91 editable activities. Long titles retain full wording in instructions. Missing SOPs stay blank. Required steps, typed outcomes, dependencies, deadlines, user assignment and data verification policies are not inferred.

## Use

Open Task Templates, choose Prepare all 14 templates, review activities, then Save all 14 templates. Current global task-manager access and the existing SQL transaction/receipt path are required. SQL stores template identities, versions, source snapshots, import ledger and audit records. The CSV is input, not database replacement. When an old import already has the unique empty source snapshot, the populated draft references that preserved snapshot. Earlier edits and published versions remain untouched. Existing single unaliased canonical identity can receive a new version; multiple ambiguous identities block preparation. Repeat requests reuse saved versions and uncertain requests retain their receipt. No assignments or schedules are created.

The clean editor provides Task details, Activities, Work settings and Review & history, with technical fields under extra settings. Required specialist configuration and authorization remain unchanged. Normal workbook upload remains available for a revised source.

## Release

Source tests reconcile the CSV to the existing workbook fixture. Disposable SQL tests read back all 91 activities and verify original source, existing versions and idempotence. Browser tests cover the simplified workflow with mocked responses. An authorized manager must perform the save on the target database after deployment; the PR alone does not create live templates. No production state or settings changed. The prior R21 changes and latest acceptance checks must pass before release.

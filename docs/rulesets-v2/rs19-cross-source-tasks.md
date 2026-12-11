# RS19.2 - Cross-source task generation

Extends RS19.1 combined reporting sources to the existing CREATE_TASK action, without adding a scheduler or task writer.

## Supported sources and workflow
- CATALOG_INVENTORY: catalog stock/availability plus published inventory evidence.
- CATALOG_GMS: catalog product conditions plus complete GMS reporting windows.
- CATALOG_ADS: catalog product conditions plus complete advertising reporting windows.
- Use a published seller-scoped MANAGEMENT_REQUEST task template. Specialized BUY_BOX_RECOVERY and other workflow profiles are not enabled for these combined sources. Existing single-source rules and their supported workflows are unchanged.
- Selected sellers and ALL_ASSIGNED are supported. ALL_ASSIGNED resolves current ownership and eligible reviewing supervisors at execution, groups only matching sellers with the same assignment pair, and reports skipped routes. Existing 200-item and 20-seller task limits apply. Manual execution and separately approved ongoing schedules use the canonical engine. Post-sync remains restricted to the existing single-catalog source contract.
- Existing optional task notification behavior is unchanged. Standalone SEND_ALERT on combined sources remains deferred.

## Safety
The template options endpoint accepts an optional source only for task templates, verifies that source's permissions, and filters eligible template profiles before pagination. The canonical prepare path independently checks the actual published template profile, so a crafted request cannot bypass the picker. Create/save, publish/activate, preview, preflight, trigger approval, and execution use the existing authorization/admission checks. Combined sources cannot enter the specialized Buy Box candidate path.
Current stored catalog evidence is not historical or live proof; secondary dates apply to the report only. Existing three-valued AND/OR semantics remain: an overall UNKNOWN verdict does not open or close a rule incident; an explicit missing-value condition or a decisive OR branch can still match by design. New matches use existing atomic task/receipt persistence; repeated matching incidents reuse their existing task. A definite nonmatch can end a rule incident, not certify recovery or complete the employee's work. Task details keep the existing scoped product identities; protected source metrics remain in authorized run evidence.

## Acceptance
- Focused V8 checks against committed model, contract and evaluator passed (8 checks using mock SQL records and SQL helper stubs).
- Added real SQL task lifecycle acceptance for all three sources, repeat receipts, missing evidence, restored match, new episode, source permission denial, restricted template selection, employee isolation, and dynamic scheduled grouping. Ordinary SQL regression runs this fixture; the separate large-workload smoke remains unchanged.
- Added editor, template endpoint, receipt and workflow-gate tests; corrected the RS19.1 browser test's Data source accessible name. Full Node, SQL, browser and deployment validation remain required.
- No new migration, environment variable, production activation, data modification or scheduler is introduced. Additional specialized workflow integration remains later work.

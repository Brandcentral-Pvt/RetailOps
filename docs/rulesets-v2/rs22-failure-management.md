# RS22.1: Automation failure visibility and safe retry control

## Scope

Extends the canonical product-rule dispatcher and the existing Rulesets Automation Control Center. No new scheduler, task writer, database migration or environment flag. The existing durable occurrence and run identities, lease fences, transaction boundaries, retry limits and approvals are preserved.

## Operator workflow

1. Open Rulesets > Automation overview > Automatic execution issues.
2. Inspect the current generation's failed, missed (late-start deadline), and pending retry occurrences. An occurrence can fail before any canonical run exists. The overview counts rules with recorded issues, not individual failed sellers or unresolved incidents. Older failures in the current generation remain visible even after a subsequent successful occurrence. Superseded generations are not exposed by this view.
3. Open the filtered automatic history for the rule. Review the recorded reason, attempt count and next eligible attempt time.
4. If an existing retry is waiting and still eligible, an authorized manager can confirm Retry now. This only advances AvailableAtUtc, without resetting counters, changing deadlines, creating a new run request or writing tasks. A worker must still claim and execute the same approved occurrence. A repeated command with the same generation and attempts is harmless while that occurrence remains pending; a stale command after claim or completion is rejected.

## Security and release gates

The new endpoint requires rules_view and rules_manage and the existing service-level global, source and task permissions. Both the requester and original approving manager must retain the relevant access. The binding generation, activation, version, calendar revision and exact occurrence attempt are checked. A paused/stopped rule, disabled dispatcher, missed unadmitted deadline, exhausted budget, completed/terminal occurrence or nonretryable attached run cannot be reopened. Execution still checks current seller ownership, supervisor routing, task admission and idempotency. Manual retries of canonical manual runs retain their existing path.

Backend and frontend must be deployed from the same release. Old overview responses do not expose the new filter; old history responses do not expose the retry action. Run the Rulesets V2 regression workflow, R20/R21 release acceptance and broader CI before merge/deployment. Verify production on authorized test rules without forcing real seller tasks to fail.

## Remaining RS22 work

- Extend failure management to native R18 recurring workflow occurrences and their per-seller outcomes.
- Add an explicit durable operator retry audit/receipt and deduplicated escalation delivery using the current authorized routing and private notification mechanisms. A global product-rule failure may lack an attributable seller or supervisor; never invent one or send an escalation to an arbitrary recipient.
- Provide a consolidated seller-level failure and escalation queue across both schedulers. Existing product-rule run details already expose recorded skipped-seller reasons; this change does not manufacture seller attribution for failed runs.
- Resolve inherited CI blockers and complete real SQL/browser/production verification.

Focused V8 checks exercise the actual retry service with mocked dependencies. SQL Server and browser acceptance are included in CI, not claimed as locally executed.

# RS17: Buy Box run failure repair

## Confirmed repository defects

A large catalog rule previously rejected more than 50,000 rows with RULES_INVALID_INPUT even if only a few ASINs were affected. Additionally, migration 150 limited durable run totals and item ordinals to 10,000 while the evaluator allowed 50,000. These are confirmed code defects, not proof of the production request's exact root cause.

Buy Box recovery task rules now evaluate recorded competing offers and open incidents for the specific rule. Owned and unknown offers without a tracked incident do not create new tasks. An open incident is rechecked even after recovery or loss of source evidence; UNKNOWN never resolves it. The same merchant policy applies to fixed and dynamic seller scope. Other sources retain their full-catalog semantics. Preview is a bounded sample of losses and does not include historical open incidents; the UI states this explicitly.

Migration 157 aligns storage with the existing 50,000 candidate limit and retains count consistency, immutable evidence, seller ownership checks, task admission and duplicate protections. A rule over that safety boundary fails with RULES_PORTFOLIO_LIMIT instead of silently truncating. A fixed seller selection missing an approved merchant mapping fails with RULES_TASK_MERCHANT_MAPPING_MISSING. No rule definitions, approvals or automation flags are changed.

## Production acceptance

After CI and deployment, run `node scripts/checkRulesetsReadiness.js` from backend. Confirm migration 157 is applied, then open the Buy Box rule's saved published version and preview it. Start one new manual run after verifying prior run history. Check matching products, assigned employee and supervisor, affected ASINs, receipt reuse on a later run and no false recovery from missing evidence.

A 502 response from /api/auth/me is an upstream service error, not a rule validation error. Collect PM2 API process status, API logs and nginx error logs near the event. Check restart, memory exhaustion, refused connection and upstream timeout messages. No proxy settings or authentication restrictions were changed. This patch does not certify that the 502 was caused by Rulesets or that production infrastructure is healthy.

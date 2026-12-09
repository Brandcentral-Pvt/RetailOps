# Rulesets execution and automatic dispatch hotfix

## Regression
The execution-budget wrapper passed the deadline callback as the first argument of the business transaction callback. This meant manual and automatic admission failed before normal SQL work with `tx.request is not a function`. The wrapper now supplies the actual transaction as its first argument and the deadline checker as its second. Transaction identity, SQL cancellation and atomic task/evidence writes are unchanged.

The real SQL report and task execution acceptance tests now inject the bounded execution pool dependency, so CI exercises the production branch as well as the fallback tests. Existing automatic request identities remain internal and cannot be submitted as manual run requests.

## Production dispatch
After targeted Rulesets regression tests pass, deploy the hotfix and confirm a manual run commits successfully. Check the effective settings on every API worker, not only the .env file:

`AUTOMATION_ENABLED=true` and `RULES_V2_DISPATCH_ENABLED=true`

The global switch affects other jobs. Preserve an intentionally disabled global switch until the deployment administrator authorizes its activation. Set the Rulesets switch in the deployment environment, and reload/restart the API with updated environment. Example for a deployment already using global automation:

```bash
cd /var/www/retail-ops/backend
# Persist RULES_V2_DISPATCH_ENABLED=true in the actual deployment .env/config.
RULES_V2_DISPATCH_ENABLED=true pm2 restart retailops-api --update-env
node scripts/checkRulesetsReadiness.js
pm2 logs retailops-api --lines 200 --nostream | grep -E 'Rulesets automatic dispatch|Rulesets execution stage|Rulesets request failed'
```

The primary worker logs whether dispatch is started or disabled, and logs the number of processed occurrences. A processed occurrence is not necessarily successful; check its status and linked run. An active published rule must also have a current, enabled trigger approval. Neither setting automatically activates a draft or approves a trigger. Ongoing schedules retain their existing recurrence and stop controls; old missed slots are not replayed outside their approved grace. After-sync remains limited to one supported Amazon catalog seller.

## Release gate
No schema migration. Do not bypass the Rulesets SQL/lifecycle and workspace CI checks. Verify the original manual run result and one approved due scheduled or post-sync occurrence with correct employee/supervisor assignment. Production server access is not available through the repository connector.

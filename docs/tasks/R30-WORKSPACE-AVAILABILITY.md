# R30: Restore the canonical Tasks workspace

## Incident

R29 made the new Tasks UI the only operational workspace. My Tasks, Operations Center, Review Queue and Task Reports share the R14 status API. Its former default-off flag caused a blank workspace when deployment configuration omitted the setting. The production environment example had no R14 setting. Recurring admission has a separate gate. The Docker deep-health regression was independently traced to the Redis PING function being defined but not exported.

The read workspace now defaults on when its flag is absent. Exact true enables it, false explicitly pauses it, and malformed values fail closed. Current actor, full seller scope, SQL migration/index checks and specialist execution gates remain unchanged. Recurring admission stays opt-in. Malformed API status is an error, not a disabled feature. A disabled scheduler does not claim that there are no saved schedules.

## Production recovery

Run as the existing PM2 service/deployment user, using the real backend environment. Never replace .env with an example.

    cd /var/www/retail-ops/backend
    node scripts/tasksWorkspaceConfig.js inspect workspace
    node scripts/tasksWorkspaceConfig.js enable workspace

The explicit enable command checks live schema and runtime guards, modifies only the allowlisted setting, makes a private ignored backup, and prints the exact reload command. For the configured PM2 application:

    TASKS_R14_OPERATIONS_ENABLED=true pm2 reload retailops-api --update-env

The reload applies the exact flag, rather than relying on a potentially stale PM2 environment. Verify authenticated /api/tasks-workspace/r14/operations/status returns enabled:true; then exercise My Tasks, Operations Center, Review Queue and Task Reports as their real authorized users. On the existing R29 release, the same recovery flag can be set manually in the actual backend .env and the reload command used immediately. Missing migrations must be repaired normally, not marked applied manually.

## Controlled workflow activation

After visibility is restored:

    node scripts/tasksWorkspaceConfig.js inspect manual
    node scripts/tasksWorkspaceConfig.js enable manual

Manual enables Management Requests, business calendar, template authoring and runtime checks. Configure the real approved ClamAV Unix socket first; the utility checks it and the OPEN runtime before enabling execution. Use the printed reloadCommand and verify a saved/published DLY-009 version, manual and custom assignments, employee activities, evidence upload, submission, independent supervisor review and denied cross-user access.

    node scripts/tasksWorkspaceConfig.js inspect recurring
    node scripts/tasksWorkspaceConfig.js enable recurring

Recurring adds approved schedules and private attention worker activation after the R4 lifecycle is accepted. Pending prior schedule slots require review and explicit --approve-existing-work acknowledgement; no new plan is created by this utility. The all-manual and all-recurring modes add the existing specialist execution flags covering all 14 profiles after real account-level acceptance. Enabling Buy Box can start its existing verification worker, so pending jobs require explicit review as well. Trusted marketplace proof, R6 verification, generic staging runtime, global automation and legacy retirement are deliberately excluded from activation. No source/provider is certified by changing a boolean.

The production deployment script now checks workspace readiness after normal migrations and before reload. A deliberately paused or incomplete workspace blocks this release check; restore reviewed configuration first. No secrets are printed or transferred. The utility cannot inspect another PM2 process's inherited environment, and does not run PM2 or change database tasks. Use authenticated live status after reload as authority. Existing release gates are not weakened.

## Verification

Native regression tests cover availability, explicit maintenance, separation of flags, preflight, private backup and real shared Redis PING. SQL integration tests cover actual default-on status with employee/manager authorization and explicit pause. Browser regressions distinguish malformed status from maintenance, and avoid invented empty schedule history. Full CI and live seller UAT remain required. The current work cannot certify deployed configuration, provider proof or the evidence scanner, and inherited lint and legacy browser-suite failures remain blockers.

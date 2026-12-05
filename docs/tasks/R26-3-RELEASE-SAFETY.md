# R26.3 release safety and recovery

The old deployment workflow ran on any main push, trusted a new ssh-keyscan response, reset to the latest main, and attempted rollback to an assumed previous commit even when authentication failed. The replacement runs only after successful CI for the exact current main SHA. Manual dispatch is subject to the same gate. It requires frontend, backend, audit, disposable database startup and the three R21 acceptance jobs. It rechecks main after environment approval and on the VPS. No SSH key is used by PR checks.

## Required production configuration
* SSH_PRIVATE_KEY: valid, dedicated unencrypted OpenSSH deployment private key with actual newlines. Verify the matching public key on the VPS. Rotate the broken key if provenance is uncertain. Never share its content.
* SSH_KNOWN_HOSTS: independently verified server host key for DEPLOY_HOST.
* DEPLOY_HOST and DEPLOY_USER: existing authorized endpoint and account.
* DEPLOY_PM2_APP: actual existing backend process name. No guessing or creating a new process.
* DEPLOY_PATH: existing clean git checkout (default /var/www/retail-ops).
* DEPLOY_HEALTH_URL: existing HTTPS API health endpoint ending in /api/health.

Confirm the normal production database backup and recovery plan before approval. Key format validation cannot repair an invalid secret or prove that the server authorizes its public key.

## Failure and recovery
A failed CI, key validation or preflight cannot reset the VPS. The SSH script rejects dirty tracked files, non-main, incorrect Node major, missing PM2 app, non-fast-forward or stale main. It records the previous SHA before advancing. A failure after migration starts requires operator-reviewed forward repair or coordinated restoration; schema migrations cannot be assumed reversible. No database restoration or guessed git rollback runs automatically. The backend readiness check is not certification of a separately hosted frontend.

## Database bootstrap
Set SQL Server indexed-view/filtered-index session options explicitly and pass sqlcmd -I so the disposable smoke test initializes the real base schema. No skipped migrations or forged receipts.

This phase does not claim live production certification. Deployment secrets and real environment verification require an authorized operator. Keep R27 blocked until release gates are green.

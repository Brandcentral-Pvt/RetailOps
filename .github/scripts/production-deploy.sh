#!/usr/bin/env bash
set -euo pipefail
key="$RUNNER_TEMP/retailops-deploy-key"
hosts="$RUNNER_TEMP/retailops-known-hosts"
fail(){ printf '::error::%s\n' "$1" >&2; exit 1; }
validate_settings(){
  [[ "${DEPLOY_BRANCH:-}" == main || "${DEPLOY_BRANCH:-}" == develop ]] || fail 'DEPLOY_BRANCH must be main or develop.'
  [[ "${DEPLOY_HOST:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || fail 'DEPLOY_HOST is missing or invalid.'
  [[ "${DEPLOY_USER:-}" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]] || fail 'DEPLOY_USER is missing or invalid.'
  [[ "${DEPLOY_PM2_APP:-}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || fail 'Set DEPLOY_PM2_APP to the existing verified PM2 process name.'
  [[ "${DEPLOY_PATH:-}" =~ ^/[A-Za-z0-9_./-]+$ ]] && [[ "$DEPLOY_PATH" != *..* ]] || fail 'DEPLOY_PATH is invalid.'
  [[ "${DEPLOY_HEALTH_URL:-}" =~ ^https://[A-Za-z0-9][A-Za-z0-9.:-]*/api/health$ ]] || fail 'Set DEPLOY_HEALTH_URL to the existing HTTPS API health endpoint.'
}
case "${1:-}" in
  validate)
    validate_settings
    [[ -n "${SSH_PRIVATE_KEY:-}" ]] || fail 'SSH_PRIVATE_KEY is missing.'
    [[ -n "${SSH_KNOWN_HOSTS:-}" ]] || fail 'SSH_KNOWN_HOSTS is missing. Pin the independently verified server host key.'
    umask 077
    printf '%s\n' "$SSH_PRIVATE_KEY" | tr -d '\r' > "$key"
    printf '%s\n' "$SSH_KNOWN_HOSTS" | tr -d '\r' > "$hosts"
    chmod 600 "$key" "$hosts"
    ssh-keygen -y -P '' -f "$key" >/dev/null 2>&1 || fail 'SSH_PRIVATE_KEY is not a valid unencrypted deploy private key. Replace the secret; never share the key in chat.'
    ssh-keygen -F "$DEPLOY_HOST" -f "$hosts" >/dev/null 2>&1 || fail 'Pinned SSH host key does not match DEPLOY_HOST.'
    echo 'Deployment configuration and SSH key format validated.'
    ;;
  deploy)
    validate_settings
    [[ "${TARGET_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || fail 'Invalid approved commit.'
    [[ -s "$key" && -s "$hosts" ]] || fail 'SSH preflight was not completed.'
    queue_approval="${QUEUE_MIGRATION_APPROVED_SHA:-none}"
    [[ "$queue_approval" == none || "$queue_approval" =~ ^[0-9a-f]{40}$ ]] || fail 'Invalid queue migration approval SHA.'
    ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$hosts" -o ConnectTimeout=15 -i "$key" \
      "$DEPLOY_USER@$DEPLOY_HOST" bash -s -- "$TARGET_SHA" "$DEPLOY_PATH" "$DEPLOY_PM2_APP" "$queue_approval" "$DEPLOY_BRANCH" <<'REMOTE'
set -euo pipefail
target="$1"; path="$2"; app="$3"; queue_approval="$4"; branch="$5"
[[ "$branch" == main || "$branch" == develop ]]
cd "$path"
test "$(git rev-parse --is-inside-work-tree)" = true
test "$(git symbolic-ref --short HEAD)" = "$branch"
git diff --quiet && git diff --cached --quiet || { echo 'Tracked local changes: deployment refused.' >&2; exit 1; }
command -v node >/dev/null
command -v pm2 >/dev/null
test "$(node -p 'process.versions.node.split(".")[0]')" = 22
pm2 describe "$app" >/dev/null 2>&1 || { echo 'Configured PM2 application does not exist.' >&2; exit 1; }
git fetch origin "refs/heads/$branch:refs/remotes/origin/$branch"
test "$(git rev-parse "refs/remotes/origin/$branch")" = "$target"
previous="$(git rev-parse HEAD)"
git merge-base --is-ancestor "$previous" "$target"
# Major queue format upgrades require a separately approved production drain/backup plan.
old_bull="$(git show "$previous:backend/package-lock.json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).packages?.["node_modules/bull"]?.version || "unknown"')"
new_bull="$(git show "$target:backend/package-lock.json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).packages?.["node_modules/bull"]?.version || "unknown"')"
if [[ "${old_bull%%.*}" != "${new_bull%%.*}" || "$old_bull" == unknown || "$new_bull" == unknown ]]; then
  [[ "$queue_approval" == "$target" ]] || { echo 'Queue major migration requires exact SHA approval after operator drain/backup verification; deployment refused.' >&2; exit 1; }
fi
echo "Previous release: $previous; target: $target"
trap 'echo "Deployment interrupted; previous release $previous. Review migration state before rollback." >&2' ERR
git merge --ff-only "$target"
test "$(git rev-parse HEAD)" = "$target"
cd backend
npm ci --omit=dev --no-audit --no-fund
npm run migrate
node scripts/repairGmsSchema.js --check
# The canonical-only Tasks release must not silently ship a disabled read workspace.
node scripts/tasksWorkspaceConfig.js inspect workspace
mkdir -p logs uploads/exports uploads/temp
pm2 reload "$app" --update-env
pm2 save
test "$(git rev-parse HEAD)" = "$target"
echo "Backend code and PM2 reload completed for $target"
REMOTE
    ready=false
    for attempt in $(seq 1 12); do
      if curl --fail --silent --show-error --max-time 10 "$DEPLOY_HEALTH_URL/readiness" | jq -e '.status == "ready"' >/dev/null \
        && curl --fail --silent --show-error --max-time 10 "$DEPLOY_HEALTH_URL/gms" >/dev/null; then
        ready=true
        break
      fi
      sleep 5
    done
    [[ "$ready" == true ]] || fail 'API/database or GMS readiness failed. Review deployed revision and migration state.'
    ;;
  *) fail 'Use validate or deploy.';;
esac

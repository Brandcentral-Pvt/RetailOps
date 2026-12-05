#!/usr/bin/env bash
# CI only. Do not reuse production credentials or a real database.
set -euo pipefail
image="${1:?built backend image required}"
network=retailops-ci-smoke
db=retailops-ci-sql
redis=retailops-ci-redis
app=retailops-ci-backend

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker logs --tail 160 "$app" 2>&1 || true
    docker logs --tail 80 "$db" 2>&1 || true
  fi
  docker rm -f "$app" "$redis" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

password="CiOnly_$(openssl rand -hex 18)_Aa9!"
jwt="$(openssl rand -hex 32)"
refresh="$(openssl rand -hex 32)"
printf '::add-mask::%s\n' "$password" "$jwt" "$refresh"

docker network create "$network" >/dev/null
docker run -d --name "$db" --network "$network" \
  -e ACCEPT_EULA=Y -e MSSQL_PID=Developer \
  -e MSSQL_SA_PASSWORD="$password" \
  mcr.microsoft.com/mssql/server:2022-latest >/dev/null
docker run -d --name "$redis" --network "$network" redis:7-alpine >/dev/null

# The currently supported SQL Server images provide tools18. Older images
# may expose the prior tools path, so select the installed client explicitly.
sqlcmd=''
for _ in $(seq 1 90); do
  if docker exec "$db" test -x /opt/mssql-tools18/bin/sqlcmd; then
    sqlcmd=/opt/mssql-tools18/bin/sqlcmd
  elif docker exec "$db" test -x /opt/mssql-tools/bin/sqlcmd; then
    sqlcmd=/opt/mssql-tools/bin/sqlcmd
  fi
  if [ -n "$sqlcmd" ] && docker exec -e SQLCMDPASSWORD="$password" "$db" "$sqlcmd" -C -S localhost -U sa -b -l 3 -Q 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$db")" != true ]; then
    echo 'SQL Server container exited before readiness' >&2
    exit 1
  fi
  sleep 2
done
[ -n "$sqlcmd" ]
docker exec -e SQLCMDPASSWORD="$password" "$db" "$sqlcmd" -C -S localhost -U sa -b -l 5 -Q 'SELECT 1' >/dev/null
docker exec "$redis" redis-cli ping | grep -qx PONG
# Exercise the production queue wrapper against disposable Redis before boot.
timeout 90s docker run --rm --network "$network" \
  -e REDIS_URL="redis://$redis:6379" -e QUEUE_PREFIX=retailops-ci:compat \
  "$image" node scripts/verifyBullCompatibility.js

# Bootstrap the repository's base schema; the backend must then apply every
# pending migration before binding the HTTP listener.
docker cp init-database.sql "$db:/tmp/retailops-init.sql"
docker exec -e SQLCMDPASSWORD="$password" "$db" "$sqlcmd" -C -S localhost -U sa -b -I -i /tmp/retailops-init.sql
docker run -d --name "$app" --network "$network" -p 127.0.0.1:3001:3001 \
  -e NODE_ENV=production -e PORT=3001 \
  -e DB_USER=sa -e DB_PASSWORD="$password" -e DB_SERVER="$db" \
  -e DB_NAME=RetailOps -e DB_PORT=1433 -e DB_POOL_MIN=0 -e DB_POOL_MAX=12 \
  -e DB_ENCRYPT=false -e DB_TRUST_SERVER_CERT=true \
  -e JWT_SECRET="$jwt" -e JWT_REFRESH_SECRET="$refresh" \
  -e REDIS_URL="redis://$redis:6379" -e AUTOMATION_ENABLED=false \
  -e RUN_MIGRATIONS_ON_STARTUP=true \
  "$image" >/dev/null

# The disposable backend runs in production mode behind a simulated local TLS
# terminator. A plain HTTP request receives a 301, which curl --fail accepts.
# Require the actual endpoint's HTTP 200 and readiness JSON, never a redirect.
ready=false
for _ in $(seq 1 180); do
  if http_status="$(curl --noproxy '*' --silent --max-time 5 -H 'X-Forwarded-Proto: https' \
    -o /tmp/retailops-ci-ready.json -w '%{http_code}' http://127.0.0.1:3001/api/health/readiness)" &&
    [ "$http_status" = 200 ] &&
    jq -e '.status == "ready"' /tmp/retailops-ci-ready.json >/dev/null 2>&1; then
    ready=true
    break
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$app")" != true ]; then
    echo 'Backend exited before database readiness' >&2
    exit 1
  fi
  sleep 2
done
if [ "$ready" != true ]; then
  echo "Backend did not reach database readiness (last HTTP status: ${http_status:-none})" >&2
  exit 1
fi
# Verify the production HTTPS redirect still works without the simulated proxy.
plain_status="$(curl --noproxy '*' --silent --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health/readiness)"
[ "$plain_status" = 301 ] || { echo "Expected plain HTTP redirect; received $plain_status" >&2; exit 1; }
# Require SQL and Redis connectivity through the actual runtime health probe.
deep_ready=false
for _ in $(seq 1 30); do
  if docker exec "$app" node /app/backend/scripts/dockerHealthcheck.js; then
    deep_ready=true
    break
  fi
  sleep 2
done
[ "$deep_ready" = true ] || { echo 'SQL/Redis deep health did not become ready' >&2; exit 1; }
# Do not treat an HTTP response alone as proof that the R26 repair was applied.
docker exec -e SQLCMDPASSWORD="$password" "$db" "$sqlcmd" -C -S localhost -U sa -d RetailOps -b -Q "
IF NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='145_tasks_attention.js')
  THROW 53901, 'Migration 145 was not recorded.', 1;
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionCycles','U') AND name='CK_TaskAttentionCycle_RevisionOrder' AND parent_column_id=0 AND is_disabled=0 AND is_not_trusted=0)
  THROW 53901, 'R26 revision constraint is not trusted.', 1;
SELECT 'Startup migration and SQL readiness verified' Result;
"

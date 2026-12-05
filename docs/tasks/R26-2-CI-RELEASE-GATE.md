# R26.2 repository CI release-gate repair

The previous general CI workflow had invalid YAML: an unquoted GitHub expression inside a flow-style mapping. The observed main push run failed before any job was created. The repaired workflow uses block YAML and Node 22, matching the backend image. It calls the actual configured frontend test scripts and Jest's installed default reporter, uploads real results, and no longer suppresses JavaScript syntax or security-audit failures.

The Docker smoke job starts a disposable SQL Server and Redis on an isolated Docker network, applies the checked-in base schema, and starts the production image with generated CI-only credentials. It requires the real database readiness endpoint plus the migration 145 receipt and trusted R26 revision constraint. All containers and the network are cleaned up even after a failure. The smoke job depends on the R26.1 migration repair being included in the tested revision.

This PR restores executable release gates; it does not make the broader repository lint, typecheck, dependency audit or startup checks automatically pass. Any failures surfaced by these now-executable jobs must be resolved before final production certification. No production deployment, secret or database is accessed by the workflow. Existing feature-specific SQL and browser acceptance workflows remain in place.

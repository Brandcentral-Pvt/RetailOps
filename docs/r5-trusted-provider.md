# R5 trusted recovery provider

The production worker can call a separately approved HTTPS Featured Offer observation service. This repository does not provision that upstream service. Do not enable the adapter against an arbitrary endpoint, cached catalog response or an endpoint that invents observation timestamps.

Server-only environment settings:

- TASKS_R5_BUY_BOX_ENABLED=true
- TASKS_R5_TRUSTED_PROVIDER_ENABLED=true
- TASKS_R5_PROOF_PROVIDER_URL: approved HTTPS endpoint
- TASKS_R5_PROOF_PROVIDER_TOKEN: server-held bearer credential

The endpoint receives a POST with nonce, context (CREATORS_DEFAULT_IN), marketplace (amazon.in), asinCode, sellerId, catalogId and requestStartedAtUtc. It must echo those fields exactly and return providerRequestId (unique per actual provider request), observedAtUtc (actual fresh provider observation time, UTC ISO with milliseconds), kind (MARKED_WINNER or NO_FEATURED_OFFER), and winnerMerchantId (exact uppercase ID or null for explicit no offer). An HTTP success alone never certifies recovery. The source must be independently reviewed for freshness, authorization, scope, and exact winner identity before configuration.

The adapter rejects stale, missing, mismatched or ambiguous data; worker retry and escalation rules remain intact. Existing pinned merchant arrays are immutable. New managed monitoring tasks pin the four vendor IDs used by RetailOps catalog ownership. Older items with empty arrays require authorized replacement/reassignment or a separately reviewed migration; this change does not rewrite history. Configuration availability is not a live provider health check. Validate against a real authorized ASIN before relying on automatic recovery.

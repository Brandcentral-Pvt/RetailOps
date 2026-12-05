# Sidebar S1: permission-driven navigation foundation

## Scope

The current application shell remains in place. The shared navigation registry defines the 58 protected route policies and 27 unique menu destinations, with exact segment matching and explicit compatibility aliases. The sidebar uses server-provided effective grants, not role-name shortcuts. ProtectedRoute consumes the same route policy for direct URL access. Empty/missing permissions fail closed; the backend's explicit wildcard is supported. The existing server seller/organization scope and API permission checks remain authoritative.

Task navigation is one Tasks entry pointing to the existing /tasks dispatcher; My Tasks, operations, templates, reviews, reports, schedules and history remain inside the Tasks workspace. Review and schedule routes require both permissions. Old direct URLs and historical redirects are preserved. Live Data Inspector remains available at its existing authorized URL and through the Live Sync workspace, not as an unconditional duplicate sidebar link. Role administration is visible only with roles_view. Reporting routes distinguish targets_view from monthlyreport_view; dashboard's any-of rule matches its operations API; the legacy dashboard-v2 still requires dashboard_view.

Initial landing uses an authorized destination rather than blindly redirecting to ASIN Manager. The sidebar no longer makes an unconditional ASIN stats request or displays fake pipeline status. User-initiated desktop collapse is not overridden after every route change, and a mobile selection invokes close once. The account row is keyboard operable.

## Acceptance and boundaries

Native tests cover the route/permission matrix, all task grant combinations, route registry wiring, unknown paths, active states and authorized landing. Browser tests run the real app with synthetic server profiles and verify direct denied URLs, Tasks navigation, hidden items, no unsolicited count call and mobile close. No DB schema, backend grants, account roles, seller assignments or production deployment changed.

S1 intentionally retains the existing sidebar visual design and current module-local action/scope controls. Those controls, live permission-change delivery, complete accessibility/focus handling, UI redesign, search, nested groups, preferences and broader performance acceptance require later phases. Existing R29 lint, legacy browser-test and Docker deep-health failures remain separate release blockers. Do not treat a successful S1-only suite as full production certification.

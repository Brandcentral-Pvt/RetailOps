# RS18 UI follow-up: table-first rulesets

## Design and navigation
Use the compact criteria/action and ruleset management patterns documented in Adbrew's public automation examples as inspiration, not a copy of the private application. RetailOps keeps its own design tokens and existing ecommerce actions.

- Rulesets list: full-width table with status, action, source, seller scope, version, last update and direct Open/Edit actions. Existing server-side search, status/source/action filters, sort, pagination and starter shortcuts remain.
- Automation overview: the same workspace canvas, without the duplicated rule inventory and left directory. Four compact portfolio filters plus an expanded status selector replace the twelve large tiles. Per-rule schedule, next attempt, latest result and committed task counts remain; failure details and lifecycle controls expand when needed.
- Rule editing and inspection: keep the authorized directory available, with a focus-mode toggle that hides/restores it without remounting the editor. The existing criteria groups appear in compact IF/THEN sections. No cross-source conditions, new actions or bulk mutations are implied.
- No hidden-directory fetch on the automation overview. Top-level refresh revalidates the operations view as well.

## Mixed deployment diagnosis
The supplied production screenshot showed the frontend from #477 with older automation overview fields (five old summary counters, no revision/generation controls). That is consistent with an older API worker or mismatched backend response; it does not prove how the production service was started. The backend now explicitly returns contractVersion 2. The UI checks the actual fields, including valid zero counts and revision/generation presence, before enabling the expanded filters/search and row mutations. On an older response it shows one clear warning, supported counters and current rule detail links; it does not make up counts or claim a finite schedule is perpetual. Operators should verify the deployed backend revision and restart/reload all API workers through their approved deployment process.

## Verification
New SQL, browser and unit coverage includes the published seller scope, mixed response shape, single table, contextual controls, preserved draft and permission guards. The two focused Node model tests passed in an isolated local copy of the committed model/test. Full repository build, SQL integration, Playwright/accessibility and production acceptance remain release gates. Previous #477 CI passed its SQL lifecycle job but had independent seller-browser and lint failures. No schema migration, scheduler change, permission expansion or activation required.

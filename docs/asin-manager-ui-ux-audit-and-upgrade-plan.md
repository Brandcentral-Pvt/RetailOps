# ASIN Manager UI/UX audit and upgrade plan

**Audit baseline:** `c4526d3` (`main`, 2026-12-19)  
**Scope:** ASIN Manager first; Ads Manager and GMS Tracker used as internal reference implementations.  
**Status:** Audit and plan only. No product code has been changed by this work.

## 1. Decision summary

ASIN Manager has a strong operational data foundation, but the visible experience is carrying too many jobs in one surface: scope selection, catalog search, KPI review, table configuration, data refresh, live sync, bulk mutation, import/export, trend exploration, parent drill-down and row-level actions. The result is a capable but high-cognitive-load workspace.

The upgrade should be an incremental composition refactor, not a rewrite of the catalog or export capabilities. The target operating loop is:

1. **Set scope** — marketplace, seller, search and applied filters.
2. **Understand the result** — scoped count, data freshness and a small set of useful KPIs.
3. **Triage** — use a clear default table and issue-oriented quick views.
4. **Act** — perform refresh, sync, tagging, import, export or catalog changes with an explicit scope.
5. **Inspect** — open row details, trends or parent children without losing context.

The most important product change is not visual decoration. It is making scope, action scope and data state unambiguous. Ads Manager and GMS Tracker both do this better through a page/context header, a named filter surface, an explicit status line, concise metric groups and a table with a stated scroll/interaction model.

### Recommended priority

- **P0 — guardrails:** preserve the effective seller/marketplace/filter contract, make selection and export scope explicit, and establish responsive/accessibility acceptance cases before changing the table.
- **P1 — information architecture:** introduce a consistent page header, scope/status strip, KPI summary and separated action groups.
- **P1 — filters and triage:** convert the large filter drawer into discoverable sections with clear applied-state communication and issue-oriented quick views.
- **P1 — table comprehension:** keep the current sticky/density foundations, but add table presets, stronger group semantics, scroll guidance and clearer parent/child behavior.
- **P2 — responsive/accessibility/state polish:** improve small-screen sheets, keyboard semantics, skeletons, empty/error/progress states and CSS/token consistency.
- **P2 — maintainability:** extract the page into bounded components and reduce inline style and mixed-library debt after the behavior contract is covered.

## 2. Evidence boundary

This is a source-based audit of the active implementation. The reviewed surfaces were:

- `src/pages/AsinManagerPage.jsx` — orchestration, toolbar, filter drawer, selection, table, pagination and modal integrations.
- `src/pages/AsinManager.module.css` — toolbar, responsive container-query behavior and drawer utilities.
- `src/styles/asin-manager.css` — grid density, sticky columns, row states, sort/focus styling and print rules.
- `src/hooks/useAsinData.js`, `src/hooks/useParentChildren.js`, `src/hooks/useColumnVisibility.js` and the ASIN components used by the page.
- `src/pages/ads/CanonicalAdsWorkspace.jsx` and its CSS — active Ads Manager reference.
- `src/pages/GmsTrackerPage.jsx`, `src/components/gms/*` and `src/pages/gms.css` — active GMS Tracker reference.
- Existing browser coverage in `tests/asin-manager-toolbar.spec.js` and `tests/asin-manager-sticky-columns.spec.js`.
- Existing ownership/security assessment and follow-on gate in `docs/asin-manager-phase0-assessment.md` and `docs/asin-manager-am1-security.md`.

A browser session was not available for this audit: Chromium had previously failed to install in the sandbox. The local build was also not executable because this checkout has no `node_modules` directory (`npm run build` stops at `vite: not found`). The findings below are therefore source-supported observations and hypotheses to validate in the implementation pass, not claims about observed production rendering or latency.

## 3. Current experience map

The page currently renders this hierarchy:

```text
Application shell / page metadata
└── ASIN Manager page container
    ├── fixed top loading line when a request is active
    ├── collapsible KPI strip (short horizontal pills)
    ├── repair progress banner, when active
    ├── error alert, when rows already exist
    └── Inventory module
        ├── dense toolbar
        │   ├── marketplace segmented control
        │   ├── ASIN/SKU/title search
        │   ├── seller selector
        │   ├── Actions menu
        │   ├── scrape / live sync / auto-tag controls
        │   ├── filters / columns / density / view mode
        │   └── export / import / LQS / add controls
        ├── selection action bar, when rows are selected
        ├── active filter badges
        ├── custom two-tier sticky metric table
        ├── MUI pagination footer
        └── detail, trend, import, export, tagging and analysis dialogs/drawers
```

The page itself also owns a large amount of orchestration. `AsinManagerPage.jsx` is 4,172 lines, contains approximately 378 inline `style={{...}}` attributes, mixes Ant Design controls, Bootstrap utility classes, Lucide icons, a custom HTML table and Material UI pagination, and mounts numerous modal workflows. This is the primary maintainability and consistency risk, but it should be addressed after the interaction contract is stabilized.

## 4. Audit findings

Severity is UX priority, not a security rating:

- **P0:** can cause an operator to misunderstand scope, target the wrong work, or block a safe release.
- **P1:** materially increases cognitive load or makes a frequent workflow hard to discover or complete.
- **P2:** consistency, accessibility, polish or maintainability issue that should be fixed in the planned upgrade.

### 4.1 Information architecture and hierarchy

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | The page has no strong in-page identity/header. | The visible module begins with a small `Inventory` label and count (`AsinManagerPage.jsx:1887-1904`); the page title is supplied through header context (`:309-315`) rather than composed with the workspace. Operators do not get a clear title, purpose, scope or freshness context at the point of work. | Add an ASIN page header with title, one-line description, current marketplace/seller context, sync status and primary actions. Keep the application shell breadcrumb, but do not make it the only page identity. |
| P1 | The KPI area is visually subordinate and ambiguous. | `showDashboard` defaults to true, but the area is capped at 52px and rendered as horizontal pills (`:1837-1861`). The KPI labels include `ALL ASINS`, `ACTIVE ASINS`, reviews, rating, best seller, price, LQS and 7-day reviews. The stats hook is scoped by seller/marketplace, while search and applied filters are passed to the list separately (`useAsinData.js:37-75`); this can make the summary appear to describe the filtered table when it actually describes the broader scope. | Make the summary explicitly say `Current scope` or `Filtered results`; either calculate/filter it from the same query contract or visibly separate scope totals from filtered-page metrics. Use a compact KPI group similar to GMS, with a clear expand/collapse affordance and a freshness/coverage note. |
| P1 | Too many navigation concepts are represented as controls in one row. | ASINs/Parents, marketplace, seller, search, filters, columns, density, group expansion, scrape, live sync, auto-tags, import, export, LQS, add and Actions all compete in the same module. | Use a three-level hierarchy: scope/query, view configuration, and data operations. Move rare/admin actions into a deliberate overflow menu and keep frequent actions labeled. |
| P1 | Detail workflows are fragmented across many dialogs. | The page mounts detail, trends, price, BSR, rating, export, import, tagging and analysis workflows (`:4040-4099` plus non-lazy dialogs earlier). Each can become a separate mental context. | Standardize a detail drawer with a consistent identity header and tabs for overview, trends and history. Keep import/export as task dialogs, but use a shared scope summary and state language. |
| P2 | `CollapsibleSection` exists but is not used by the filter experience. | `CollapsibleSection` is defined at `:1504-1528`, while the drawer renders plain section headings and separators (`:1607-1788`). | Either use the component for filter groups or remove it. Do not retain two competing section patterns. |

### 4.2 Controls and action hierarchy

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | The toolbar overloads both sides of the module. | The toolbar combines the scope controls with an Actions dropdown (`:1941-2058`) and a second action cluster (`:2070-2253`). The Actions menu itself mixes quick filters, quick views and bulk actions. This makes it difficult to predict where an operation lives. | Separate `Scope`, `View`, `Refresh`, `Bulk actions` and `Catalog actions`. Use a single labeled primary action where appropriate and a consistent overflow for infrequent operations. |
| P1 | Scrape and Live Sync are adjacent but not explained as different operations. | `Scrape this page`/`Scrape all sellers` and `Live Sync` sit next to one another (`:2081-2101`). Their scope, provider, expected duration and result differ, but only Live Sync has a tooltip. | Add distinct labels and concise helper text: `Refresh catalog data` versus `Live marketplace sync`, with confirmation copy that states selected/page/current-scope behavior. Show a shared operation status panel rather than only a small processed/total chip. |
| P1 | Primary versus secondary actions are not visually stable. | Export, import, LQS and Add ASIN are icon-only buttons with tooltip/ARIA labels (`:2199-2251`), while Auto Tags and sync are labeled. Labels disappear through the toolbar container query at 1,800px (`AsinManager.module.css:45-55`), so a normal desktop can become icon-heavy. | Keep labels for high-value actions (`Filter`, `Columns`, `Export`, `Import`, `Add ASIN`, `Refresh`). Collapse only low-frequency actions, and preserve a visible text label or an adjacent action legend on touch/small layouts. |
| P1 | The Actions menu contains disabled or retired concepts. | Bulk action entries are disabled until selection, and task creation remains wired to a modal whose handler reports that the legacy Actions module is disabled (`:2038-2043`, `:721-733`). Existing toolbar tests still expect the retired `Bulk optimization` control (`tests/asin-manager-toolbar.spec.js:202-214`). | Remove retired concepts from the UI/test contract. If a feature is unavailable, do not advertise it in a menu. Add tests for the current action inventory and permission variants. |
| P2 | Row actions are a second action system with low discoverability. | Every row has an icon-only `MoreHorizontal` button (`:3702-3763`) with no explicit accessible name/title on the button itself, while the menu contains view, trends, scrape, edit, status and delete. | Give the button an accessible name such as `Actions for ASIN B0...`, add a consistent tooltip, and align row actions with the bulk action vocabulary. Parent rows should expose only parent-appropriate actions. |
| P2 | The density control is a cycle, not a choice. | The row-density button cycles `compact → comfortable → roomy` and persists to local storage (`:475-493`, `:2172-2182`). This is efficient for power users but opaque for new users and hard to discover on touch. | Retain persistence, but expose a small menu or segmented choice with descriptions. Keep the current density regression coverage. |

### 4.3 Filters, search and applied state

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | The filter drawer is long and flat. | It is a fixed `400px` Drawer (`:1581-1602`) with many always-visible groups: identity, product attributes, commercial, inventory, trends, tags and age/date inputs. The visual separators help, but do not provide progressive disclosure or section counts. | Use accordion sections with `N active` counts, a filter search, sensible defaults and a sticky footer. Start with identity, health/issues and commercial; keep advanced catalog/content fields collapsed. |
| P1 | Filter count semantics are inconsistent. | The toolbar count is derived only from `appliedFilters` (`:1059-1061`, `:2136-2148`), while the applied-state rail also includes seller and search (`:2319-2342`). Marketplace is a separate scope control and is not represented in the applied badges. Users can see a result context that the `Filters (N)` count does not fully describe. | Define a single `scopeSummary`: marketplace, seller, search and applied filter count. Show `Filters (N)` for filters only, but show all scope chips together and label them consistently. |
| P1 | Draft versus applied state is not explained. | The Drawer has Apply and Reset controls (`:1771-1791`), which is good, but the page does not say that edits are staged until Apply. Quick-filter menu items mutate applied state immediately (`:1950-1980`), creating two different filter interaction models. | Add `Unsaved filter changes` state and `Apply N changes`; make quick views either immediate named presets or open the drawer with staged values, not a third behavior. |
| P2 | Tags and category pills are visually interactive but not uniformly semantic. | Filter tags use Ant `Tag` with `onClick` (`:1750-1780`); the column panel category pills are `div` elements with `onClick` (`ColumnVisibilityPanel.jsx:188-216`). They are not equivalent keyboard controls. | Use buttons or checkbox groups with pressed/checked state, visible focus and accessible names. |
| P2 | Filter errors are silent in the main experience. | Filter option failures are logged in an effect (`:1039-1057`) and do not surface an inline retry state. Seller dropdown failures similarly return an empty result after logging. | Show a field-level or drawer-level warning with Retry and explain which filters are unavailable. Never make an empty option list look like there are no brands/sellers. |
| P2 | Search behavior is split between a toolbar query and filter drawer fields. | The toolbar search is explicit-apply (`:1920-1928`), while SKU and Parent ASIN live in the Drawer. | Keep one prominent product search and label advanced identity fields as such. State whether search is applied on Enter/Find and show the submitted query in the scope rail. |

### 4.4 Table behavior and data comprehension

#### What is already good

- The default column set is curated in `useColumnVisibility.js`, rather than exposing every field at first render.
- The table has a single scroll container, sticky two-tier headers, pinned selection/ASIN/action columns, density variables and explicit row states (`asin-manager.css:120-155`, `:172-209`, `:286-338`).
- Sort controls are real buttons with `aria-sort` (`AsinManagerPage.jsx:887-905`).
- The sticky-column regression suite checks opaque pinned cells, out-of-stock tint, hover and selected states across densities (`tests/asin-manager-sticky-columns.spec.js`).
- The column panel has search, category filters, select/clear, reset and Apply/Cancel semantics (`ColumnVisibilityPanel.jsx:106-350`).

#### Findings and recommendations

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | The table is a powerful grid without a clear operating model. | It can expose identity, deal, price, orders, GMS, BSR, rating, reviews, content and multiple historical axes. Grouped headers and expand/collapse controls are present, but the user is not told which collapsed value is “latest,” what each abbreviation means, or how to navigate the horizontal axis. | Add a short table guidance line like Ads (`ASIN and actions stay pinned; scroll horizontally for metrics`) and a visible latest-date label. Use full labels or header tooltips for `BSR TR`, `REV TR`, `B`, `A+ DAYS`, etc. |
| P1 | There are no table presets for different jobs. | The column panel is field-level configuration only. A user doing price triage, content QA or trend review must manually assemble a view. | Add named presets such as `Triage`, `Commercial`, `Content quality` and `Trends`, while preserving custom columns in local storage. The default should remain a compact triage set. |
| P1 | Parent view is rendered through the ASIN-shaped row renderer. | Parent records are transformed with a display identity (`_id: JSON.stringify([sellerId, parentAsin])`) and marked `_isParent` (`:787-803`). Selection and row mutation guards correctly exclude parent rows in several paths, but the same table vocabulary and cells can make a summary row appear like a writable ASIN. | Give parent rows a distinct group treatment, display `Parent ASIN · N children`, make non-selectability explicit, and keep only expand/detail actions. Never allow synthetic parent identity to enter a mutation/export selection. |
| P1 | Selection scope is safe but implicit. | Selection resets on seller, marketplace, view, filters, search, sort and page changes (`:756`); select-all is page-local (`:758-765`), and the header explicitly says `Select all ASINs on this page` (`:2352`). The selection bar only says `N items selected` (`:2257-2316`). | Preserve page-local selection initially, but state it in the selection bar: `3 ASINs selected on this page`. If cross-page selection is added later, require an explicit `Select all matching results` step and a separate confirmation. |
| P2 | Metric families carry different visual tints and many inline widths. | Trend and revenue cells are intentionally banded in CSS (`asin-manager.css:240-257`), but the grid markup still defines most widths, colors, padding and transitions inline. This makes consistency and future column changes expensive. | Keep semantic family bands, but move widths, state colors and group styling into a table column contract plus CSS classes/tokens. Do not remove the existing sticky/row-state coverage. |
| P2 | The empty cell uses a hard-coded column span. | The no-results row uses `colSpan={56}` (`:2789-2797`) even though visible columns and trend months are dynamic. | Compute the visible column count from the rendered column model. This is both a correctness and visual stability improvement. |
| P2 | Pagination uses a different component family from the rest of the table. | The footer uses lazy-loaded Material UI `TablePagination` (`:3772-3819`) while the grid controls and other reference workspaces use Ant Design. | Standardize on one pagination primitive during extraction, or wrap the current component behind a shared pagination contract. Preserve the existing page-size choices and server-side behavior. |

### 4.5 Responsive behavior

#### What is already good

- The toolbar has container-query tiers and a mobile stacking strategy (`AsinManager.module.css:45-83`, `:289-335`).
- The seller selector and search controls have bounded flex behavior instead of forcing the page wider (`:182-208`).
- Existing toolbar tests cover widths from 390px through 2,560px and check viewport overflow, usable control heights and label truncation (`tests/asin-manager-toolbar.spec.js`).
- The table owns horizontal/vertical scrolling, and the pinned columns are covered across densities.

#### Findings

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | Small screens receive a stacked desktop toolbar, not a mobile operating model. | At `max-width:768px`, the toolbar becomes multiple full-width rows, while all operational controls remain in the same page. The table remains a wide desktop grid. This avoids viewport overflow but can create a very tall control block before the data. | Keep the safe stacking behavior, then add a compact mobile scope bar and a bottom/overflow action sheet. Consider a row summary/detail mode for mobile while retaining the full horizontal table for power users. |
| P1 | Drawer widths are not consistently viewport-bounded. | The filter Drawer uses `width={400}` (`:1593`) and the column panel uses `size={420}` (`ColumnVisibilityPanel.jsx:114`); Ads and GMS references explicitly use `min(..., 100vw)` for drawers. On a 390px viewport or at browser zoom, these surfaces need validation. | Use `min(400px, 100vw)`/equivalent responsive sizing, and validate at 390px, 320px and 200% zoom. Apply the same contract to dialogs and detail drawers. |
| P2 | Horizontal table discoverability is weak on touch. | The grid is scrollable and pinned, but there is no persistent text cue or scroll position indicator. A user may not know that key metrics are off-screen. | Add the same concise scroll ownership guidance used by Ads/GMS, plus a subtle horizontal affordance on first load. Do not introduce a second nested horizontal scroller. |
| P2 | Long action menus and badges need small-screen wrapping validation. | Several bars use Bootstrap flex utilities and inline gaps; selected actions and active badges can become crowded. | Test long seller names, long search text, multiple tags, selected rows and progress states at 390px and 200% zoom. Use wrapping/overflow rules rather than clipped text for actionable labels. |

### 4.6 Accessibility and interaction semantics

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | Important controls have good labels, but the interaction model is inconsistent. | Marketplace, search, selection, sort and parent expansion have useful labels/ARIA in several places (`:1908-1917`, `:1920-1927`, `:2352`, `:2875-2881`). Conversely, clickable filter tags and column category pills are non-button elements, and the row action icon lacks a clear name. | Establish an interaction contract: every action is a button, every stateful choice exposes pressed/checked/expanded state, every icon-only control has a contextual name, and every Drawer returns focus to its trigger. |
| P1 | Loading/progress state is not announced consistently. | Active list loading adds a fixed line indicator (`:1574-1578`); scrape progress is a compact `processed/total` chip (`:2060-2065`); repair progress is visual. Neither gives a reliable `role=status` message with current operation and scope. | Add an aria-live status region with operation, progress and completion/partial outcome. Keep the visual line/chip as a secondary cue. |
| P2 | Color and abbreviations carry too much meaning. | Row state, trends, disputes, availability and metric families use color and compact labels. | Pair color with text/icon/shape, preserve contrast, and provide expanded header descriptions. |
| P2 | Focus and target sizing are uneven. | The global table CSS has focus-visible styles (`asin-manager.css:397-473`) and the toolbar tests assert 28–34px controls, but some inline expansion buttons are 16px and the row menu is 28px. | Keep the visual density but use a 32px hit target around small glyphs, especially on touch devices. Add keyboard navigation tests for the Drawer, column panel, parent expansion, row menu and group toggles. |

### 4.7 Loading, error, empty and progress states

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | Initial loading is a generic spinner rather than page-shaped loading. | `AsinManagerSkeleton` is imported but the initial branch returns `<Spinner />` (`:1535-1537`). Ads uses KPI/table skeleton geometry and GMS uses summary/chart skeletons. | Implement an ASIN skeleton that preserves toolbar, KPI and table geometry. Keep the top loading line for background refresh. |
| P1 | Empty state does not distinguish “no catalog” from “no matches.” | The table always says `No ASINs Found` and offers `Add ASINs` when permitted (`:2789-2795`). For an applied filter/search, clearing scope is usually the best next action, not adding a record. | Use distinct states: no catalog, no results for current scope, no rows in parent view, and no accessible records. Offer `Clear filters` first for a filtered empty result and `Add ASINs`/`Import` only when the scope is genuinely empty. |
| P1 | Existing-row errors and no-row errors have different surfaces. | No-row errors use `LoadError`; errors with data render an alert inside the page (`:1539-1541`, `:1870-1881`). Parent errors use a separate path. | Standardize error messaging with scope, retry, last-known-data treatment and a non-blocking stale-data label. Keep table rows visible when safe. |
| P2 | Filter metadata and seller lookup failures are not visible enough. | The effects log failures and return empty option sets (`:1039-1057`). | Add retryable inline warnings and preserve the last good options while a refresh is in progress. |
| P2 | Progress does not expose operation lifecycle. | Scrape and repair progress show counts, while live sync uses toast messages and socket invalidation. | Standardize queued/running/partial/succeeded/failed/cancelled language and link the status to the affected scope. Do not claim completion from an invalidation event. |

### 4.8 Visual consistency and maintainability

| Severity | Finding | Evidence and impact | Recommendation |
| --- | --- | --- | --- |
| P1 | ASIN Manager does not use the same workspace composition as Ads/GMS. | The page uses Bootstrap utility classes, Ant controls, custom HTML table, MUI pagination, CSS module styles and global ASIN styles. Ads/GMS use a more coherent Ant/Card/Flex/Alert/Table composition with scoped token layers. | Reuse the reference composition patterns, not their business UI: page header, Card sections, labeled fields, status strips, skeletons and one table shell. Keep ASIN-specific grid semantics. |
| P1 | Inline style volume makes visual changes risky. | Approximately 378 inline style blocks occur in `AsinManagerPage.jsx`, including most header and cell widths, colors, padding and states. | Extract the page in vertical slices. Start with toolbar/filter/summary classes, then a column definition model for the grid. Preserve the CSS token bridge while removing duplicate raw values. |
| P2 | The token foundation is better than the JSX suggests but is not consistently applied. | `asin-manager.css` explicitly provides `--bc-*` tokens, density variables, sticky states, focus rings and print behavior (`:1-10`, `:120-155`, `:286-338`). The JSX still includes many raw hex values and legacy variables. | Treat `asin-manager.css` as a reusable foundation. Map old variables once, then stop adding raw colors in JSX. Adopt the same surface/border/text/status tokens used by GMS/Ads. |
| P2 | Visual affordances are over-styled in places. | KPI pills use hover lift, multiple colored action treatments and several independent badge palettes; the table also uses family tints. This competes with the actual operational signals. | Use neutral surfaces with semantic accents, reserve strong color for status/selection/errors, and make hover motion optional/reduced. |

## 5. Reference comparison: what to reuse

### 5.1 Ads Manager

The active implementation is `CanonicalAdsWorkspace`, not the legacy page. Its useful structural patterns are:

1. **Page/context header:** `ads-page-header` provides a title, purpose statement and action cluster (`CanonicalAdsWorkspace.jsx:255-263`).
2. **Source/status strip:** the imported-report line states what the data represents (`:264`). ASIN can use the same pattern for catalog source and last refresh/live-sync state.
3. **Named filter card:** the `Report scope` Card has labeled fields, an active count and Clear filters (`:266-279`). This is a better model than presenting filters as an anonymous drawer opened from a dense toolbar.
4. **View navigation:** `ViewNav` makes workspace modes discoverable (`:51-54`, `:280`). ASIN should use a smaller set of views such as `ASINs`, `Parents`, and potentially issue presets—not a seven-view analytics navigation.
5. **Table guidance and server state:** the table footer explicitly explains pinned identity, horizontal scrolling and null values (`:295-300`).
6. **Loading/empty/error language:** the implementation uses skeletons, retryable alerts, empty states and placeholder-page messaging rather than relying only on a global spinner (`:107-108`, `:281-302`).
7. **Scoped CSS containment:** the table shell has one horizontal scroll owner and explicit pinned-cell backgrounds (`canonicalAdsWorkspace.css:55-96`).

Do not copy Ads Manager's report-specific KPI and multi-view analytics model into ASIN Manager. Reuse its hierarchy and state language.

### 5.2 GMS Tracker

The active GMS composition provides stronger patterns for an analytical/operational workspace:

1. **Toolbar Card with operational status:** `GmsReportToolbar` combines title, sync state, refresh, import/history/export and labeled filter fields (`GmsReportToolbar.jsx:8-22`).
2. **Dataset summary strip:** records, ASINs, sellers, unmatched records and last report are visible in one note row (`:48-52`). ASIN should show count, seller/marketplace scope and last catalog refresh in the same place.
3. **Primary and secondary KPI groups:** GMS separates high-value metrics from secondary metrics and gives each metric a selectable trend action (`GmsFinancialOverview.jsx:41-73`). ASIN can use a smaller primary KPI set and make click-through behavior explicit.
4. **Tabs for different tasks:** `Revenue matrix` and `Financial analysis` keep the workspace focused (`GmsTrackerPage.jsx:208-213`). ASIN can use tabs or segmented views for `ASINs` and `Parents`, while keeping the grid configuration local to the table.
5. **Explicit table scroll ownership:** the matrix declares that Ant's table body is the only horizontal scroll owner and keeps pinned cells opaque (`gms.css:90-137`). This validates retaining the ASIN grid's single scroll container and sticky tests.
6. **Table controls with explanations:** the matrix exposes row grouping, granularity, columns, comparison visibility and a hint describing what the current mode means (`GmsMatrix.jsx:118-147`). ASIN's group expansion, density, column presets and parent mode need the same explanatory treatment.
7. **Honest states:** GMS distinguishes missing values, incomplete coverage, one observed day and no records. ASIN should similarly distinguish no match, unavailable data, stale data and actual zero.

### 5.3 ASIN foundations to retain

The upgrade should preserve and build on these existing strengths:

- page-local server pagination and request-token protection in `useAsinData`;
- seller/marketplace access-aware options and marketplace persistence;
- curated column defaults and persistent column choices;
- sticky identity/action columns, two-tier headers and density variables;
- selected, unavailable, hover and focus-visible row states;
- parent child-loading tokens and stale-response protection;
- existing export/import/API functions and the completed export-center replacement;
- existing sync admission and partial-result handling rather than introducing a new provider workflow.

## 6. Prioritized upgrade plan

### P0 — release guardrails and contracts

These are prerequisites, not optional polish.

#### P0.1 Define one visible scope contract

Create a shared view model used by the header, KPIs, table, parent view, selection bar and export entry point:

```text
scope = {
  marketplace,
  seller,
  search,
  appliedFilters,
  viewMode,
  page,
  pageSize,
  sort
}
```

The UI should be able to answer, in one glance:

- Which marketplace and seller(s) are in scope?
- Is search active?
- How many filters are applied?
- Is the count total results, current page rows or an unfiltered catalog statistic?
- Is the table showing ASIN rows or parent groups?
- What exactly will a bulk action or export include?

This must align with the effective seller/marketplace/filter ownership contract documented in the AM1 security note. Do not broaden UI scope while backend/read/write scope is ambiguous.

#### P0.2 Make selection policy explicit

Keep the safer current page-local behavior for the first upgrade. Change the selection bar to:

> `N ASINs selected on this page` · `Tag` · `Refresh catalog data` · `Live marketplace sync` · `Deselect all`

Do not silently carry selected IDs through page, view, seller or marketplace changes. If a future release supports selecting all matching results, make that a separate explicit step and confirmation.

#### P0.3 Preserve export behavior and API compatibility

The completed export-center replacement is not part of this redesign. The upgrade must:

- remove no existing API endpoint, service function or export capability;
- keep filtered and selected exports, seller/marketplace controls, active filters, field search/category selection, timeframe/custom dates, CSV/XLSX output, tag-template download, progress polling, generated-file download, error handling and close/cancel behavior;
- pass the same effective scope summary to the export UI, including marketplace and selected IDs where applicable;
- keep the export surface usable at normal zoom and at 390px/200% zoom;
- avoid reintroducing the old export drawer.

The export trigger can move into the new action hierarchy, but its behavior and backend contract must remain intact.

#### P0.4 Add the acceptance matrix before implementation

At minimum, cover:

- scope changes clear incompatible selection and parent expansion;
- parent rows cannot be selected or mutated as catalog records;
- selected IDs and visible counts match the confirmation copy;
- export scope equals the visible/selected scope and never silently widens;
- list, parent view, filter options, KPIs and export use the same marketplace/seller contract;
- row actions have names and remain reachable at 390px;
- pinned columns stay opaque and retain selected/unavailable/hover tint;
- no page or drawer overflow at 390px, 768px, 1024px and 200% zoom;
- initial, refreshing, stale, error, no-results and no-catalog states are distinguishable.

### P1 — information architecture and shell

#### P1.1 Introduce a workspace header

Extract an `AsinWorkspaceHeader` modeled on the active Ads/GMS headers:

- eyebrow: `CATALOG / ASIN MANAGER`;
- title and one-line purpose statement;
- scope/status line: marketplace, seller, total results, last refresh or active operation;
- action cluster: `Refresh`, `Export`, `Import`, `Add ASIN`, with permission-aware rendering;
- compact overflow for infrequent/admin actions.

The current `Inventory` label can become the table section title rather than the page identity.

#### P1.2 Replace the KPI pill strip with a scoped summary

Extract `AsinSummary` using a small responsive grid:

- primary: matching ASINs or parent groups, active records, price disputes, unavailable/stale records;
- secondary: average rating, review movement, average price or LQS where meaningful;
- explicit text: `Current seller/marketplace scope` or `Filtered results`;
- clickable metrics must have visible action text or an accessible description.

Do not show a scope KPI as if it were filtered unless the data contract confirms it is filtered.

#### P1.3 Separate view and action groups

Recommended hierarchy:

```text
Scope bar:       Marketplace · Seller · Search · Filters
Table view:      ASINs | Parents · Columns · Density
Data operations: Refresh catalog · Live sync · Export · Import · Add ASIN
More:            Auto tags · LQS · BSR/rating views · Rulesets
```

Bulk actions should appear only in the selection bar, not be mixed with quick views and global actions in the same Actions menu.

### P1 — filters and triage

#### P1.4 Rebuild the filter surface around progressive disclosure

Retain the Drawer for desktop and use a full-screen sheet at small widths. Organize sections as:

1. Identity: SKU, Parent ASIN, brand, category.
2. Issues and freshness: price dispute, availability, scrape status, BSR/rating trend.
3. Commercial: price/MRP/discount, deal, buy box, orders/GMS.
4. Content: images, bullets, video, A+.
5. Tags and listing age/date.

Each section should show an active count and be keyboard-operable. The footer should remain sticky and say `Reset`, `Cancel`, `Apply filters`. Add a drawer-level error/retry state for unavailable options.

#### P1.5 Standardize applied scope communication

Use one `AsinScopeSummary` component in the header and above the table. It should include marketplace, seller, search and filter chips, plus `Clear all`. It should distinguish:

- staged filter edits;
- applied filters;
- current page selection;
- total matching rows.

Keep the existing badge visual foundation, but use semantic buttons for every clear action and show the seller/marketplace context even when there are no field filters.

#### P1.6 Turn quick filters into named triage views

Retain the existing useful quick filters—price dispute, falling BSR and falling rating—but present them as visible, compact issue chips or saved presets. Do not hide them inside a generic Actions menu. Each should state whether it is active and how to clear it.

### P1 — table comprehension and operating safety

#### P1.7 Add table presets and a column contract

Create a column model that provides:

- key, label, category, width, alignment, renderer and tooltip/help text;
- semantic family (`identity`, `commercial`, `health`, `trend`, `content`, `actions`);
- preset membership;
- whether it is available in ASIN or Parent view;
- whether it is sortable/selectable.

Presets:

- **Triage:** identity, seller/brand, price, dispute, availability, rating, BSR trend, buy box;
- **Commercial:** price, discount, deal, orders, GMS, buy box;
- **Content quality:** title, images, bullets, video, A+ and LQS-related fields where enabled;
- **Trends:** latest values plus price/BSR/rating/review history;
- **Custom:** the persisted column selection.

The current curated default should become the Triage preset. Preserve the column panel's custom selection and reset behavior.

#### P1.8 Make grouped time-series behavior understandable

- Add `Latest` or the actual date to collapsed trend group labels.
- Add `aria-expanded` and accessible labels to every group toggle.
- Add a small legend/help line explaining that expanding a group reveals the historical axis.
- Keep one horizontal scroll owner and pinned identity/actions.
- Add the Ads/GMS-style footer note: identity/actions stay pinned; scroll horizontally for additional metrics; `—` means unavailable, while `0` is a real zero.

#### P1.9 Make Parent view a real view

Do not make the parent summary look like a normal writable ASIN row. Add a parent identity treatment, child count, expansion state and parent-level summary label. Keep parent rows out of selection, mutation and export-ID paths. Ensure the child drawer/query carries seller and scope context and is cleared on scope changes.

### P2 — responsive, accessibility and state quality

#### P2.1 Responsive contract

Validate and implement at:

- 1440px and 1024px desktop;
- 768px tablet;
- 480px and 390px touch;
- 200% browser zoom.

Rules:

- scope bar stacks without horizontal page overflow;
- drawers/dialogs use viewport-bounded widths;
- action labels stay available for primary actions;
- selected/action bars wrap without clipping;
- table has exactly one horizontal scroll owner;
- pinned identity and actions remain reachable;
- long seller names, tags and search values wrap or truncate with title/help, never silently disappear.

A compact mobile row summary/detail mode can be added after the horizontal grid remains stable; it should not be a prerequisite for the first shell pass.

#### P2.2 Accessibility contract

- Replace clickable `Tag`/`div` affordances with buttons, checkboxes or segmented controls.
- Add contextual names to row menus and all icon-only actions.
- Expose `aria-expanded`, `aria-pressed`, `aria-sort`, `aria-busy` and `role=status` where appropriate.
- Move focus into drawers and back to the trigger on close.
- Provide keyboard support for filter sections, column categories, group toggles and parent expansion.
- Pair semantic text with color for unavailable, dispute, trend and progress states.
- Keep visible focus rings and 32px touch targets around small controls.

#### P2.3 State system

Extract shared state components modeled on Ads/GMS:

- `AsinManagerSkeleton` for initial geometry-preserving load;
- `RefreshingState` for stale rows with an inline `Refreshing…` message;
- `AsinErrorState` with scope, retry and last-known-data text;
- `AsinEmptyState` variants for no catalog, no matches and no accessible records;
- `OperationStatus` for queued/running/partial/succeeded/failed/cancelled scrape/live-sync/repair operations.

Use a live region for operation status, while retaining toasts for short confirmations.

### P2 — maintainability and visual consistency

Extract the page in this order so behavior remains testable after each step:

1. `AsinWorkspaceHeader` and `AsinScopeSummary`.
2. `AsinSummary`.
3. `AsinScopeBar` and `AsinFilterDrawer`.
4. `AsinTableToolbar` and `AsinSelectionBar`.
5. `AsinColumnModel` plus `AsinGrid`.
6. `AsinPagination`.
7. `AsinOperationStatus` and modal launchers.

Use CSS classes and the existing `--bc-*`/Ant token bridge for layout, colors, density and state. Do not make a broad global CSS rewrite. Standardize pagination and Cards only after the extracted table contract is covered.

## 7. Validation and rollout plan

### Phase 0 — contract and test repair

- Repair the toolbar fixture so the mocked `/asins` response matches `useAsinData`'s raw response shape; the current nested mock can allow a toolbar test to pass with an empty grid.
- Remove obsolete `Bulk optimization` expectations and add the current action/permission matrix.
- Add a scope/selection/export workflow gate with nonempty rows.
- Preserve and extend sticky-column coverage.

### Phase 1 — shell and controls

- Add header, scope/status strip and summary without changing list endpoints.
- Move existing triggers into the new hierarchy.
- Validate permissions and labels at desktop/mobile widths.

### Phase 2 — filters and table

- Add filter sections/counts and unified applied scope.
- Add table guidance, presets and parent-view semantics.
- Keep the current custom grid and server pagination until the new column contract passes visual/regression checks.

### Phase 3 — states, accessibility and responsive polish

- Add skeleton/error/empty/progress components.
- Add keyboard and axe checks.
- Validate normal zoom, 200% zoom, 390px and 768px.

### Phase 4 — extraction and cleanup

- Extract page components and reduce inline styles.
- Remove dead imports/components and retired action code.
- Consolidate pagination/control primitives only where there is an established replacement.

### Required test groups

1. **Scope:** marketplace, seller, search, filters, parent/ASIN mode and late responses.
2. **Selection:** page-local selection, page changes, scope changes, parent rows, partial admission and receipts.
3. **Export:** filtered/selected scope, seller/marketplace, fields, date modes, CSV/XLSX, template, progress, download, cancel and error.
4. **Table:** sticky headers/pinned cells, all densities, group expansion, column presets, sorting and empty colSpan.
5. **Responsive:** 390px, 480px, 768px, 1024px, 1440px and 200% zoom; no document or drawer overflow.
6. **Accessibility:** keyboard traversal, accessible names, focus return, live status, expanded/pressed state, color-independent status.
7. **States:** initial load, background refresh, filter option failure, list failure with stale rows, no matches, no catalog, partial operation and retry.

## 8. Out of scope for the first implementation pass

- Replacing the ASIN data APIs or removing existing endpoints/functions.
- Rebuilding the completed export-center replacement.
- Introducing a new provider/scraping execution contract.
- A full mobile-native catalog experience before desktop/table behavior is stable.
- Replacing all application-wide Ant/Bootstrap/MUI usage in one change.
- Adding new analytics that are not already supported by the current data contract.

## 9. Proposed approval checkpoint

Before implementation begins, confirm these three decisions:

1. **Page-local selection remains the first-release policy.**
2. **The default table becomes a named `Triage` preset, with the current custom column persistence retained.**
3. **The first UI slice is shell → scope/filter state → table guidance, while export behavior remains functionally unchanged.**

Once approved, implementation can proceed phase by phase with the acceptance matrix above rather than as a 4,000-line page rewrite.

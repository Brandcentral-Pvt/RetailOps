# Rulesets: one primary task owner per seller

## Why the earlier preview skipped every seller

`UserSellers` controls account access and may legitimately contain several account managers, specialists, and supervisors for the same seller. The previous Rulesets task admission code treated every eligible `UserSellers + UserSupervisors` pair as a possible task assignment. When two pairs were eligible, Rulesets skipped the seller with `AMBIGUOUS`.

Automatic task assignment requires **one responsible employee for the whole seller account**, including all of its product brands, and one direct reviewing supervisor. An account membership is not proof that a user is the responsible owner. Choosing the first pair by SQL ordering would expose work to the wrong person.

## What changes

Migration 154 adds `dbo.SellerTaskOwners` with one explicit employee/reviewer pair per seller. It stores the user who approved the change and the time. It deliberately does **not** manufacture assignments for existing accounts.

Authorized global seller and task managers can now open **Sellers → Edit seller → Primary task owner and reviewer**. The selector lists current direct seller employee and supervisor relationships. Saving this pair leaves all other account-manager access unchanged. The server validates the owner's direct seller assignment, direct supervisor relationship, active accounts and reviewer separation under the seller transaction.

Rulesets task previews and actual task admission read the same chosen pair with database locks and independently recheck current seller access, marketplace scope, task permissions, availability, published template constraints and the supervisor relationship. A missing, revoked, or ineligible designated pair is **blocked**, never replaced by the first person in the account membership list. Existing rules with a single unambiguous eligible pair still work when no explicit designation exists. Existing Tasks manual assignment is unchanged.

## Production rollout

1. Merge and deploy the code and migration `154_seller_task_owner.js`. All API and scheduler instances must run the same revision.
2. Confirm `node backend/scripts/checkRulesetsReadiness.js` reports the sixth migration applied and `ready: true`. This checks schema readiness; it does not mean employees have been designated.
3. In **Sellers**, edit one affected seller, set **Primary task owner and reviewer**, and save. Confirm the selected employee appears as READY in Rulesets **Preview matches**. Task creation remains off until the rule is explicitly run or automatic dispatch is separately enabled.
4. Repeat for every genuinely ambiguous seller. Use current team ownership records to determine the right employee. Do not select an arbitrary account manager just to clear a warning.
5. Correct missing direct supervisor relationships or task permissions in User Management before retrying. If an existing designated owner is removed, the seller editor requires reassignment or explicit clearing of the task owner.

For the reported **216 skipped sellers**, these are 216 assignments requiring review, not 216 ASIN condition failures. The deployment alone cannot determine who owns each account. Use seller account ownership records, not list ordering or legacy membership, to approve those mappings. Keep automatic dispatch disabled until a representative end-to-end preview and manual run pass.

### Security and regression coverage

* Only global users with `seller_manage` and `tasks_manage` may view/edit primary owner choices. Existing `UserSellers` memberships stay intact.
* The server refuses an unrelated reviewer, inactive owner/reviewer, self-review, invalid seller relationship, and writes by non-managers.
* SQL Server acceptance proves that an explicit chosen pair removes ambiguous routing, and that revocation of the chosen employee's direct seller access blocks new tasks instead of silently reassigning them.
* The Rulesets production readiness gate requires migration 154, its columns and foreign keys, and its owner lookup index.
* Seller editor Playwright acceptance verifies the selected pair is sent without changing the existing manager assignment list.

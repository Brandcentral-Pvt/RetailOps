# R23 creation and routine R6 regression follow-up

PR #475 removed the old requirement for pre-existing OOS incidents from routine assignment. Main commit 6b9edd8c4dd23508fe4525d78141271e98ddc514 contains the change. Its real SQL test passes assignment, but starting routine monitoring fails because the raw mssql sample recordset includes driver metadata that the strict canonical audit correctly rejects.

This fix projects the sample into plain, bounded JSON rows before audit and submission. The canonical validation is unchanged. Tests cover empty and nonempty SQL-shaped recordsets, central R23 creation of a zero-incident monitoring task, mixed seller portfolios, exact request replay, unauthorized scope and affected-only bypass prevention.

R23 logs typed rejection code, validation stage and profile without logging the request payload or SQL. The previously supplied access log (HTTP 400) does not identify the actual creation rejection; it is not evidence that the Start-stage regression caused the POST failure. After CI passes and deployment, confirm the running application is from the expected source, then inspect the exact browser response and the corresponding `R23 task creation rejected` log. A response with the retired literal "No verified existing open OOS incidents in the selected scope." indicates a different/older backend implementation, not the routine path in current main.

No migration, change to authorization, or template republication is needed.

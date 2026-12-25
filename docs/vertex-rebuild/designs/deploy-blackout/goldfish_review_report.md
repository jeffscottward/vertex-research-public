# Goldfish review of the deploy blackout plan

Date: 2026-12-24. Reviewers: design, comprehension, codebase details, implementation readiness. Each one
started without conversation history. No Critical findings.

|Finding|Severity|Result|
|---|---|---|
|A missing shared function counted as allowed|Major|Fixed: `deploy_allowed` must succeed; test added|
|Scripts without a guard|Major|Fixed: guards added, repository scan test added, `stage-release.sh` exempt with a reason|
|`exec_node.py switch` restarts the engine without a time check|Major|Fixed: refuses 07:00-19:00|
|Holiday behavior not stated|Major|Fixed in the rules table|
|No test for a window that opens during the wait|Major|Fixed: test added|
|Collector installers check the time only before the build|Major|Fixed: second check after the build|
|A runbook step said "After 16:00"|Major|Fixed|
|Standalone installers check once|Minor|Accepted and documented|
|The test hook can replace the clock|Major|Accepted: it existed before; listed under Risks|
|Fed dates not proved by a test|Minor|Fixed: exact list in the test|
|Rollback, test list and terms incomplete|Minor|Fixed in the plan|
|Prepend one guard file at deploy time instead of copies|Option|Declined: the parity test covers the copies|

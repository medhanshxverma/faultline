# Résumé and portfolio wording

Select one or two bullets for an AI-assisted project entry. The portfolio owner specified the requirements, failure conditions and evidence standard. Codex implemented and executed the published experiments. These options reflect that division of work.

- Directed an AI-assisted Go/PostgreSQL reliability lab that tests job leases, generation fencing and idempotent commits with inspectable worker-crash replays.
- Specified a one-to-eight-worker scaling study for Faultline. Matched four-worker trials measured 114.5 to 610.9 jobs/s after worker refill and admission-index changes on a single Apple M5.
- Defined recovery tests for overlapping worker failures, worker loss before result commit and stale completion. The ten measured conditions reconciled 297 accepted jobs to 287 successes and ten expected dead letters with zero duplicate committed results.
- Set the provenance and replay requirements for a reliability console that follows individual jobs across lease loss and reassignment and distinguishes observed Azure and Borg event times from modeled arrivals.

After a personal reproduction, record the revision, host, command, output and any change you made before attributing implementation or benchmarking work to yourself. [Case study](v2_case_study.md) · [Interview exercises](interview_guide.md)

---
name: debugging-from-logs
description: A short checklist for diagnosing a failed local start from logs and status. Use when a service does not come up.
---

# Debugging a failed start

1. Status first: `docker compose -p <project> ps -a` or `read_log <name>`. Note exit codes.
2. Logs: `docker compose -p <project> logs --tail 80 <service>`. Read from the first error, not the last line.
3. Common causes and outside-only fixes:
   - Port already in use → choose another with `find_free_port`, change the published port in the override.
   - Missing env var → add it in a workspace env file; never edit the project's `.env`.
   - Missing data or build artifact → check the docs for a one-time build/ingest step; run it only if it writes to git-ignored paths.
   - Dependency service not healthy → start it explicitly, wait for health.
   - Image missing → build it (`docker compose ... build <service>`), this does not modify the project folder.
4. Change one thing at a time and re-check. After three failed attempts, stop and report the exact error and what you tried.

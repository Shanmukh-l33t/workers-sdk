---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Sweep stale `.wrangler/tmp` directories whose owner PID was reused by another process

Wrangler now records the owner process start time next to the PID of each temporary directory. The startup sweep only treats an owner as live when the PID is running and the start time still matches, so a directory left by a crashed session is no longer kept just because an unrelated process got the same PID. Directories without a recorded start time, and platforms where it cannot be read, keep the previous PID-only check.

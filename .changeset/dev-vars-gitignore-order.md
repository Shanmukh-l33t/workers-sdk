---
"@cloudflare/cli-shared-helpers": patch
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Do not add `.dev.vars*` after an existing `!.dev.vars.example` exception in ignore files

The `.dev.vars` check in `maybeAppendWranglerToGitIgnoreLikeFile` now accepts existing `.dev.vars`, `.dev.vars*`, `.dev.vars.<mode>`, and `.dev.vars*.<mode>` lines, matching the `.env` check. Ignore files that already ignore `.dev.vars` and `.dev.vars.*` no longer get `.dev.vars*` appended after their `!.dev.vars.example` exception, which made the example file ignored again.

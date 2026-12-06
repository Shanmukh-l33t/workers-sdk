---
"wrangler": patch
---

Include the domain in the catch-all hint printed by `wrangler email routing rules list`

The hint suggested `wrangler email routing rules get catch-all`, which fails because `get` requires both a domain and a rule ID. It now prints `wrangler email routing rules get <domain> catch-all`.

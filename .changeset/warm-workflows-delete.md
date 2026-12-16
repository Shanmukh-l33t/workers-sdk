---
"wrangler": patch
---

Offer to delete a Worker's Workflows when `wrangler delete` removes the Worker

Deploying a Worker with a `workflows` binding creates its Workflows, but deleting the Worker left them on the account. `wrangler delete` now offers to delete the Workflows owned by the Worker, and in non-interactive contexts or with `--force` it names them and prints the `wrangler workflows delete <name>` command instead.

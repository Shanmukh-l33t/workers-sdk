---
"miniflare": patch
---

Read workerd's stdout and stderr off the main thread

Synchronous binding calls block the Node.js main thread in `Atomics.wait()`. If a Worker logged more than the output pipe could hold while a call was pending, workerd blocked writing the logs and the call never returned. Miniflare now reads the runtime's output on a worker thread, so the pipes keep draining while the main thread waits.

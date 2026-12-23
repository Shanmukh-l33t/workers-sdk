import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { removeDirSync } from "@cloudflare/workers-utils";
import { test } from "vitest";

const MINIFLARE_ENTRY = pathToFileURL(
	path.resolve(import.meta.dirname, "../../dist/src/index.js")
).href;

// The deadlock blocks the child's main thread in `Atomics.wait()`, so the
// timeout has to be enforced by this process.
const GUARD_MS = 15_000;

// Based on the reproduction in
// https://github.com/cloudflare/workers-sdk/issues/17852
const REPRO_SCRIPT = /* javascript */ `
import { Miniflare } from ${JSON.stringify(MINIFLARE_ENTRY)};

const mode = process.argv[2];
const kb = 1000;
const mf = new Miniflare({
	workers: [{
		config: {
			name: "worker",
			compatibilityDate: "2026-12-01",
			env: {
				SELF: { type: "worker", worker: "worker", exportName: "Rpc" },
				OBJECT: { type: "durable-object", worker: "worker", exportName: "Obj" },
			},
			exports: { Obj: { type: "durable-object", storage: "sqlite" } },
			manifest: {
				mainModule: "index.mjs",
				modulesRoot: process.cwd(),
				modules: {
					"index.mjs": {
						type: "esm",
						contents: \`
						import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
						const line = "x".repeat(1000);
						export class Obj extends DurableObject {}
						export class Rpc extends WorkerEntrypoint {
							log(kb) { for (let i = 0; i < kb; i++) console.log(line); return "done"; }
						}
						export default {
							fetch(request, env, ctx) {
								const kb = Number(new URL(request.url).searchParams.get("kb"));
								ctx.waitUntil((async () => {
									for (let i = 0; i < kb; i++) {
										console.log(line);
										if (i % 10 === 9) await scheduler.wait(1);
									}
								})());
								return new Response("ok");
							}
						};\`,
					},
				},
			},
		},
	}],
	handleStructuredLogs() {},
});

const env = await mf.getBindings();
if (mode === "rpc") {
	if (await env.SELF.log(kb) !== "done") throw new Error("unexpected RPC result");
} else {
	await (await mf.dispatchFetch(\`http://localhost/?kb=\${kb}\`)).text();
	for (let i = 0; i < 300; i++) env.OBJECT.idFromName(\`id-\${i}\`);
}
await mf.dispose();
console.log("done");
`;

function runRepro(mode: string) {
	// A module file rather than `--input-type=module`: that flag is inherited
	// by the eval workers Miniflare starts, which are CommonJS.
	const dir = mkdtempSync(path.join(tmpdir(), "miniflare-deadlock-"));
	const script = path.join(dir, "repro.mjs");
	writeFileSync(script, REPRO_SCRIPT);
	return new Promise<{
		stdout: string;
		stderr: string;
		code: number | null;
		timedOut: boolean;
	}>((resolve) => {
		const child = spawn(process.execPath, [script, mode], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => {
			timedOut = true;
			// SIGTERM handlers cannot run while the main thread is blocked.
			child.kill("SIGKILL");
		}, GUARD_MS);
		child.on("close", (code) => {
			clearTimeout(timer);
			removeDirSync(dir);
			resolve({ stdout, stderr, code, timedOut });
		});
	});
}

test.for(["rpc", "ids"])(
	"synchronous binding calls do not deadlock when a Worker fills stdout (%s)",
	{ timeout: 30_000 },
	async (mode, { expect }) => {
		const result = await runRepro(mode);
		expect(result.timedOut, `child timed out, stderr: ${result.stderr}`).toBe(
			false
		);
		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("done");
	}
);

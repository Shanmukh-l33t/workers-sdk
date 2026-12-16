import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, it } from "vitest";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { mockConfirm } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import { msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import type { ExpectStatic } from "vitest";

describe("delete Workflows", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	beforeEach(() => {
		setIsTTY(true);
		msw.use(
			http.get("*/accounts/:accountId/workers/durable_objects/namespaces", () =>
				HttpResponse.json({
					success: true,
					errors: [],
					messages: [],
					result: [],
				})
			)
		);
		msw.use(
			http.get("*/accounts/:accountId/workflows", () =>
				HttpResponse.json({
					success: true,
					errors: [],
					messages: [],
					result: [],
				})
			)
		);
	});

	function workflow(name: string, scriptName = "my-script") {
		return {
			name,
			id: "a476ffd6-7e0f-4ab7-afe9-51c97a444ec4",
			created_on: "2026-01-01T00:00:00Z",
			modified_on: "2026-01-01T00:00:00Z",
			script_name: scriptName,
			class_name: "ReproWorkflow",
		};
	}

	function mockListWorkflows(expect: ExpectStatic, workflows: unknown[]) {
		msw.use(
			http.get("*/accounts/:accountId/workflows", ({ params }) => {
				expect(params.accountId).toEqual("some-account-id");
				return HttpResponse.json({
					success: true,
					errors: [],
					messages: [],
					result: workflows,
				});
			})
		);
	}

	function mockDeleteWorkflow(expect: ExpectStatic, expectedName: string) {
		msw.use(
			http.delete(
				"*/accounts/:accountId/workflows/:workflowName",
				({ params }) => {
					expect(params.accountId).toEqual("some-account-id");
					expect(params.workflowName).toEqual(expectedName);
					return HttpResponse.json({ success: true, result: {} });
				},
				{ once: true }
			)
		);
	}

	function mockDeleteWorker(expect: ExpectStatic, force = false) {
		msw.use(
			http.delete(
				"*/accounts/:accountId/workers/services/:scriptName",
				({ params, request }) => {
					expect(params.accountId).toEqual("some-account-id");
					expect(params.scriptName).toEqual("my-script");
					expect(new URL(request.url).searchParams.get("force")).toEqual(
						force ? "true" : "false"
					);
					return HttpResponse.json({ success: true, result: null });
				},
				{ once: false }
			)
		);
	}

	function mockListDependencies(expect: ExpectStatic) {
		msw.use(
			http.get("*/accounts/:accountId/storage/kv/namespaces", () =>
				HttpResponse.json({
					success: true,
					errors: [],
					messages: [],
					result: [],
				})
			)
		);
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/references",
				({ params }) => {
					expect(params.scriptName).toEqual("my-script");
					return HttpResponse.json({ success: true, result: {} });
				}
			)
		);
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/tails/by-consumer/:scriptName",
				() => HttpResponse.json({ success: true, result: [] })
			)
		);
	}

	it("deletes the Worker's Workflow when confirmed", async ({ expect }) => {
		mockConfirm({
			text: `Are you sure you want to delete my-script? This action cannot be undone.`,
			result: true,
		});
		mockConfirm({
			text: `my-script also created 1 Workflow, which will remain on the account after the Worker is deleted:
- my-script-wf

Delete it as well?`,
			options: { defaultValue: false },
			result: true,
		});
		mockListDependencies(expect);
		mockListWorkflows(expect, [workflow("my-script-wf")]);
		mockDeleteWorker(expect);
		mockDeleteWorkflow(expect, "my-script-wf");

		await runWrangler("delete --name my-script");

		expect(std.out).toContain("Successfully deleted my-script");
		expect(std.out).toContain('🗑️ Deleted Workflow "my-script-wf"');
		expect(std.out).toContain("Deleted 1 Workflow.");
		expect(std.warn).toBe("");
		expect(std.err).toBe("");
	});

	it("names the surviving Workflow when deletion is declined", async ({
		expect,
	}) => {
		mockConfirm({
			text: `Are you sure you want to delete my-script? This action cannot be undone.`,
			result: true,
		});
		mockConfirm({
			text: `my-script also created 1 Workflow, which will remain on the account after the Worker is deleted:
- my-script-wf

Delete it as well?`,
			options: { defaultValue: false },
			result: false,
		});
		mockListDependencies(expect);
		mockListWorkflows(expect, [workflow("my-script-wf")]);
		mockDeleteWorker(expect);

		await runWrangler("delete --name my-script");

		expect(std.warn).toContain(
			"Left 1 Workflow on the account. Delete it with: wrangler workflows delete <name>"
		);
		expect(std.err).toBe("");
	});

	it("warns without prompting in non-interactive contexts", async ({
		expect,
	}) => {
		setIsTTY(false);
		mockListDependencies(expect);
		mockListWorkflows(expect, [workflow("my-script-wf")]);
		mockDeleteWorker(expect);

		await runWrangler("delete --name my-script");

		expect(std.warn).toContain(
			"my-script owned 1 Workflow, which remains on the account now that the Worker is gone:"
		);
		expect(std.warn).toContain("- my-script-wf");
		expect(std.warn).toContain(
			"Delete it with: wrangler workflows delete <name>"
		);
		expect(std.err).toBe("");
	});

	it("warns without prompting when --force is used", async ({ expect }) => {
		mockListDependencies(expect);
		mockListWorkflows(expect, [workflow("my-script-wf")]);
		mockDeleteWorker(expect, true);

		await runWrangler("delete --name my-script --force");

		expect(std.warn).toContain(
			"my-script owned 1 Workflow, which remains on the account now that the Worker is gone:"
		);
		expect(std.warn).toContain("- my-script-wf");
		expect(std.warn).toContain(
			"Delete it with: wrangler workflows delete <name>"
		);
		expect(std.err).toBe("");
	});

	it("ignores Workflows that the deployed Worker does not own", async ({
		expect,
	}) => {
		mockConfirm({
			text: `Are you sure you want to delete my-script? This action cannot be undone.`,
			result: true,
		});
		mockListDependencies(expect);
		mockListWorkflows(expect, [workflow("other-script-wf", "other-script")]);
		mockDeleteWorker(expect);

		await runWrangler("delete --name my-script");

		expect(std.warn).toBe("");
		expect(std.out).toContain("Successfully deleted my-script");
		expect(std.err).toBe("");
	});

	it("continues deleting the Worker when the Workflow lookup fails", async ({
		expect,
	}) => {
		mockConfirm({
			text: `Are you sure you want to delete my-script? This action cannot be undone.`,
			result: true,
		});
		msw.use(
			http.get("*/accounts/:accountId/workflows", () =>
				HttpResponse.json(
					{
						success: false,
						errors: [{ code: 10000, message: "Authentication error" }],
						messages: [],
						result: null,
					},
					{ status: 403 }
				)
			)
		);
		mockListDependencies(expect);
		mockDeleteWorker(expect);

		await runWrangler("delete --name my-script");

		expect(std.out).toContain("Successfully deleted my-script");
		expect(std.warn).toContain(
			'Could not check whether "my-script" owns any Workflows'
		);
		expect(std.err).toBe("");
	});

	it("reports a failed Workflow delete without aborting the rest", async ({
		expect,
	}) => {
		mockConfirm({
			text: `Are you sure you want to delete my-script? This action cannot be undone.`,
			result: true,
		});
		mockConfirm({
			text: `my-script also created 2 Workflows, which will remain on the account after the Worker is deleted:
- my-script-wf
- my-script-other

Delete them as well?`,
			options: { defaultValue: false },
			result: true,
		});
		mockListDependencies(expect);
		mockListWorkflows(expect, [
			workflow("my-script-wf"),
			workflow("my-script-other"),
		]);
		mockDeleteWorker(expect);
		msw.use(
			http.delete(
				"*/accounts/:accountId/workflows/:workflowName",
				({ params }) => {
					if (params.workflowName === "my-script-wf") {
						return HttpResponse.json(
							{
								success: false,
								errors: [{ code: 1000, message: "something happened" }],
								messages: [],
								result: null,
							},
							{ status: 500 }
						);
					}
					return HttpResponse.json({ success: true, result: {} });
				}
			)
		);

		await runWrangler("delete --name my-script");

		expect(std.warn).toContain('Could not delete Workflow "my-script-wf"');
		expect(std.out).toContain('🗑️ Deleted Workflow "my-script-other"');
		expect(std.out).toContain("Deleted 1 Workflow.");
		expect(std.err).toBe("");
	});
});

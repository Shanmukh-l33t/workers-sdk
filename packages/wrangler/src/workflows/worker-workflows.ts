import { fetchPagedListResult, fetchResult } from "../cfetch";
import type { Workflow } from "./types";
import type { Config } from "@cloudflare/workers-utils/config";

export type WorkerWorkflow = {
	name: string;
};

/** The Workflows that `wrangler deploy` created for a Worker. */
export async function findWorkerWorkflows(
	config: Config,
	accountId: string,
	scriptName: string
): Promise<WorkerWorkflow[]> {
	const workflows = await fetchPagedListResult<Workflow>(
		config,
		`/accounts/${accountId}/workflows`,
		undefined,
		new URLSearchParams({ per_page: "100" })
	);
	return workflows
		.filter((workflow) => workflow.script_name === scriptName)
		.map(({ name }) => ({ name }));
}

/** Delete a Workflow by name. */
export async function deleteWorkflow(
	config: Config,
	accountId: string,
	workflowName: string
): Promise<void> {
	await fetchResult(
		config,
		`/accounts/${accountId}/workflows/${workflowName}`,
		{ method: "DELETE" }
	);
}

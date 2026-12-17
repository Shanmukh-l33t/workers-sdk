import { mkdir, readFile, writeFile } from "node:fs/promises";
import Module from "node:module";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { afterEach, describe, it } from "vitest";
import { bundleWorker } from "../../deployment-bundle/bundle";
import { noopModuleCollector } from "../../deployment-bundle/module-collection";
import type { BundleOptions } from "../../deployment-bundle/bundle";

async function seedFs(files: Record<string, string>): Promise<void> {
	for (const [location, contents] of Object.entries(files)) {
		await mkdir(path.dirname(location), { recursive: true });
		await writeFile(location, contents);
	}
}

const moduleWithResolveFilename = Module as unknown as {
	_resolveFilename: (
		request: string,
		parent: NodeJS.Module | undefined,
		isMain: boolean,
		options?: { paths?: string[] }
	) => string;
};
const originalResolveFilename = moduleWithResolveFilename._resolveFilename;

/**
 * Emulate the part of Yarn PnP's patched resolution that breaks aliases:
 * require.resolve() with `paths` rejects the request instead of resolving it
 * from the project directory.
 */
function simulateYarnPnp(): void {
	moduleWithResolveFilename._resolveFilename = (
		request,
		parent,
		isMain,
		options
	) => {
		if (options?.paths) {
			throw new Error(
				`Qualified path resolution failed for ${request} with paths ${options.paths.join(", ")}`
			);
		}
		return originalResolveFilename.call(
			Module,
			request,
			parent,
			isMain,
			options
		);
	};
}

const sharedBundleOptions = {
	bundle: true,
	additionalModules: [],
	moduleCollector: noopModuleCollector,
	doBindings: [],
	workflowBindings: [],
	define: {},
	checkFetch: false,
	targetConsumer: "deploy",
	local: true,
	projectRoot: process.cwd(),
	defineNavigatorUserAgent: false,
} satisfies Partial<BundleOptions>;

describe("user aliases", () => {
	runInTempDir();

	afterEach(() => {
		moduleWithResolveFilename._resolveFilename = originalResolveFilename;
	});

	it("resolves project-relative alias targets from the project root", async ({
		expect,
	}) => {
		await seedFs({
			"src/index.js": `import { en } from "../locales/index.js";\nexport default { fetch() { return new Response(en); } };`,
			"src/english.js": `export const en = "aliased-from-project-root";`,
		});

		simulateYarnPnp();

		await bundleWorker(
			{
				file: path.resolve("src/index.js"),
				projectRoot: process.cwd(),
				configPath: undefined,
				format: "modules",
				moduleRoot: path.dirname(path.resolve("src/index.js")),
				exports: [],
			},
			path.resolve("dist"),
			// @ts-expect-error Ignore the requirement for passing undefined values
			{
				...sharedBundleOptions,
				alias: { "../locales/index.js": "./src/english.js" },
			}
		);

		const fileContents = await readFile("dist/index.js", "utf8");
		expect(fileContents).toContain("aliased-from-project-root");
	});

	it("resolves package alias targets from the project root", async ({
		expect,
	}) => {
		await seedFs({
			"src/index.js": `import { en } from "../locales/index.js";\nexport default { fetch() { return new Response(en); } };`,
			"node_modules/aliased-package/package.json": JSON.stringify({
				name: "aliased-package",
				version: "1.0.0",
			}),
			"node_modules/aliased-package/entry.js": `export const en = "aliased-from-package";`,
		});

		simulateYarnPnp();

		await bundleWorker(
			{
				file: path.resolve("src/index.js"),
				projectRoot: process.cwd(),
				configPath: undefined,
				format: "modules",
				moduleRoot: path.dirname(path.resolve("src/index.js")),
				exports: [],
			},
			path.resolve("dist"),
			// @ts-expect-error Ignore the requirement for passing undefined values
			{
				...sharedBundleOptions,
				alias: { "../locales/index.js": "aliased-package/entry.js" },
			}
		);

		const fileContents = await readFile("dist/index.js", "utf8");
		expect(fileContents).toContain("aliased-from-package");
	});
});

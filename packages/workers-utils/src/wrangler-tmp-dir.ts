import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { onExit } from "signal-exit";
import { removeDirSync } from "./fs-helpers";

/**
 * A short-lived directory. Automatically removed when the process exits, but
 * can be removed earlier by calling `remove()`.
 */
export interface EphemeralDirectory {
	path: string;
	remove(): void;
}

/**
 * Gets the path to the project's `.wrangler` folder.
 */
export function getWranglerHiddenDirPath(
	projectRoot: string | undefined
): string {
	projectRoot ??= process.cwd();
	return path.join(projectRoot, ".wrangler");
}

/**
 * Maximum age of a `.wrangler/tmp/*` entry before we treat it as orphaned and
 * eligible for the startup sweep. Tuned to avoid touching any directory a
 * concurrent wrangler session might still own.
 */
const STALE_WRANGLER_TMP_DIR_MS = 24 * 60 * 60 * 1000;

/**
 * Tracks tmp roots already swept by this process so repeated
 * `getWranglerTmpDir` calls within one wrangler invocation only scan once.
 */
const sweptTmpRoots = new Set<string>();

/**
 * Suffix of the sibling file that records the PID (and start token) of the process owning a
 * temporary directory. The directory name itself is unchanged, because it can
 * appear in user-facing output such as the startup profile path.
 */
const OWNER_FILE_SUFFIX = ".pid";

/**
 * Path of the owner file for the temporary directory at `dirPath`.
 */
function ownerFilePath(dirPath: string): string {
	return `${dirPath}${OWNER_FILE_SUFFIX}`;
}

/**
 * Returns a token that identifies one incarnation of the process with the
 * given ID: its start time as reported by the OS. A reused PID gets a
 * different token. Returns `undefined` when it cannot be determined.
 *
 * shortcut: Windows is not supported, so liveness there stays PID-only; upgrade
 * by querying the process creation time if PID reuse is reported on Windows.
 */
function getProcessStartToken(pid: number): string | undefined {
	try {
		if (process.platform === "linux") {
			// Field 22 is the start time; the command name (field 2) may contain
			// spaces, so count fields from after its closing parenthesis.
			const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
			return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || undefined;
		}
		if (process.platform !== "win32") {
			return (
				execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
					timeout: 2000,
				}).trim() || undefined
			);
		}
	} catch {
		/* the process is gone or the lookup is unavailable */
	}
	return undefined;
}

let ownStartToken: string | undefined | null = null;

/**
 * The content of the owner file for this process: `<pid>` followed by
 * `:<start token>` when the token is available.
 */
function ownerRecord(): string {
	ownStartToken =
		ownStartToken === null ? getProcessStartToken(process.pid) : ownStartToken;
	return ownStartToken
		? `${process.pid}:${ownStartToken}`
		: String(process.pid);
}

/**
 * Reads the owner of a temporary directory. Returns `undefined` for
 * directories without a valid owner file, such as those made by older
 * versions of wrangler. `token` is missing for owner files without one.
 */
function readOwner(
	dirPath: string
): { pid: number; token: string | undefined } | undefined {
	try {
		const content = fs.readFileSync(ownerFilePath(dirPath), "utf8").trim();
		const sep = content.indexOf(":");
		const pid = Number(sep === -1 ? content : content.slice(0, sep));
		return Number.isInteger(pid) && pid > 0
			? { pid, token: sep === -1 ? undefined : content.slice(sep + 1) }
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether a process with the given ID is still running. `EPERM` means it
 * exists but belongs to another user, so it still counts as alive.
 */
function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Whether the recorded owner is still the same running process. A reused PID
 * has a different start token, so it is not the owner. If either token is
 * unknown the PID alone decides.
 */
function isLiveOwner(owner: {
	pid: number;
	token: string | undefined;
}): boolean {
	if (!isProcessAlive(owner.pid)) {
		return false;
	}
	const current = owner.token ? getProcessStartToken(owner.pid) : undefined;
	return current === undefined || current === owner.token;
}

/**
 * Removes stale `.wrangler/tmp/*` entries left behind by previous wrangler
 * sessions that exited abnormally (SIGKILL, OOM, host crash) and so missed
 * the `signal-exit` cleanup. Runs at most once per tmp root per process.
 *
 * Exported for tests.
 */
export function sweepStaleWranglerTmpDirs(tmpRoot: string): void {
	if (sweptTmpRoots.has(tmpRoot)) {
		return;
	}
	sweptTmpRoots.add(tmpRoot);

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(tmpRoot, { withFileTypes: true });
	} catch {
		return;
	}

	const dirNames = new Set(
		entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
	);
	const cutoff = Date.now() - STALE_WRANGLER_TMP_DIR_MS;
	for (const entry of entries) {
		// Owner files whose directory has already been removed are orphans.
		if (entry.isFile() && entry.name.endsWith(OWNER_FILE_SUFFIX)) {
			const dirName = entry.name.slice(0, -OWNER_FILE_SUFFIX.length);
			if (!dirNames.has(dirName)) {
				removeFileQuietly(path.join(tmpRoot, entry.name));
			}
			continue;
		}
		if (!entry.isDirectory()) {
			continue;
		}
		// An idle session's directory keeps an old mtime while it is still in
		// use, so a live owner must be checked before the age.
		const entryPath = path.join(tmpRoot, entry.name);
		const owner = readOwner(entryPath);
		if (owner !== undefined && isLiveOwner(owner)) {
			continue;
		}
		try {
			if (fs.statSync(entryPath).mtimeMs < cutoff) {
				removeDirSync(entryPath);
				removeFileQuietly(ownerFilePath(entryPath));
			}
		} catch {
			/* best effort - another process may have removed it first */
		}
	}
}

/**
 * Deletes a file, ignoring errors such as the file already being gone.
 */
function removeFileQuietly(filePath: string): void {
	try {
		fs.rmSync(filePath, { force: true });
	} catch {
		/* best effort */
	}
}

/**
 * Gets a temporary directory in the project's `.wrangler` folder with the
 * specified prefix. We create temporary directories in `.wrangler` as opposed
 * to the OS's temporary directory to avoid issues with different drive letters
 * on Windows. For example, when `esbuild` outputs a file to a different drive
 * than the input sources, the generated source maps are incorrect.
 */
export function getWranglerTmpDir(
	projectRoot: string | undefined,
	prefix: string,
	cleanup = true
): EphemeralDirectory {
	const tmpRoot = path.join(getWranglerHiddenDirPath(projectRoot), "tmp");
	fs.mkdirSync(tmpRoot, { recursive: true });
	sweepStaleWranglerTmpDirs(tmpRoot);

	const tmpPrefix = path.join(tmpRoot, `${prefix}-`);
	const tmpDir = fs.realpathSync(fs.mkdtempSync(tmpPrefix));
	// Record the owner so the startup sweep skips this directory while we run.
	fs.writeFileSync(ownerFilePath(tmpDir), ownerRecord());

	const cleanupDir = () => {
		if (cleanup) {
			try {
				removeDirSync(tmpDir);
			} catch {
				/* best effort */
			}
			removeFileQuietly(ownerFilePath(tmpDir));
		}
	};
	const removeExitListener = onExit(cleanupDir);

	return {
		path: tmpDir,
		remove() {
			removeExitListener();
			cleanupDir();
		},
	};
}

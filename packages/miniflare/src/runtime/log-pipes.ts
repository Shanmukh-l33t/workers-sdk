import { createConnection } from "node:net";
import { PassThrough } from "node:stream";
import { Worker } from "node:worker_threads";
import type { Socket } from "node:net";

/**
 * Reads workerd's stdout and stderr on a worker thread.
 *
 * The main thread blocks in `Atomics.wait()` while a synchronous binding call
 * waits for workerd. If that thread is also the only reader of the output
 * pipes, a Worker logging more than a pipe holds stops workerd in `write()`
 * and both sides wait on each other. Reading the pipes on a worker thread
 * keeps them draining while the main thread is blocked.
 *
 * See https://github.com/cloudflare/workers-sdk/issues/17852
 */
const READER_SCRIPT = /* javascript */ `
const { parentPort } = require("node:worker_threads");
const { createServer } = require("node:net");
const ports = {};
function listen(name) {
  const server = createServer((socket) => {
    socket.on("data", (chunk) => parentPort.postMessage({ name, chunk }));
    socket.on("end", () => parentPort.postMessage({ name, end: true }));
    socket.on("error", () => {});
  });
  server.listen(0, "127.0.0.1", () => {
    ports[name] = server.address().port;
    if (ports.stdout !== undefined && ports.stderr !== undefined) {
      parentPort.postMessage({ ports });
    }
  });
}
listen("stdout");
listen("stderr");
`;

export interface LogPipes {
	/** Connected sockets to give `spawn()` as workerd's stdout and stderr. */
	stdout: Socket;
	stderr: Socket;
	/** Output chunks relayed from the reader thread. */
	output: { stdout: PassThrough; stderr: PassThrough };
	/** Resolves once both pipes ended or the reader stopped. */
	drained: Promise<void>;
	close(): void;
}

function connect(port: number): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = createConnection({ host: "127.0.0.1", port });
		const onError = (error: Error) => reject(error);
		socket.once("error", onError);
		socket.once("connect", () => {
			socket.off("error", onError);
			// The child holds the other end; late errors must not crash the host.
			socket.on("error", () => {});
			resolve(socket);
		});
	});
}

export async function createLogPipes(): Promise<LogPipes> {
	const worker = new Worker(READER_SCRIPT, { eval: true });

	const ports = await new Promise<{ stdout: number; stderr: number }>(
		(resolve, reject) => {
			worker.once("message", (message) => resolve(message.ports));
			worker.once("error", reject);
			worker.once("exit", () =>
				reject(new Error("Log reader worker exited before listening"))
			);
		}
	);

	const sockets: Socket[] = [];
	let stdout: Socket;
	let stderr: Socket;
	try {
		stdout = await connect(ports.stdout);
		sockets.push(stdout);
		stderr = await connect(ports.stderr);
		sockets.push(stderr);
	} catch (error) {
		for (const socket of sockets) {
			socket.destroy();
		}
		void worker.terminate();
		throw error;
	}

	const output = { stdout: new PassThrough(), stderr: new PassThrough() };
	const ended = { stdout: false, stderr: false };
	let open = 2;
	let resolveDrained!: () => void;
	const drained = new Promise<void>((resolve) => {
		resolveDrained = resolve;
	});
	const finish = (name: "stdout" | "stderr") => {
		if (ended[name]) {
			return;
		}
		ended[name] = true;
		output[name].end();
		if (--open === 0) {
			resolveDrained();
		}
	};
	const finishBoth = () => {
		finish("stdout");
		finish("stderr");
	};
	worker.on("message", (message) => {
		if (message.end) {
			finish(message.name);
		} else {
			output[message.name as "stdout" | "stderr"].write(message.chunk);
		}
	});
	worker.on("error", finishBoth);
	worker.on("exit", finishBoth);
	// The reader must not keep the process alive on its own.
	worker.unref();

	let closed = false;
	return {
		stdout,
		stderr,
		output,
		drained,
		close() {
			if (closed) {
				return;
			}
			closed = true;
			void worker.terminate();
			stdout.destroy();
			stderr.destroy();
			finishBoth();
			resolveDrained();
		},
	};
}

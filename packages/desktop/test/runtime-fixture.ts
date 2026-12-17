import { expect } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readJsonl } from "@oh-my-pi/pi-utils/stream";
import type { RpcServerFrame, RpcWireCommands } from "../../coding-agent/src/modes/rpc/wire/rpc-wire.generated";

// Run against the same rpc-ui process as the desktop, with a loopback-only test provider.
export function runtimeCommand() {
	const bin = process.env.TOKENBUDDY_TEST_BINARY;
	return bin ? [bin] : [process.execPath, path.resolve(import.meta.dir, "../../coding-agent/src/cli.ts")];
}

export function testEnvironment(home: string) {
	return {
		HOME: home,
		PATH: process.env.PATH,
		PI_CODING_AGENT_DIR: path.join(home, "agent"),
		PI_NEUTRAL_PROMPTS: "1",
		NODE_ENV: "test",
	};
}

export async function openProject(cwd: string, home: string, model?: string) {
	await fs.mkdir(cwd, { recursive: true });
	const child = Bun.spawn(
		[
			...runtimeCommand(),
			"--mode",
			"rpc-ui",
			"--no-tools",
			"--no-skills",
			"--no-context-files",
			"--offline",
			...(model ? ["--model", model] : []),
		],
		{
			cwd,
			env: testEnvironment(home),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "ignore",
			timeout: 90000,
		},
	);
	const stream = readJsonl<RpcServerFrame>(child.stdout);
	let seq = 0;
	async function call<T extends keyof RpcWireCommands>(
		cmd: { type: T } & (RpcWireCommands[T]["params"] extends undefined ? object : RpcWireCommands[T]["params"]),
	) {
		const id = String(++seq);
		child.stdin.write(JSON.stringify({ ...cmd, id }) + "\n");
		while (true) {
			const { value, done } = await stream.next();
			if (done) throw new Error("RPC child exited before answering " + cmd.type);
			if (value.type !== "response" || value.id !== id) continue;
			if (!value.success) throw new Error(value.error);
			return { data: value.data as RpcWireCommands[T]["result"] };
		}
	}
	async function turn(message: string) {
		await call({ type: "prompt", message });
		while (true) {
			const { value, done } = await stream.next();
			if (done) throw new Error("No model result");
			if (value.type === "prompt_result") {
				expect(value.status).toBe("completed");
				return;
			}
		}
	}
	return {
		call,
		turn,
		async [Symbol.asyncDispose]() {
			child.stdin.end();
			await child.exited;
		},
	};
}

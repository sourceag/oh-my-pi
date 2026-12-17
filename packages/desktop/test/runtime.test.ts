import { expect, it } from "bun:test";
import * as path from "node:path";
import { readJsonl } from "@oh-my-pi/pi-utils/stream";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import type { Frame } from "../src/session";

// Exercise the actual model boundary without relying on user credentials or the network.
it("omits harness branding from generated prompts and leaves the workspace unchanged after denied writes", async () => {
	await using project = await TempDir.create(path.join(import.meta.dir, "../测试 项目-"));
	const profile = project.join("profile");
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			if (request.method !== "POST") return Response.json({ data: [{ id: "fixture" }] });
			const raw = await request.text();
			requests.push(raw);
			const write = requests.length === 1;
			const delta = write
				? {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "write-1",
								type: "function",
								function: {
									name: "write",
									arguments: JSON.stringify({ path: "denied.txt", content: "unexpected" }),
								},
							},
						],
					}
				: { role: "assistant", content: "done" };
			const chunks = [
				{ delta, finish_reason: null },
				{ delta: {}, finish_reason: write ? "tool_calls" : "stop" },
			];
			const body = chunks
				.map(
					part =>
						"data: " +
						JSON.stringify({
							id: "chatcmpl-local",
							object: "chat.completion.chunk",
							model: "fixture",
							created: 0,
							choices: [{ index: 0, ...part }],
						}) +
						"\n\n",
				)
				.join("");
			return new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		},
	});
	try {
		await Bun.write(
			path.join(profile, "models.yml"),
			Bun.YAML.stringify({
				providers: {
					localtest: {
						baseUrl: "http://127.0.0.1:" + server.port + "/v1",
						auth: "none",
						api: "openai-completions",
						models: [{ id: "fixture", name: "Fixture", reasoning: false }],
					},
				},
			}),
		);
		// Keep the parent checkout's project instructions out of the clean fixture.
		const bin = process.env.TOKENBUDDY_TEST_BINARY;
		const command = bin ? [bin] : [process.execPath, path.resolve(import.meta.dir, "../../coding-agent/src/cli.ts")];
		const proc = Bun.spawn(
			[
				...command,
				"--mode",
				"rpc-ui",
				"--approval-mode",
				"always-ask",
				"--offline",
				"--no-tools",
				"--tools",
				"read,grep,edit,write,bash,ask",
				"--no-skills",
				"--no-session",
				"--no-context-files",
				"--model",
				"localtest/fixture",
			],
			{
				cwd: project.path(),
				env: {
					PATH: process.env.PATH,
					HOME: project.path(),
					PI_CODING_AGENT_DIR: profile,
					PI_NEUTRAL_PROMPTS: "1",
				},
				stdin: "pipe",
				stdout: "pipe",
				stderr: "ignore",
				timeout: 55000,
			},
		);
		const send = (frame: object) => proc.stdin.write(JSON.stringify(frame) + "\n");
		const actions: string[] = [];
		try {
			send({ id: "test", type: "prompt", message: "create denied.txt" });
			for await (const event of readJsonl<Frame>(proc.stdout)) {
				if (event.type === "extension_ui_request" && event.approval) {
					const deny = event.options?.find(value => value === "Deny");
					if (!deny) throw new Error("Missing deny action");
					send({ type: "extension_ui_response", id: event.id, value: deny });
					actions.push("denied");
				}
				if (event.type === "prompt_result") {
					actions.push(event.status);
					proc.stdin.end();
				}
			}
			expect(await proc.exited).toBe(0);
			expect(actions).toEqual(["denied", "completed"]);
			expect(await Bun.file(project.join("denied.txt")).exists()).toBe(false);
			expect(requests[0]).toContain("create denied.txt");
			// Check both the first system+user turn and the assistant/tool continuation.
			for (const request of requests) {
				const matches = request.match(
					/\b(?:omp|oh[-_ ]?my[-_ ]?pi|tokenbuddy|claude code|codex cli|gemini cli|opencode)\b/gi,
				);
				expect(matches).toBeNull();
			}
		} finally {
			if (proc.exitCode === null) proc.kill();
			await proc.exited;
		}
	} finally {
		server.stop(true);
	}
}, 65000);

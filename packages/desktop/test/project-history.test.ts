import { expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import { openProject } from "./runtime-fixture";

it("keeps same-named projects isolated, persists pin/rename, and refuses cross-project activation", async () => {
	const runs = path.resolve(import.meta.dir, "../../../runs");
	await fs.mkdir(runs, { recursive: true });
	await using temp = await TempDir.create(path.join(runs, "sessions-"));
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			if (req.method === "GET") return Response.json({ data: [{ id: "offline" }] });
			const choices = [
				{ delta: { role: "assistant", content: "reply" }, finish_reason: null },
				{ delta: {}, finish_reason: "stop" },
			];
			const stream = choices
				.map(
					value =>
						"data: " +
						JSON.stringify({
							id: "chatcmpl-demo",
							object: "chat.completion.chunk",
							created: 0,
							model: "offline",
							choices: [{ index: 0, ...value }],
						}) +
						"\n\n",
				)
				.join("");
			return new Response(stream + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		},
	});
	await Bun.write(
		temp.join("agent", "models.yml"),
		Bun.YAML.stringify({
			providers: {
				fixture: {
					baseUrl: "http://127.0.0.1:" + server.port + "/v1",
					api: "openai-completions",
					auth: "none",
					models: [{ id: "offline", name: "Local fixture", reasoning: false }],
				},
			},
		}),
	);
	const one = temp.join("alpha", "demo");
	const two = temp.join("beta", "demo");
	let first = "";
	{
		await using a = await openProject(one, temp.path(), "fixture/offline");
		await a.turn("first project");
		first = (await a.call<"get_state">({ type: "get_state" })).data.sessionId;
		await a.call({ type: "set_session_name", name: "初始名称" });
		await a.call({ type: "new_session" });
		await a.turn("second session");
		await a.call({ type: "set_session_name", name: "新的会话" });
		await a.call({ type: "update_session", sessionId: first, title: "已重命名" });
		await a.call({ type: "update_session", sessionId: first, pinned: true });
		const list = await a.call<"list_sessions">({ type: "list_sessions" });
		expect(list.data.sessions.map(s => [s.title, s.pinned])).toEqual([
			["已重命名", true],
			["新的会话", false],
		]);
		await Bun.write(path.join(one, "项目 入口.ts"), "export {};");
		const paths = await a.call<"project_files">({ type: "project_files", query: "入口" });
		expect(paths.data.files).toContain("项目 入口.ts");
		const changes = await a.call<"workspace_changes">({ type: "workspace_changes" });
		expect(changes.data.root).toBe(await fs.realpath(one));
	}
	{
		await using b = await openProject(two, temp.path(), "fixture/offline");
		const local = (await b.call<"get_state">({ type: "get_state" })).data.sessionId;
		expect((await b.call<"list_sessions">({ type: "list_sessions" })).data.sessions).toEqual([]);
		await expect(b.call({ type: "switch_session", sessionId: first, projectOnly: true })).rejects.toThrow(
			/this project/,
		);
		await expect(b.call({ type: "update_session", sessionId: first, title: "wrong" })).rejects.toThrow(
			/this project/,
		);
		expect((await b.call<"get_state">({ type: "get_state" })).data.sessionId).toBe(local);
	}
	await using again = await openProject(one, temp.path(), "fixture/offline");
	await again.call({ type: "switch_session", sessionId: first, projectOnly: true });
	expect((await again.call<"get_state">({ type: "get_state" })).data.sessionId).toBe(first);
	expect((await again.call<"list_sessions">({ type: "list_sessions" })).data.sessions[0]).toMatchObject({
		id: first,
		title: "已重命名",
		pinned: true,
	});
	const latest = await again.call({ type: "get_history_page", limit: 1 });
	expect(latest.data.messages.map(m => m.role)).toEqual(["assistant"]);
	expect(latest.data.nextCursor).toBeString();
	await again.turn("new messages while reading history");
	const older = await again.call({ type: "get_history_page", limit: 1, cursor: latest.data.nextCursor });
	expect(older.data.messages.map(m => m.role)).toEqual(["user"]);
	expect(older.data.totalMessages).toBe(latest.data.totalMessages);
	await again.call({ type: "update_session", sessionId: first, pinned: false });
	expect(
		(await again.call<"list_sessions">({ type: "list_sessions" })).data.sessions.find(s => s.id === first)?.pinned,
	).toBe(false);
}, 120000);

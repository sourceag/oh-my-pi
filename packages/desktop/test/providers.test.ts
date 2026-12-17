import { expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import { providerAddress } from "../../coding-agent/src/config/provider-address";
import { openProject, runtimeCommand, testEnvironment } from "./runtime-fixture";

interface Result {
	apis?: string[];
	providers?: { id: string; models: string[]; hasKey: boolean; modelConfigs?: unknown[] }[];
	model?: { id: string; contextWindow?: number; maxTokens?: number; input?: string[] };
	models?: string[];
	error?: string;
}
const testKey = "local-" + crypto.randomUUID();
const changedKey = "updated-" + crypto.randomUUID();
const base = { name: "自定义网关", api: "openai-completions", apiKey: testKey, editing: false };
const provider = "custom-" + base.name;

async function request(home: string, operation: object): Promise<Result> {
	const child = Bun.spawn([...runtimeCommand(), "models", "--provider-request"], {
		cwd: home,
		env: testEnvironment(home),
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
		timeout: 30000,
	});
	child.stdin.write(JSON.stringify(operation));
	child.stdin.end();
	const [code, stdout, stderr] = await Promise.all([
		child.exited,
		Bun.readableStreamToText(child.stdout),
		Bun.readableStreamToText(child.stderr),
	]);
	for (const secret of [testKey, changedKey]) expect((stdout + stderr).includes(secret)).toBe(false);
	expect(code).toBe(0);
	return JSON.parse(stdout);
}

it("flags HTTP credentials on each private IPv4 range but not HTTPS or local loopback connections", () => {
	for (const host of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1"]) {
		expect(providerAddress("http://" + host + ":8317/v1")).toMatchObject({ lanHttp: true });
	}
	for (const address of [
		"https://172.28.0.2/v1",
		"https://example.com/v1",
		"http://localhost:8080",
		"http://127.8.0.1",
		"http://[::1]:8317/v1",
	]) {
		expect(providerAddress(address)).toMatchObject({ lanHttp: false });
	}
});

it("refuses HTTP outside the private ranges and hostnames disguised as LAN addresses", () => {
	for (const host of [
		"11.0.0.1",
		"172.15.255.255",
		"172.32.0.0",
		"192.169.0.1",
		"0.0.0.0",
		"169.254.169.254",
		"10.0.0.1.example.com",
		"192.168.1.1@public.example",
		"example.local",
		"10.1",
		"0x0a000001",
		"192.168.1.256",
	]) {
		expect("error" in providerAddress("http://" + host + "/v1")).toBe(true);
	}
	for (const address of [
		"http://user@10.1.0.5/",
		"http://10.1.0.5/v1?token=x",
		"http://10.1.0.5/#name",
		"ftp://10.1.0.5/v1",
	]) {
		expect("error" in providerAddress(address)).toBe(true);
	}
});

it("round-trips a private HTTP gateway through the runtime without opening a connection or persisting a key in YAML", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-lan-"));
	const baseUrl = "http://172.24.1.2:8317/v1";
	const save = { action: "save", ...base, baseUrl: baseUrl + "/", models: ["demo"] };
	expect((await request(temp.path(), save)).error).toBeUndefined();
	const list = await request(temp.path(), { action: "list" });
	expect(list.providers).toMatchObject([{ id: provider, baseUrl, hasKey: true, models: ["demo"] }]);
	const config = temp.join("agent", "models.yml");
	const before = await Bun.file(config).text();
	expect(before.includes(testKey)).toBe(false);
	const rejected = await request(temp.path(), { ...save, name: "public", baseUrl: "http://172.32.0.1/v1" });
	expect(rejected.error).toContain("HTTPS");
	expect(await Bun.file(config).text()).toBe(before);
}, 60000);

it("configures the first provider before a project opens, rotates its key and updates an idle picker without restarting", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-test-"));
	const home = temp.path();
	const turns: { model: string; valid: boolean }[] = [];
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			if (url.pathname === "/compat/models" && req.headers.get("authorization") === "Bearer " + testKey)
				return Response.json({
					data: [{ id: "demo" }, { id: "demo" }, { id: "later" }, { id: "never", output_modalities: ["image"] }],
				});
			if (url.pathname !== "/compat/chat/completions") return new Response(null, { status: 404 });
			const { model } = (await req.json()) as { model: string };
			turns.push({
				model,
				valid: req.headers.get("authorization") === "Bearer " + (model === "later" ? changedKey : testKey),
			});
			const chunk = {
				id: "chatcmpl-test",
				object: "chat.completion.chunk",
				created: 0,
				model,
				choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }],
			};
			const stop = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
			return new Response(
				"data: " + JSON.stringify(chunk) + "\n\ndata: " + JSON.stringify(stop) + "\n\ndata: [DONE]\n\n",
				{
					headers: { "content-type": "text/event-stream" },
				},
			);
		},
	});
	const fields = { ...base, baseUrl: server.url.origin + "/compat/" };
	const listing = await request(home, { action: "list" });
	expect(listing.apis).toContain(fields.api);
	expect(listing.apis).not.toContain("openai-decisions");
	const roster = await request(home, { action: "discover", ...fields });
	expect(roster).toEqual({ models: ["demo", "later"] });
	const config = temp.join("agent", "models.yml");
	expect(await Bun.file(config).exists()).toBe(false);
	const saved = await request(home, { action: "save", ...fields, models: ["demo", "demo"] });
	expect(saved.providers).toMatchObject([{ id: provider, hasKey: true, models: ["demo"] }]);
	expect((await Bun.file(config).text()).includes(testKey)).toBe(false);
	expect((await fs.stat(config)).mode & 0o777).toBe(0o600);
	const existing = { ...fields, editing: true, apiKey: "" };
	expect(await request(home, { ...existing, action: "discover" })).toEqual(roster);
	const project = temp.join("project");
	await using session = await openProject(project, home);
	const initial = (await session.call({ type: "get_state" })).data;
	expect(initial.model).toMatchObject({ provider, id: "demo" });
	await session.turn("first");
	const edit = await request(home, { ...existing, action: "save", models: ["demo", "later"], apiKey: changedKey });
	expect(edit.error).toBeUndefined();
	await session.call({ type: "reload_models" });
	const picker = (await session.call({ type: "get_model_picker", query: "later" })).data;
	expect(picker.rows.map(row => [row.provider, row.id])).toContainEqual([provider, "later"]);
	await session.call({ type: "set_model", provider, modelId: "later" });
	await session.turn("second");
	expect(turns).toContainEqual({ model: "demo", valid: true });
	expect(turns).toContainEqual({ model: "later", valid: true });
	expect(turns.filter(turn => !turn.valid)).toEqual([]);
	expect((await session.call({ type: "get_state" })).data.sessionId).toBe(initial.sessionId);
}, 120000);

it("applies overrides to the running model without changing the session and restores inherited settings after reset", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-model-"));
	const home = temp.path();
	const calls: { id: string; limit: number | undefined; effort?: string }[] = [];
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			if (!req.url.endsWith("/chat/completions")) return Response.json({ data: [] });
			const body = (await req.json()) as {
				model: string;
				max_tokens?: number;
				max_completion_tokens?: number;
				reasoning_effort?: string;
			};
			calls.push({
				id: body.model,
				limit: body.max_tokens ?? body.max_completion_tokens,
				effort: body.reasoning_effort,
			});
			const first = {
				id: "chatcmpl-edit",
				object: "chat.completion.chunk",
				created: 0,
				model: body.model,
				choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
			};
			const last = { ...first, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
			return new Response(
				"data: " + JSON.stringify(first) + "\n\ndata: " + JSON.stringify(last) + "\n\ndata: [DONE]\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
	const id = "team/primary";
	const baseUrl = server.url.origin + "/v1";
	const lookup = { action: "model_defaults", name: base.name, api: base.api, baseUrl, modelId: id };
	const suggested = await request(home, lookup);
	expect(await Bun.file(temp.join("agent", "agent.db")).exists()).toBe(false);
	const save = { ...base, action: "save", baseUrl, models: [id, "side"] };
	expect((await request(home, save)).error).toBeUndefined();
	await using session = await openProject(temp.join("project"), home, provider + "/" + id);
	const initial = (await session.call({ type: "get_state" })).data;
	expect(initial.model).toMatchObject({
		id,
		contextWindow: suggested.model?.contextWindow,
		maxTokens: suggested.model?.maxTokens,
	});
	const edit = { ...save, editing: true, apiKey: "" };
	const config = {
		id,
		name: "测试主模型",
		contextWindow: 65536,
		maxTokens: 2048,
		input: ["text", "image"],
		supportsTools: true,
		reasoning: true,
		thinking: { mode: "effort", efforts: ["low", "high"], defaultLevel: "low", effortMap: { high: "strong" } },
	};
	const second = { id: "side", input: ["text"], reasoning: false, supportsTools: false };
	const changed = await request(home, { ...edit, modelConfigs: [config, second] });
	expect(changed.error).toBeUndefined();
	await session.call({ type: "reload_models" });
	const running = (await session.call({ type: "get_state" })).data;
	expect(running.sessionId).toBe(initial.sessionId);
	expect(running.model).toMatchObject(config);
	expect(running.thinkingLevels).toEqual(["off", "auto", "low", "high"]);
	await session.call({ type: "set_thinking_level", level: "high" });
	await session.turn("use configured output limit");
	expect(calls).toContainEqual({ id, limit: 2048, effort: "strong" });
	const before = (await session.call({ type: "get_messages_page", limit: 5 })).data.messages;
	await request(home, { ...edit, models: ["side", id] });
	const reloaded = await request(home, { action: "list" });
	expect(reloaded.providers?.[0].modelConfigs).toEqual([second, config]);
	const reset = await request(home, { ...edit, modelConfigs: [{ id }] });
	expect(reset.providers?.[0].modelConfigs).toEqual([second]);
	await session.call({ type: "reload_models" });
	const restored = (await session.call({ type: "get_state" })).data;
	expect(restored.model).toMatchObject({
		id,
		name: initial.model?.name,
		contextWindow: initial.model?.contextWindow,
		maxTokens: initial.model?.maxTokens,
		input: initial.model?.input,
	});
	expect((await session.call({ type: "get_messages_page", limit: 5 })).data.messages).toEqual(before);
}, 90000);

it("rejects invalid model edits and route injection before updating either credentials or the selected list", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-invalid-"));
	const id = "primary";
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			return req.headers.get("authorization") === "Bearer " + testKey
				? Response.json({ data: [{ id }] })
				: new Response(null, { status: 401 });
		},
	});
	const save = { ...base, action: "save", baseUrl: server.url.origin + "/v1", models: [id] };
	expect((await request(temp.path(), save)).error).toBeUndefined();
	const file = temp.join("agent", "models.yml");
	const before = await Bun.file(file).text();
	for (const invalid of [
		{ contextWindow: 1024, maxTokens: 2048 },
		{ contextWindow: 3.5 },
		{ maxTokens: Number.MAX_SAFE_INTEGER },
		{ input: ["image"] },
		{ headers: { Authorization: "forbidden" } },
		{ baseUrl: "https://example.com/v1" },
		{ reasoning: true, thinking: { mode: "effort", efforts: ["high"], defaultLevel: "low" } },
		{ reasoning: true, thinking: { mode: "effort", efforts: ["low"], effortMap: { high: "other" } } },
		{ name: changedKey },
	]) {
		const result = await request(temp.path(), {
			...save,
			editing: true,
			apiKey: changedKey,
			modelConfigs: [{ id, ...invalid }],
		});
		expect(result.error).toBeString();
	}
	expect(await Bun.file(file).text()).toBe(before);
	const check = await request(temp.path(), { ...save, action: "discover", editing: true, apiKey: "" });
	expect(check.models).toEqual([id]);
}, 60000);

it("adds and removes a second provider in an already populated picker without changing the active model", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-reload-"));
	const baseUrl = "http://127.0.0.1:1/v1";
	await Bun.write(
		temp.join("agent", "models.yml"),
		Bun.YAML.stringify({
			providers: { fixture: { baseUrl, api: base.api, auth: "none", models: [{ id: "offline" }] } },
		}),
	);
	await using session = await openProject(temp.join("second"), temp.path(), "fixture/offline");
	const snapshot = (await session.call({ type: "get_model_picker_snapshot", query: "offline" })).data;
	expect(snapshot.picker.rows.some(row => row.current && row.id === "offline")).toBe(true);
	const rows = async () =>
		(await session.call({ type: "get_model_picker_snapshot", query: provider + "/" })).data.picker.rows.filter(
			row => row.provider === provider,
		);
	expect(await rows()).toEqual([]);
	const result = await request(temp.path(), {
		action: "save",
		...base,
		api: "openai-responses",
		baseUrl,
		models: ["proxy/one"],
	});
	expect(result.error).toBeUndefined();
	await session.call({ type: "reload_models" });
	expect((await rows()).map(row => row.id)).toEqual(["proxy/one"]);
	expect((await session.call({ type: "get_state" })).data.model).toMatchObject({ provider: "fixture", id: "offline" });
	await request(temp.path(), { action: "remove", name: base.name });
	await session.call({ type: "reload_models" });
	expect(await rows()).toEqual([]);
}, 60000);

it("discovers Anthropic and paged Gemini rosters using their native authentication and only returns chat IDs", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-protocols-"));
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const url = new URL(req.url);
			if (
				url.pathname === "/proxy/v1/models" &&
				req.headers.get("x-api-key") === testKey &&
				req.headers.has("anthropic-version")
			)
				return Response.json({ data: [{ id: "messages-fixture" }] });
			if (
				url.pathname === "/v1beta/models" &&
				!url.searchParams.has("key") &&
				req.headers.get("x-goog-api-key") === testKey
			) {
				if (url.searchParams.get("pageToken") === "next")
					return Response.json({
						models: [{ name: "models/b", supportedGenerationMethods: ["generateContent"] }],
					});
				return Response.json({
					models: [
						{ name: "models/a", supportedGenerationMethods: ["generateContent"] },
						{ name: "models/embedding", supportedGenerationMethods: ["embedContent"] },
					],
					nextPageToken: "next",
				});
			}
			return new Response(null, { status: 401 });
		},
	});
	const discover = (api: string, suffix: string) =>
		request(temp.path(), { ...base, action: "discover", api, baseUrl: server.url.origin + suffix });
	expect(await discover("anthropic-messages", "/proxy")).toEqual({ models: ["messages-fixture"] });
	expect(await discover("google-generative-ai", "/v1beta")).toEqual({ models: ["a", "b"] });
}, 60000);

it("keeps credentials scoped to the saved route, rejects command keys, and preserves unrelated YAML on add and remove", async () => {
	await using temp = await TempDir.create(path.join(import.meta.dir, "../provider-security-"));
	const home = temp.path();
	let redirected = false;
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			if (req.url.endsWith("/redirect/models")) return Response.redirect(new URL("/other", req.url));
			if (req.url.endsWith("/other")) redirected = true;
			return new Response(testKey, { status: 401 });
		},
	});
	const file = temp.join("agent", "models.yml");
	await Bun.write(file, "# keep this comment\nproviders:\n  custom-existing:\n    apiKey: EXTERNAL_ENV\n");
	const save = { action: "save", ...base, baseUrl: server.url.origin + "/v1", models: ["manual/id"] };
	expect((await request(home, { ...save, action: "discover" })).error).toContain("API Key");
	expect(
		(await request(home, { ...save, action: "discover", baseUrl: server.url.origin + "/redirect" })).error,
	).toContain("重定向");
	expect(redirected).toBe(false);
	expect((await request(home, { ...save, apiKey: "!env" })).error).toContain("API Key");
	expect((await request(home, { ...save, baseUrl: "http://127.example.com/v1" })).error).toContain("HTTPS");
	expect((await request(home, { ...save, name: "existing" })).error).toBeString();
	expect((await request(home, save)).error).toBeUndefined();
	const changed = { ...save, editing: true, action: "discover", apiKey: "", baseUrl: server.url.origin + "/other" };
	expect((await request(home, changed)).error).toBeString();
	expect((await request(home, { action: "remove", name: save.name })).providers).toEqual([]);
	const text = await Bun.file(file).text();
	expect(text).toContain("# keep this comment");
	expect(Bun.YAML.parse(text)).toEqual({ providers: { "custom-existing": { apiKey: "EXTERNAL_ENV" } } });
	expect((await request(home, save)).error).toBeUndefined();
}, 120000);

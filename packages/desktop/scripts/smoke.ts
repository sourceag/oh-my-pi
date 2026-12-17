import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils/temp";

const release = path.resolve(import.meta.dir, "../src-tauri/target/release");
const executable = path.join(release, "bundle/macos/tokenbuddy.app/Contents/MacOS/tokenbuddy");
await using temp = await TempDir.create(path.join(release, "model-check-"));
const env = {
	PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
	HOME: temp.path(),
	PI_CODING_AGENT_DIR: temp.join("agent"),
	NODE_ENV: "test",
};
// Seed the same credential-backed provider flow the UI uses. No real key or external model required.
const runtime = path.resolve(path.dirname(executable), "../Resources/tokenbuddy-runtime");
const seed = Bun.spawn([runtime, "models", "--provider-request"], {
	cwd: temp.path(),
	env,
	stdin: "pipe",
	stdout: "pipe",
	stderr: "ignore",
	timeout: 60000,
});
seed.stdin.write(
	JSON.stringify({
		action: "save",
		name: "fixture",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:1/v1",
		apiKey: crypto.randomUUID(),
		models: ["smoke"],
	}),
);
seed.stdin.end();
const snapshot = await Bun.readableStreamToText(seed.stdout);
if ((await seed.exited) !== 0 || !JSON.parse(snapshot).providers?.[0]?.hasKey)
	throw new Error("Could not prepare the isolated provider.");
const child = Bun.spawn([executable, "--smoke-test"], {
	cwd: temp.path(),
	env,
	stdout: "pipe",
	stderr: "inherit",
	timeout: 90000,
});
const output = await Bun.readableStreamToText(child.stdout);
if ((await child.exited) !== 0 || !output.includes("provider settings and RPC v2 picker OK")) {
	throw new Error("The installed WebView did not complete the provider and model picker probe.");
}
process.stdout.write(output);

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils/temp";

const release = path.resolve(import.meta.dir, "../src-tauri/target/release");
const executable = path.join(release, "bundle/macos/tokenbuddy.app/Contents/MacOS/tokenbuddy");
await using temp = await TempDir.create(path.join(release, "启动 测试-"));
const project = temp.join("本地 项目");
await fs.mkdir(project);
// RPC startup requires a resolvable model even for a get_state probe.
// Isolate discovery, credentials and project settings from the developer's profile.
await Bun.write(
	temp.join("agent", "models.yml"),
	Bun.YAML.stringify({
		providers: {
			localtest: {
				baseUrl: "http://127.0.0.1:1/v1",
				auth: "none",
				api: "openai-completions",
				models: [{ id: "smoke", name: "Local smoke test", reasoning: false }],
			},
		},
	}),
);
const proc = Bun.spawn([executable, "--smoke-test"], {
	cwd: project,
	env: {
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
		HOME: temp.path(),
		NODE_ENV: "test",
		PI_CODING_AGENT_DIR: temp.join("agent"),
	},
	stdout: "pipe",
	stderr: "inherit",
	timeout: 90000,
});
const output = await Bun.readableStreamToText(proc.stdout);
process.stdout.write(output);
if ((await proc.exited) !== 0 || !output.includes("get_state OK, runtime closed")) {
	throw new Error("桌面窗口未完成运行时握手与关闭检查");
}

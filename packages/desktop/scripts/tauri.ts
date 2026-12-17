import * as fs from "node:fs/promises";
import * as path from "node:path";
import { MIN_BUN_VERSION } from "@oh-my-pi/pi-utils/dirs";
import { isEexist } from "@oh-my-pi/pi-utils/fs-error";
import { $ } from "bun";
import { resolveRustToolchain } from "../../../scripts/rust-toolchain";

if (process.platform !== "darwin") throw new Error("The desktop target is macOS.");
if (Bun.semver.order(Bun.version, MIN_BUN_VERSION) < 0) throw new Error("Use Bun " + MIN_BUN_VERSION + " or later.");
const root = path.resolve(import.meta.dir, "../../..");
const { env } = await resolveRustToolchain();
// Tauri launches the frontend and runtime build in new processes.
env.PATH = path.dirname(process.execPath) + path.delimiter + env.PATH;

// The source loader and the binary embedder both use packages/natives/native.
// Preserve a developer's own build. The embedder verifies its release stamp.
const tag = process.platform + "-" + process.arch;
const target = path.join(root, "packages/natives/native", "pi_natives." + tag + ".node");
if (!(await Bun.file(target).exists())) {
	let source: string | undefined;
	try {
		source = Bun.resolveSync("@oh-my-pi/pi-natives-" + tag, import.meta.dir);
	} catch {
		// Optional platform packages can be omitted by an install policy.
	}
	if (source && source.startsWith(root + path.sep)) {
		try {
			await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
		} catch (error) {
			if (!isEexist(error)) throw error;
		}
	} else {
		await $`bun run build:native`.cwd(root).env(env);
	}
}
const cli = Bun.spawn(["tauri", ...Bun.argv.slice(2)], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exitCode = await cli.exited;

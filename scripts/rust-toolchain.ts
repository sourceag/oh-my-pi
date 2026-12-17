import * as path from "node:path";
import { $ } from "bun";

const repoRoot = path.join(import.meta.dir, "..");

async function resolveCargoBinary(): Promise<string> {
	// On macOS runners, Homebrew's `rustup-init` binary is on PATH before the
	// rustup proxies in `$CARGO_HOME/bin`, and invoking it as `cargo` falls
	// through to its installer mode ("unexpected argument 'nextest' found").
	// Ask rustup directly for the cargo binary of the repository's toolchain.
	// rustup lets RUSTUP_TOOLCHAIN override `rust-toolchain.toml`, and a
	// caller's shell can carry one (mise exports its global rust pin into every
	// shell it starts), so it is left out here: the gates are the pinned
	// toolchain's, whatever toolchain the caller's shell names.
	const env: Record<string, string | undefined> = { ...process.env };
	delete env.RUSTUP_TOOLCHAIN;
	const result = await $`rustup which cargo`.cwd(repoRoot).env(env).quiet().nothrow();
	if (result.exitCode === 0) {
		const resolved = result.stdout.toString().trim();
		if (resolved !== "") return resolved;
	}
	return "cargo";
}

/**
 * The rustup toolchain a resolved cargo belongs to, read from its path
 * (`<RUSTUP_HOME>/toolchains/<toolchain>/bin/cargo`), or `undefined` when the
 * cargo is not a rustup toolchain's own binary.
 */
function toolchainOfCargo(cargo: string): string | undefined {
	const bin = path.dirname(cargo);
	const toolchainDir = path.dirname(bin);
	if (path.basename(bin) !== "bin" || path.basename(path.dirname(toolchainDir)) !== "toolchains") return undefined;
	return path.basename(toolchainDir);
}

/** Use the repository's compiler for both direct Cargo calls and tools that launch Cargo. */
export async function resolveRustToolchain(): Promise<{ cargoBinary: string; env: Record<string, string> }> {
	const cargoBinary = await resolveCargoBinary();
	const env: Record<string, string> = { ...(process.env as Record<string, string>) };
	if (path.isAbsolute(cargoBinary)) {
		// Cargo subprocesses (notably `rustc -vV` from `cargo metadata`) resolve
		// via PATH; ensure the active toolchain bin dir wins over Homebrew's
		// rustup-init shadow on macOS runners.
		const toolchainBin = path.dirname(cargoBinary);
		const pathSep = path.delimiter;
		const currentPath = env.PATH ?? env.Path ?? "";
		env.PATH = currentPath === "" ? toolchainBin : `${toolchainBin}${pathSep}${currentPath}`;
		// cargo looks for its `fmt` and `clippy` subcommands in `$CARGO_HOME/bin`
		// before PATH when PATH does not name that directory, and the rustup
		// proxies there take their toolchain from RUSTUP_TOOLCHAIN when it is
		// set. A caller's RUSTUP_TOOLCHAIN (mise exports its global rust pin into
		// every shell it starts) then runs another toolchain's rustfmt and clippy
		// than the cargo resolved above. Name that cargo's own toolchain, so one
		// toolchain runs the whole task.
		const toolchain = toolchainOfCargo(cargoBinary);
		if (toolchain !== undefined) env.RUSTUP_TOOLCHAIN = toolchain;
	}
	return { cargoBinary, env };
}

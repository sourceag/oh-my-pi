import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { workspaceChanges } from "@oh-my-pi/pi-coding-agent/modes/rpc/workspace-changes";
import * as vcs from "@oh-my-pi/pi-natives/vcs";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import { initWorktreeFixture } from "./helpers/git-worktree";

describe("workspaceChanges", () => {
	test("lists changes without contents and shows both stages even when the worktree matches HEAD", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, []);
		const repo = vcs.requireGit(cwd);
		const file = path.join(cwd, "lesson.txt");
		await Bun.write(file, "staged\n");
		await repo.stageFiles(["lesson.txt"]);
		await Bun.write(file, "before\n");
		await Bun.write(path.join(cwd, "原有 修改.txt"), "private draft\n");
		const list = await workspaceChanges(cwd);
		expect(list.files).toContainEqual({ path: "lesson.txt", status: "MM" });
		expect(list.files).toContainEqual({ path: "原有 修改.txt", status: "??" });
		expect(list.diff).toBeUndefined();
		expect(list.baseline).toContain((await repo.headSha())!.slice(0, 8));
		const review = await workspaceChanges(cwd, "lesson.txt");
		expect(review.diff).toContain("-before\n+staged");
		expect(review.diff).toContain("-staged\n+before");
		expect(review.diff).not.toContain("private draft");
		expect((await repo.showBlob(":0:lesson.txt")).data.toString()).toBe("staged\n");
		expect(await Bun.file(file).text()).toBe("before\n");
	});

	test("separates an untracked replacement from the staged deletion at the same path", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, []);
		const file = path.join(cwd, "lesson.txt");
		await fs.unlink(file);
		expect((await workspaceChanges(cwd, "lesson.txt")).diff).toContain("-before");
		await vcs.requireGit(cwd).stageFiles(["lesson.txt"]);
		await Bun.write(file, "replacement\n");
		const review = await workspaceChanges(cwd, "lesson.txt");
		expect(review.files).toEqual([{ path: "lesson.txt", status: "D?" }]);
		expect(review.diff).toContain("-before");
		expect(review.diff).toContain("+replacement");
	});

	test("shows the previous path for a staged rename without a spurious second file", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, []);
		const repo = vcs.requireGit(cwd);
		await repo.configSet("status.renames", "true");
		await fs.rename(path.join(cwd, "lesson.txt"), path.join(cwd, "new name.txt"));
		await repo.stageFiles(["lesson.txt", "new name.txt"]);
		const review = await workspaceChanges(cwd, "new name.txt");
		expect(review.files).toEqual([{ path: "new name.txt", status: "R " }]);
		expect(review.diff).toContain("--- a/lesson.txt");
		expect(review.diff).toContain("+++ b/new name.txt");
	});

	test("distinguishes a non-repository from an unborn branch, including staged and untracked additions", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const outside = await workspaceChanges(temp.path());
		expect(outside.files).toEqual([]);
		expect(outside.notice).toContain("Git");
		const { cwd } = await initWorktreeFixture(temp, []);
		// Switch the fixture's HEAD to an unborn branch while retaining its index.
		await Bun.write(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/unborn\n");
		await Bun.write(path.join(cwd, "新 建.txt"), "new text\n");
		const added = await workspaceChanges(cwd, "lesson.txt");
		expect(added.baseline).toContain("空树");
		expect(added.diff).toContain("+before");
		const untracked = await workspaceChanges(cwd, "新 建.txt");
		expect(untracked.diff).toContain("+new text");
		expect(untracked.diff).not.toContain("+before");
	});

	test("only serves changed project-relative files, even inside a larger checkout", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, [], {
			files: { "app/clean": "unchanged", "app/sub/file.txt": "original\n", sibling: "old\n" },
		});
		const project = path.join(cwd, "app");
		await Bun.write(path.join(cwd, "sibling"), "unrelated\n");
		await Bun.write(path.join(project, "sub/file.txt"), "changed\n");
		const review = await workspaceChanges(project, "sub/file.txt");
		expect(review.files).toEqual([{ path: "sub/file.txt", status: " M" }]);
		expect(review.diff).toContain("-original\n+changed");
		for (const file of ["../sibling", path.join(cwd, "sibling"), "clean", ":(glob)**"]) {
			const denied = await workspaceChanges(project, file);
			expect(denied.diff).toBeUndefined();
			expect(JSON.stringify(denied)).not.toContain("unrelated");
		}
	});

	test.skipIf(process.platform === "win32")("never follows a new link into an unrelated directory", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, []);
		await Bun.write(temp.join("elsewhere"), "unrelated data");
		await fs.symlink(temp.join("elsewhere"), path.join(cwd, "linked.txt"));
		const review = await workspaceChanges(cwd, "linked.txt");
		expect(review.diff).toBeUndefined();
		expect(JSON.stringify(review)).not.toContain("unrelated data");
		const repo = vcs.requireGit(cwd);
		await repo.stageFiles(["linked.txt"]);
		await repo.commitCreate("add link", { noVerify: true });
		await fs.unlink(path.join(cwd, "linked.txt"));
		const removed = await workspaceChanges(cwd, "linked.txt");
		expect(removed.diff).toBeUndefined();
		expect(JSON.stringify(removed)).not.toContain(temp.join("elsewhere"));
	});

	test("withholds credentials in deleted text and secret filenames, binary data and oversized files", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const credential = "ghp_" + "A".repeat(36);
		const { cwd } = await initWorktreeFixture(temp, [], { files: { "config.txt": credential } });
		await fs.unlink(path.join(cwd, "config.txt"));
		await Bun.write(path.join(cwd, ".env.local"), "private");
		await Bun.write(path.join(cwd, "blob"), new Uint8Array([65, 0, 66]));
		await Bun.write(path.join(cwd, "large"), "x".repeat(256 * 1024 + 1));
		for (const file of ["config.txt", ".env.local", "blob", "large"]) {
			const review = await workspaceChanges(cwd, file);
			expect(review.diff).toBeUndefined();
			expect(JSON.stringify(review)).not.toContain(credential);
			expect(review.files.some(entry => entry.path === ".env.local")).toBe(false);
		}
	});

	test("caps a large file list and diff, and warns when either is incomplete", async () => {
		await using temp = await TempDir.create("rpc-changes-");
		const { cwd } = await initWorktreeFixture(temp, []);
		await Bun.write(path.join(cwd, "000"), "一行\n".repeat(2200));
		await Promise.all(Array.from({ length: 310 }, (_, i) => Bun.write(path.join(cwd, "file-" + i), "new\n")));
		const list = await workspaceChanges(cwd);
		expect(list.files.length).toBe(300);
		expect(list.notice).toContain("部分");
		const review = await workspaceChanges(cwd, "000");
		expect(review.diff).toContain("+一行");
		expect(review.diff!.split("\n").length).toBeLessThanOrEqual(1500);
		expect(review.notice).toContain("差异");
	});
});

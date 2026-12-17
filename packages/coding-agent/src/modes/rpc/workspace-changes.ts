import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isCredentialFileName, structuredPatchHunks, type VcsGitRepo } from "@oh-my-pi/pi-natives";
import * as vcs from "@oh-my-pi/pi-natives/vcs";
import { isProbablyBinaryHeader } from "@oh-my-pi/pi-utils";
import { containedRealPath, UrlContainmentError } from "../../internal-urls/filesystem-resource";
import { detectPastedSecrets } from "../../secrets/detect";
import { truncateHead } from "../../tools/streaming-output";
import { encodeGitDiffPath } from "../../utils/git-diff-paths";

export interface WorkspaceChanges {
	root: string;
	baseline: string;
	/** Project-relative path and Git porcelain XY (index, worktree). */
	files: Array<{ path: string; status: string }>;
	diff?: string;
	notice?: string;
}

const MAX_FILES = 300;
const MAX_LIST_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const TOO_LARGE = "单个文件超过 256 KiB，已跳过预览。";
const SPECIAL_FILE = "不预览符号链接、硬链接或特殊文件。";
const PRIVATE_PART = /^(?:\.(?:git|jj|ssh|aws|azure|kube|gnupg|docker)|\.?auth\.json|\.?secrets?(?:\..*)?)$/i;
const SECRET_ASSIGNMENT = /(?:password|api[_-]?key|secret|token|authorization)["']?[ \t]*[:=][ \t]*["']?[^\s"'{};,]+/i;

class PreviewUnavailable extends Error {}

function reviewable(name: string, prefix: string): boolean {
	return (
		name.startsWith(prefix) &&
		!/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/.test(name) &&
		name
			.split("/")
			.every(
				part =>
					part &&
					part !== "." &&
					part !== ".." &&
					!PRIVATE_PART.test(part) &&
					!isCredentialFileName(part.toLowerCase()),
			) &&
		!detectPastedSecrets(name).some(span => span.kind === "pattern")
	);
}

function text(bytes: Uint8Array): string {
	if (bytes.byteLength > MAX_FILE_BYTES) throw new PreviewUnavailable(TOO_LARGE);
	if (isProbablyBinaryHeader(bytes)) throw new PreviewUnavailable("二进制或非 UTF-8 文件无法预览。");
	const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	// Inspect complete versions before extracting hunks, including credentials in removed lines.
	if (SECRET_ASSIGNMENT.test(content) || detectPastedSecrets(content).length) {
		throw new PreviewUnavailable("文件可能包含凭证，已隐藏差异。");
	}
	return content;
}

async function workingText(root: string, file: string, read: boolean): Promise<string> {
	const target = path.join(root, file);
	if ((await containedRealPath(target, root, "workspace", file)) !== target)
		throw new PreviewUnavailable(SPECIAL_FILE);
	const stat = await fs.lstat(target);
	if (!stat.isFile() || stat.nlink !== 1) throw new PreviewUnavailable(SPECIAL_FILE);
	if (!read) return "";
	if (stat.size > MAX_FILE_BYTES) throw new PreviewUnavailable(TOO_LARGE);
	const handle = await fs.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try {
		const opened = await handle.stat();
		if (
			opened.dev !== stat.dev ||
			opened.ino !== stat.ino ||
			opened.nlink !== 1 ||
			(await fs.realpath(target)) !== target
		) {
			throw new PreviewUnavailable(SPECIAL_FILE);
		}
		return text(
			await Bun.file(handle.fd)
				.slice(0, MAX_FILE_BYTES + 1)
				.bytes(),
		);
	} finally {
		await handle.close();
	}
}

async function preview(
	repo: VcsGitRepo,
	result: WorkspaceChanges,
	prefix: string,
	head: string | null | undefined,
	{ path: file, status }: WorkspaceChanges["files"][number],
	original: string,
): Promise<void> {
	const [x, y] = status;
	if (status.includes("U") || status === "AA" || status === "DD")
		throw new PreviewUnavailable("文件存在合并冲突，请在编辑器中检查。");
	if (status.includes("T")) throw new PreviewUnavailable(SPECIAL_FILE);
	const staged = x !== " " && x !== "?";
	const unstaged = y !== " ";
	const work = y === "D" || status === "D " ? null : await workingText(result.root, file, unstaged);
	let before: string | null = null;
	// An unchanged index is identical to HEAD. Check the tree mode even for a deleted worktree link.
	if (head && x !== "?" && x !== "A" && y !== "A") {
		const info = await repo.treeEntryInfo(head, prefix + original);
		if (info?.kind !== "blob") throw new PreviewUnavailable(SPECIAL_FILE);
		if (info.size > MAX_FILE_BYTES) throw new PreviewUnavailable(TOO_LARGE);
		const blob = await repo.readTreeBlob(head, prefix + original, MAX_FILE_BYTES);
		if (blob.truncated) throw new PreviewUnavailable(TOO_LARGE);
		before = text(blob.data);
	}
	let index = staged ? null : before;
	if (staged && x !== "D") {
		const blob = await repo.showBlob(":0:" + prefix + file, MAX_FILE_BYTES);
		if (blob.truncated) throw new PreviewUnavailable(TOO_LARGE);
		index = text(blob.data);
	}

	// Keep both stages visible even when an unstaged edit cancels a staged one.
	const patches: string[] = [];
	let truncated = false;
	function append(label: string, from: string, oldText: string | null, newText: string | null) {
		const lines = [
			label,
			"--- " + (oldText === null ? "/dev/null" : encodeGitDiffPath("a/" + from)),
			"+++ " + (newText === null ? "/dev/null" : encodeGitDiffPath("b/" + file)),
		];
		for (const h of structuredPatchHunks(oldText ?? "", newText ?? "", 3)) {
			const fromLine = h.oldLines ? h.oldStart : h.oldStart - 1;
			const toLine = h.newLines ? h.newStart : h.newStart - 1;
			lines.push(`@@ -${fromLine},${h.oldLines} +${toLine},${h.newLines} @@`, h.lines.join("\n"));
		}
		if (lines.length === 3) lines.push("（无文本差异）");
		const patch = truncateHead(lines.join("\n"), { maxLines: 1500, maxBytes: 64 * 1024 });
		if (patch.truncated) truncated = true;
		patches.push(patch.content);
	}
	if (staged) append("已暂存", original, before, index);
	if (unstaged) append(y === "?" ? "未跟踪" : "未暂存", file, index, work);
	if (truncated) result.notice = (result.notice ?? "") + "差异过长，仅显示部分内容。";
	result.diff = patches.join("\n\n");
}

/** Read only the connected project's changes. Never use the request as a pathspec or revision. */
export async function workspaceChanges(cwd: string, file?: string): Promise<WorkspaceChanges> {
	const result: WorkspaceChanges = { root: cwd, baseline: "", files: [] };
	try {
		result.root = await fs.realpath(cwd);
		const repo = vcs.repo(result.root)?.asGit();
		const prefix = repo?.prefixOf(result.root);
		if (!repo || prefix == null) return { ...result, notice: "当前项目不在 Git 工作区内。" };
		const [head, porcelain] = await Promise.all([
			repo.headSha(),
			repo.statusPorcelain({
				nulTerminated: true,
				untracked: "all",
				pathspecs: prefix ? [":(literal)" + prefix] : [],
			}),
		]);
		result.baseline = (head ? "HEAD " + head.slice(0, 8) : "空树（尚无 HEAD）") + " → 暂存区 → 工作区";
		const records = porcelain.matchAll(/([^\0]*)\0/g);
		const entries = new Map<string, { path: string; status: string }>();
		let original: string | undefined;
		let bytes = 0;
		let hidden = false;
		let limited = !!porcelain && !porcelain.endsWith("\0");
		for (const [, record] of records) {
			const status = record.slice(0, 2);
			const name = record.slice(3);
			// Porcelain -z places the source of a rename/copy after the destination.
			const source = /[RC]/.test(status) ? records.next().value?.[1] : name;
			if (!source || !reviewable(name, prefix) || (source !== name && !reviewable(source, prefix))) {
				hidden = true;
				continue;
			}
			const relative = name.slice(prefix.length);
			const existing = entries.get(relative);
			if (existing && status === "??") {
				// Staged deletion followed by an untracked replacement at the same path.
				existing.status = existing.status[0] + "?";
				continue;
			}
			const entry = { path: relative, status };
			bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
			if (entries.size >= MAX_FILES || bytes > MAX_LIST_BYTES) {
				limited = true;
				break;
			}
			entries.set(relative, entry);
			if (relative === file) original = source.slice(prefix.length);
		}
		result.files = [...entries.values()];
		if (limited) result.notice = "文件较多，仅列出部分变更。";
		if (hidden) result.notice = (result.notice ?? "") + "已隐藏敏感或不支持的路径。";
		if (file != null) {
			const entry = entries.get(file);
			if (!entry || !original) throw new PreviewUnavailable("所选文件不在可审查的变更列表中。");
			await preview(repo, result, prefix, head, entry, original);
		}
	} catch (error) {
		// Native diagnostics can include private paths and command output.
		result.notice =
			(result.notice ?? "") +
			(error instanceof PreviewUnavailable
				? error.message
				: error instanceof UrlContainmentError
					? SPECIAL_FILE
					: "无法读取工作区变更，请刷新后重试。");
	}
	return result;
}

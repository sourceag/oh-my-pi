import { invoke } from "@tauri-apps/api/core";
import { Brain, ChevronDown, FileText, SquareTerminal } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { extractAtFilePrefix, findLeadingSlashCommandStart } from "../../coding-agent/src/autocomplete/tokens";
import type { Attachment } from "./session";
import type { Workspace } from "./useWorkspace";

const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const maxText = 128 * 1024;
const maxPayload = 4 * 1024 * 1024;

export function imageSource(file: Attachment) {
	return imageTypes.has(file.mimeType) ? `data:${file.mimeType};base64,${file.data}` : undefined;
}

// Check the selected MIME against the bytes before constructing a preview URL in the WebView.
export function encodeImage(bytes: Uint8Array, mime: string): string {
	const header = String.fromCharCode(...bytes.subarray(0, 12));
	const valid =
		(mime === "image/jpeg" && header.startsWith("\xff\xd8\xff")) ||
		(mime === "image/png" && header.startsWith("\x89PNG\r\n\x1a\n")) ||
		(mime === "image/gif" && /^GIF8[79]a/.test(header)) ||
		(mime === "image/webp" && header.startsWith("RIFF") && header.slice(8) === "WEBP");
	if (!valid) throw new Error("图片内容与文件格式不符。");
	// Safari 15 has no Uint8Array.toBase64. Stay below the argument limit of fromCharCode.
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

/** Preflight the whole selection before allocating file buffers. A failed batch never changes the draft. */
export async function readAttachments(files: File[], existing: Attachment[]): Promise<Attachment[]> {
	if (existing.length + files.length > 6) throw new Error("每条消息最多添加 6 个附件。");
	const encoder = new TextEncoder();
	let text = 0;
	let images = 0;
	for (const item of existing) {
		if (imageTypes.has(item.mimeType)) images += item.data.length;
		else text += encoder.encode(item.data).length;
	}
	for (const file of files) {
		if (!file.size) throw new Error("不能添加空文件。");
		if (encoder.encode(file.name).length > 1024) throw new Error("附件名称过长。");
		if (imageTypes.has(file.type)) images += 4 * Math.ceil(file.size / 3);
		else if (file.type.startsWith("image/") || file.type === "application/pdf") {
			throw new Error("只支持 PNG、JPEG、GIF、WebP 图片和 UTF-8 文本文件。");
		} else text += file.size;
	}
	if (text > maxText) throw new Error("文本附件合计不能超过 128 KiB。");
	if (text + images > maxPayload) throw new Error("附件编码后合计不能超过 4 MiB。");

	const added: Attachment[] = [];
	for (const file of files) {
		const bytes = new Uint8Array(await file.arrayBuffer());
		if (imageTypes.has(file.type)) {
			const image = { name: file.name, mimeType: file.type, data: encodeImage(bytes, file.type) };
			const preview = new Image();
			preview.src = imageSource(image)!;
			try {
				await preview.decode();
			} catch {
				throw new Error("无法解码图片，请检查文件格式。");
			}
			added.push(image);
		} else {
			let data: string;
			try {
				data = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				throw new Error("文本附件必须是有效的 UTF-8 文件。");
			}
			if (!data || bytes.some(byte => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 12)) {
				throw new Error("不能添加空文本或二进制文件。");
			}
			added.push({ name: file.name, mimeType: "text/plain", data });
		}
	}
	return added;
}

export const levelLabels = new Map([
	["off", "关闭"],
	["auto", "自动"],
	["minimal", "最低"],
	["low", "低"],
	["medium", "中"],
	["high", "高"],
	["xhigh", "极高"],
	["max", "最高"],
	["persistent", "持续"],
]);

export function ReasoningLevel({ workspace: w }: { workspace: Workspace }) {
	if (!w.model || !w.levels.length || w.disconnected) return null;
	const current = w.level && w.levels.includes(w.level) ? w.level : "";
	const label = current ? (levelLabels.get(current) ?? current) : "推理";
	return (
		<label className="tool-button level-trigger" title={current ? "推理等级 · " + label : "选择推理等级"}>
			<Brain />
			<span>{label}</span>
			<ChevronDown />
			<select
				aria-label="推理等级"
				value={current}
				disabled={!w.ready}
				onChange={e => void w.changeLevel(e.currentTarget.value)}
			>
				{!current && (
					<option value="" disabled>
						选择推理等级
					</option>
				)}
				{w.levels.map(level => (
					<option key={level} value={level}>
						{levelLabels.get(level) ?? level}
					</option>
				))}
			</select>
		</label>
	);
}

interface Token {
	kind: "file" | "command";
	query: string;
	start: number;
	end: number;
}

export function completionAt(draft: string, end: number): Token | null {
	const before = draft.slice(0, end);
	const slash = findLeadingSlashCommandStart(before);
	if (slash !== null && !/[\s/]/.test(before.slice(slash + 1))) {
		return { kind: "command", query: before.slice(slash + 1), start: slash, end };
	}
	const prefix = extractAtFilePrefix(before.slice(before.lastIndexOf("\n") + 1));
	if (!prefix || before[before.length - prefix.length - 1] === "=") return null;
	const quoted = prefix.startsWith('@"');
	return {
		kind: "file",
		query: prefix.slice(quoted ? 2 : 1),
		start: end - prefix.length,
		end: quoted && draft[end] === '"' ? end + 1 : end,
	};
}

// Match the quoted syntax read by coding-agent's extractFileMentions. Never introduce a second mention.
export function fileReference(path: string): string | null {
	if (!path || path.trim() !== path || /[\r\n]|^s:/i.test(path)) return null;
	if (/^[\w./-]+$/.test(path) && !path.endsWith(".")) return "@" + path;
	if (!path.includes('"')) return '@"' + path + '"';
	return path.includes("'") ? null : "@'" + path + "'";
}

export function insertCompletion(draft: string, token: Token, insert: string) {
	const after = draft.slice(token.end);
	const prefix = draft.slice(0, token.start) + insert;
	return { text: prefix + (/^\s/.test(after) ? after : " " + after), cursor: prefix.length + 1 };
}

interface Choice {
	label: string;
	insert: string;
	description?: string;
}

function useProjectFiles(id: number, sessionId: string | null, query: string | undefined) {
	const [files, setFiles] = useState<Choice[] | "failed" | null>(null);
	useLayoutEffect(() => {
		setFiles(null);
		if (query === undefined) return;
		let disposed = false;
		const timer = window.setTimeout(
			() => {
				void invoke<string[]>("project_files", { id, query })
					.then(paths => {
						if (disposed) return;
						setFiles(
							paths.flatMap(label => {
								const insert = fileReference(label);
								return insert ? [{ label, insert }] : [];
							}),
						);
					})
					.catch(() => {
						if (!disposed) setFiles("failed");
					});
			},
			query ? 140 : 0,
		);
		return () => {
			disposed = true;
			window.clearTimeout(timer);
		};
	}, [id, sessionId, query]);
	return files;
}

export function useCompletions(w: Workspace) {
	const id = useId();
	const [cursor, setCursor] = useState<number | null>(null);
	const [index, setIndex] = useState(0);
	const selected = useRef<HTMLButtonElement>(null);
	const caret = useRef<number | null>(null);
	useLayoutEffect(() => {
		setCursor(null);
	}, [w.connectionId, w.sessionId]);
	const token = w.ready && cursor !== null ? completionAt(w.draft, cursor) : null;
	const file = token?.kind === "file";
	const files = useProjectFiles(w.connectionId, w.sessionId, file ? token.query : undefined);
	const choices: Choice[] = file
		? Array.isArray(files)
			? files
			: []
		: token
			? w.commands
					.filter(c => c.name.toLowerCase().startsWith(token.query.toLowerCase()))
					.map(c => ({ label: "/" + c.name, insert: "/" + c.name, description: c.description }))
			: [];
	const active = index < choices.length ? index : 0;
	const Icon = file ? FileText : SquareTerminal;
	const hint = !file
		? "没有匹配的命令"
		: files === null
			? "正在搜索项目文件…"
			: files === "failed"
				? "无法搜索项目文件"
				: "没有匹配的文件";
	useLayoutEffect(() => {
		selected.current?.scrollIntoView({ block: "nearest" });
	}, [active, files]);
	useLayoutEffect(() => {
		if (caret.current === null) return;
		w.editor.current?.setSelectionRange(caret.current, caret.current);
		caret.current = null;
	});

	function track(input: HTMLTextAreaElement) {
		setCursor(input.selectionStart === input.selectionEnd ? input.selectionStart : null);
		setIndex(0);
	}
	function choose(item: Choice) {
		if (!token) return;
		const next = insertCompletion(w.draft, token, item.insert);
		caret.current = next.cursor;
		w.setDraft(next.text);
		setCursor(null);
		w.editor.current?.focus();
	}
	function handleKey(e: KeyboardEvent<HTMLTextAreaElement>) {
		if (!token || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
		if (e.key === "Escape") setCursor(null);
		else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && choices.length) {
			setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length);
		} else if (e.key === "Enter" || (e.key === "Tab" && choices.length)) {
			if (choices[active]) choose(choices[active]);
			else if (!file || files !== null) setCursor(null);
		} else return false;
		e.preventDefault();
		return true;
	}
	return {
		track,
		handleKey,
		input: {
			"aria-autocomplete": "list" as const,
			"aria-controls": token ? id : undefined,
			"aria-activedescendant": choices.length ? id + active : undefined,
			onBlur: () => setCursor(null),
		},
		menu: token && (
			<div
				id={id}
				className="flyout input-menu"
				role="listbox"
				aria-label={file ? "项目文件" : "可用命令"}
				onMouseDown={e => e.preventDefault()}
			>
				{!choices.length && <p role="status">{hint}</p>}
				{choices.map((item, i) => (
					<button
						key={item.label}
						ref={active === i ? selected : undefined}
						id={id + i}
						tabIndex={-1}
						role="option"
						aria-selected={active === i}
						title={item.description || item.label}
						onClick={() => choose(item)}
					>
						<Icon />
						<span>{item.label}</span>
						{item.description && <small>{item.description}</small>}
					</button>
				))}
			</div>
		),
	};
}

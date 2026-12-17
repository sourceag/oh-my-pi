import { invoke } from "@tauri-apps/api/core";
import {
	ArrowUp,
	Check,
	ChevronDown,
	CloudOff,
	CodeXml,
	FileText,
	FolderClosed,
	FolderOpen,
	GitPullRequest,
	LoaderCircle,
	Paperclip,
	Play,
	Search,
	ShieldCheck,
	Square,
	Box,
	Plus,
	X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { imageSource, readAttachments, ReasoningLevel, useCompletions } from "./InputTools";
import { PaperElevation } from "./PaperElevation";
import { Glyph, IconButton, Modal, nameOf, theme } from "./WorkspaceUI";
import type { Attachment, Model } from "./session";
import type { Workspace } from "./useWorkspace";
import understand from "./prompts/understand.md?raw" with { type: "text" };
import review from "./prompts/review.md?raw" with { type: "text" };
import test from "./prompts/test.md?raw" with { type: "text" };
import "./input-tools.css";

function greeting(hour: number) {
	if (hour < 5) return "夜深了";
	if (hour < 12) return "早上好";
	if (hour < 14) return "中午好";
	if (hour < 18) return "下午好";
	return "晚上好";
}

export function Welcome({ starting }: { starting: boolean }) {
	const [hour, setHour] = useState(() => new Date().getHours());
	const appearance = theme.useSystemTheme();
	useEffect(() => {
		const timer = window.setInterval(() => setHour(new Date().getHours()), 60000);
		return () => window.clearInterval(timer);
	}, []);
	return (
		<div className="welcome">
			{appearance === "light" ? (
				<PaperElevation />
			) : (
				<div className="glass-emblem" aria-hidden="true">
					<span>
						<Glyph />
					</span>
				</div>
			)}
			<h1>{starting ? "正在连接本地助手…" : greeting(hour) + "，今天想做点什么？"}</h1>
		</div>
	);
}

export function Models({ workspace: w, close }: { workspace: Workspace; close: () => void }) {
	const [query, setQuery] = useState("");
	const [list, setList] = useState<Model[] | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let disposed = false;
		setFailed(false);
		setList(null);
		let timer = window.setTimeout(readPicker, query ? 160 : 0);
		async function readPicker() {
			try {
				const { picker, pending } = await invoke<{ picker: { rows: Model[] }; pending: boolean }>("models", {
					id: w.connectionId,
					query,
				});
				if (disposed) return;
				setList(pending && !picker.rows.length ? null : picker.rows);
				// Local choices are usable even while unrelated catalogs are loading.
				if (pending) timer = window.setTimeout(readPicker, 1000);
			} catch {
				if (!disposed) setFailed(true);
			}
		}
		return () => {
			disposed = true;
			window.clearTimeout(timer);
		};
	}, [query, w.connectionId]);
	return (
		<>
			<label className="search-field">
				<Search />
				<input placeholder="按名称或提供商搜索" value={query} onChange={e => setQuery(e.target.value)} autoFocus />
			</label>
			<div className="matches">
				{failed ? (
					<p className="no-match">无法加载模型，请检查运行时连接。</p>
				) : list === null ? (
					<p className="no-match">正在读取可用模型…</p>
				) : list.length === 0 ? (
					<p className="no-match">没有可用的匹配模型</p>
				) : (
					list.map(model => {
						const current = model.provider === w.model?.provider && model.id === w.model.id;
						return (
							<button
								key={model.provider + "/" + model.id}
								disabled={w.locked || model.overContext}
								onClick={() => {
									close();
									if (!current) void w.changeModel(model);
								}}
							>
								<Box />
								<span>
									{model.name}
									<small>
										{model.provider} / {model.id}
										{model.overContext ? " · 上下文已超出限制" : ""}
									</small>
								</span>
								{current && <Check />}
							</button>
						);
					})
				)}
			</div>
		</>
	);
}

const suggestions = [
	{ icon: CodeXml, label: "了解项目", text: understand },
	{ icon: GitPullRequest, label: "审查改动", text: review },
	{ icon: Play, label: "运行测试", text: test },
];
export function Composer({
	workspace: w,
	showModels,
	empty,
}: {
	workspace: Workspace;
	showModels: () => void;
	empty: boolean;
}) {
	const [menu, setMenu] = useState<"project" | "policy" | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const [preview, setPreview] = useState<Attachment | null>(null);
	const [attachmentError, setAttachmentError] = useState("");
	const [reading, setReading] = useState(false);
	const pending = useRef<File[] | null>(null);
	const completion = useCompletions(w);
	const thumbnails = useMemo(() => w.attachments.map(imageSource), [w.attachments]);
	const mixedCommand = w.attachments.length > 0 && w.draft.trimStart().startsWith("/");
	const canSend =
		!reading &&
		!w.locked &&
		(w.disconnected || (!!w.model && !mixedCommand)) &&
		(!!w.draft.trim() || !!w.attachments.length);

	useLayoutEffect(() => {
		setPreview(null);
		setAttachmentError("");
		setReading(false);
		setMenu(null);
		return () => {
			// A disconnect, session change or unmount invalidates outstanding file reads.
			pending.current = null;
		};
	}, [w.connectionId, w.sessionId, w.disconnected]);
	function cancelRead() {
		pending.current = null;
		setReading(false);
	}
	async function attach(files: File[]) {
		if (!files.length || pending.current) return;
		if (w.locked) {
			setAttachmentError("请等待当前操作结束后再添加附件。");
			return;
		}
		pending.current = files;
		setReading(true);
		setAttachmentError("");
		setMenu(null);
		try {
			const added = await readAttachments(files, w.attachments);
			if (pending.current === files) {
				w.setAttachments(current => (current === w.attachments ? current.concat(added) : current));
			}
		} catch (error) {
			if (pending.current === files) {
				setAttachmentError(
					error instanceof Error && !(error instanceof DOMException)
						? error.message
						: "无法读取附件，请重新选择。",
				);
			}
		} finally {
			if (pending.current === files) {
				cancelRead();
				requestAnimationFrame(() => w.editor.current?.focus());
			}
		}
	}
	useEffect(() => {
		if (!menu) return;
		const outside = (e: PointerEvent) => {
			if (!root.current?.contains(e.target as Node)) setMenu(null);
		};
		const escape = (e: KeyboardEvent) => {
			if (e.key === "Escape") setMenu(null);
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("keydown", escape);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("keydown", escape);
		};
	}, [menu]);
	useLayoutEffect(() => {
		const input = w.editor.current;
		if (!input) return;
		input.style.height = "auto";
		input.style.height = input.scrollHeight + "px";
	}, [w.draft, w.editor, empty]);
	function action() {
		if (!canSend || pending.current) return;
		setAttachmentError("");
		setMenu(null);
		if (w.disconnected) {
			void w.choose();
			return;
		}
		void w.submit();
	}
	return (
		<div className="compose-wrap" ref={root}>
			<div className="composer">
				{completion.menu}
				{w.attachments.length > 0 && (
					<div className="attachment-list" role="list" aria-label="待发送的附件">
						{w.attachments.map((item, index) => {
							const src = thumbnails[index];
							return (
								<div key={index} role="listitem" className="attachment">
									<button title={"预览 " + item.name} onClick={() => setPreview(item)}>
										{src ? <img src={src} alt="" /> : <FileText />}
										<span>{item.name}</span>
									</button>
									<IconButton
										icon={X}
										label={"移除 " + item.name}
										action={() => {
											setAttachmentError("");
											w.setAttachments(items => items.filter((_, i) => i !== index));
										}}
									/>
								</div>
							);
						})}
					</div>
				)}
				<textarea
					{...completion.input}
					aria-label="任务"
					ref={w.editor}
					rows={2}
					value={w.draft}
					onChange={e => {
						w.setDraft(e.currentTarget.value);
						completion.track(e.currentTarget);
					}}
					onFocus={() => setMenu(null)}
					onSelect={e => completion.track(e.currentTarget)}
					onPaste={e => {
						const files = Array.from(e.clipboardData.files);
						if (!files.length) return;
						e.preventDefault();
						void attach(files);
					}}
					placeholder={
						w.ready
							? "描述任务，输入 @ 引用项目文件，输入 / 查看命令…"
							: "描述你想完成的任务，或提出关于代码的问题…"
					}
					onKeyDown={e => {
						if (e.nativeEvent.isComposing || e.keyCode === 229 || completion.handleKey(e)) return;
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							if (!e.repeat && !completion.menu) action();
						}
					}}
				/>
				<div className="toolbar">
					<input
						ref={picker}
						type="file"
						multiple
						hidden
						onChange={e => {
							const files = Array.from(e.currentTarget.files ?? []);
							e.currentTarget.value = "";
							void attach(files);
						}}
					/>
					<IconButton
						icon={Paperclip}
						label="添加图片或文本附件"
						disabled={w.locked || reading}
						action={() => {
							setMenu(null);
							picker.current?.click();
						}}
					/>
					<button
						className="tool-button workspace-trigger"
						title={w.project?.path ?? "选择工作目录"}
						disabled={w.locked || reading}
						aria-expanded={menu === "project"}
						onClick={() => {
							if (!w.recent.length && !w.project) void w.choose();
							else setMenu(menu === "project" ? null : "project");
						}}
					>
						<FolderOpen />
						<span>{w.project ? nameOf(w.project.path) : "选择项目"}</span>
						<ChevronDown />
					</button>
					<span className="separator" />
					{w.ready && w.model ? (
						<button className="tool-button model-trigger" title="切换模型" onClick={showModels}>
							<Box />
							<span>{w.model.name}</span>
							<ChevronDown />
						</button>
					) : (
						<span className="model-info" title={w.model?.name ?? "连接项目后可切换模型"}>
							<Box />
							<span>{w.model?.name ?? "默认模型"}</span>
						</span>
					)}
					<ReasoningLevel workspace={w} />
					<div className="toolbar-end">
						<button
							className="tool-button approval"
							title="工具审批说明"
							aria-label="工具审批说明"
							aria-expanded={menu === "policy"}
							onClick={() => setMenu(menu === "policy" ? null : "policy")}
						>
							<ShieldCheck />
							<span>执行前确认</span>
						</button>
						{w.active ? (
							<button
								className="send"
								title="停止"
								aria-label="停止"
								disabled={w.phase === "stopping"}
								onClick={() => void w.stop()}
							>
								<Square fill="currentColor" />
							</button>
						) : (
							<button
								className="send"
								title={w.disconnected ? "选择项目并保留草稿" : "发送"}
								aria-label="发送"
								onClick={action}
								disabled={!canSend}
							>
								{w.phase === "starting" ? <LoaderCircle className="spinning" /> : <ArrowUp />}
							</button>
						)}
					</div>
				</div>
				{menu === "project" && (
					<div className="flyout project-menu">
						<button
							onClick={() => {
								setMenu(null);
								void w.choose();
							}}
						>
							<Plus />
							打开其他项目
						</button>
						{w.recent.map(item => (
							<button
								key={item.path}
								title={item.path}
								onClick={() => {
									setMenu(null);
									if (item.path !== w.project?.path) void w.choose(item);
								}}
							>
								<FolderClosed />
								<span>{nameOf(item.path)}</span>
								{item.path === w.project?.path && <Check />}
							</button>
						))}
					</div>
				)}
				{menu === "policy" && (
					<div className="flyout policy-menu">
						<strong>
							<ShieldCheck />
							工具审批
						</strong>
						<p>默认允许读取项目文件。写入文件、执行命令时，助手会依据工具策略和已有授权请求确认。</p>
					</div>
				)}
			</div>
			{(reading || preview) && (
				<div onKeyDown={e => e.stopPropagation()}>
					{reading ? (
						<Modal heading="正在读取附件…" close={cancelRead}>
							<button className="cancel-read" onClick={cancelRead}>
								取消
							</button>
						</Modal>
					) : (
						preview && (
							<Modal heading="附件预览" close={() => setPreview(null)}>
								<div className="attachment-preview">
									<p>{preview.name}</p>
									{preview.mimeType === "text/plain" ? (
										<pre>{preview.data}</pre>
									) : (
										<img src={imageSource(preview)} alt={preview.name} />
									)}
								</div>
							</Modal>
						)
					)}
				</div>
			)}
			{(attachmentError || mixedCommand) && (
				<div className="error" role="alert">
					<Paperclip />
					<span>{attachmentError || "请将附件与斜杠命令分开发送。"}</span>
					{attachmentError && <IconButton icon={X} label="关闭附件提示" action={() => setAttachmentError("")} />}
				</div>
			)}
			{empty && (
				<div className="suggestions">
					{suggestions.map(({ icon: Icon, label, text }) => (
						<button
							key={label}
							onClick={() => {
								w.setDraft(d => (d.trim() ? d + "\n" + text.trim() : text.trim()));
								w.editor.current?.focus();
							}}
						>
							<Icon />
							{label}
						</button>
					))}
				</div>
			)}
			{w.error && (
				<div className="error" role="alert">
					<CloudOff />
					<span>{w.error}</span>
					{w.disconnected && w.project && !w.failedProject && (
						<button onClick={() => w.project && void w.connect(w.project, true)} disabled={w.locked}>
							重试
						</button>
					)}
					<IconButton icon={X} label="关闭提示" action={() => w.setError("")} />
				</div>
			)}
		</div>
	);
}

import { Check, Copy, FileDiff, FolderOpen, PanelLeft, PanelRight, Search, Settings, X } from "lucide-react";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Markdown } from "../../collab-web/src/components/transcript/Markdown";
import { ToolView } from "../../collab-web/src/tool-render/ToolView";
import { Dialog } from "./Dialog";
import { Composer, Models, Welcome } from "./Composer";
import { ActivityPane, Glyph, IconButton, mac, Modal, nameOf, type Overlay, SearchPanel, Sidebar } from "./WorkspaceUI";
import { phases, useWorkspace } from "./useWorkspace";
import type { Row } from "./session";
import "./styles.css";
import "./paper.css";
import "./glass.css";
import { Changes } from "./Changes";
import { Timeline, type TimelineHandle } from "./Timeline";
import "./daily.css";
import { SettingsPage, type SettingsSection } from "./SettingsPage";

const titles = { search: "搜索", models: "切换模型" };
function ConversationRow({ row }: { row: Row }) {
	const [copied, setCopied] = useState(false);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (!copied && !failed) return;
		const id = window.setTimeout(() => {
			setCopied(false);
			setFailed(false);
		}, 1800);
		return () => window.clearTimeout(id);
	}, [copied, failed]);
	if (row.role === "tool") return <ToolView {...row.tool} />;
	if (row.role === "user")
		return (
			<article className="user">
				{row.text}
				{row.files?.map((file, i) => (
					<details className="message-file" key={i}>
						<summary>{file.name}</summary>
						<pre>{file.text}</pre>
					</details>
				))}
				{row.images?.map((url, index) =>
					url ? <img src={url} key={index} alt={"附件 " + (index + 1)} /> : <span key={index}>图片附件</span>,
				)}
			</article>
		);
	return (
		<article className="answer">
			<div className="byline">
				<Glyph />
				tokenbuddy
			</div>
			<Markdown text={row.text} />
			<div className="row-actions">
				<IconButton
					icon={copied ? Check : Copy}
					label={copied ? "已复制" : "复制回复"}
					action={() => {
						if (!navigator.clipboard) {
							setFailed(true);
							return;
						}
						void navigator.clipboard
							.writeText(row.text)
							.then(() => setCopied(true))
							.catch(() => setFailed(true));
					}}
				/>
				{failed && <small>复制失败，请手动选择文本</small>}
			</div>
		</article>
	);
}

function useLayoutPreference(key: string, initial: number) {
	const [value, change] = useState(() => {
		try {
			const raw = localStorage.getItem(key);
			if (raw !== null && Number.isFinite(Number(raw))) return Number(raw);
		} catch {
			/* storage unavailable */
		}
		return initial;
	});
	useEffect(() => {
		try {
			localStorage.setItem(key, String(value));
		} catch {
			/* keep the in-memory preference */
		}
	}, [value, key]);
	return [value, change] as const;
}

function App() {
	const w = useWorkspace();
	const [sidebar, setSidebar] = useLayoutPreference("tokenbuddy.sidebar", 1);
	const [width, setWidth] = useLayoutPreference("tokenbuddy.width", 238);
	const [compact, setCompact] = useLayoutPreference("tokenbuddy.compact", 0);
	const [details, setDetails] = useState<"changes" | "activity" | null>(null);
	const [overlay, setOverlay] = useState<Overlay | null>(null);
	const [settings, setSettings] = useState<SettingsSection | null>(null);
	const returnFocus = useRef<HTMLElement | null>(null);
	function openSettings(section: SettingsSection) {
		returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setSettings(section);
	}
	useLayoutEffect(() => {
		if (settings || !returnFocus.current) return;
		const trigger = returnFocus.current;
		returnFocus.current = null;
		if (trigger.isConnected) trigger.focus({ preventScroll: true });
		else w.editor.current?.focus({ preventScroll: true });
	}, [settings, w.editor]);
	const timeline = useRef<TimelineHandle>(null);
	const [narrow, setNarrow] = useState(() => innerWidth < 960);
	const scrollTarget = useRef<string | null>(null);
	const toggle = () => setSidebar(v => (v ? 0 : 1));
	const empty = w.rows.length === 0 && !w.hasOlder;
	const status = w.dialogs.length ? "等待确认" : phases[w.phase];
	const first = w.rows.find(r => r.role === "user");
	const title =
		w.sessions.find(item => item.id === w.sessionId)?.title ||
		w.sessionName ||
		(first?.role === "user" ? first.text.trim().split("\n")[0] || "附件会话" : "新会话");
	const visible = !!sidebar && !(narrow && details);
	const sidebarWidth = Math.max(198, Math.min(330, width));
	const close = () => setOverlay(null);
	function jump(key: string) {
		scrollTarget.current = key;
		close();
	}
	useEffect(() => {
		const resize = () => setNarrow(innerWidth < 960);
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);
	useEffect(() => {
		if (overlay || !scrollTarget.current) return;
		timeline.current?.jump(scrollTarget.current);
		scrollTarget.current = null;
	}, [overlay]);
	useEffect(() => {
		function shortcuts(e: KeyboardEvent) {
			if (
				e.isComposing ||
				e.altKey ||
				overlay ||
				settings ||
				document.querySelector("dialog[open]") ||
				!(mac ? e.metaKey : e.ctrlKey)
			)
				return;
			if (e.shiftKey) {
				if (e.key.toLowerCase() === "d" && w.project && !w.disconnected) {
					e.preventDefault();
					setDetails(p => (p === "changes" ? null : "changes"));
				}
				return;
			}
			switch (e.key.toLowerCase()) {
				case "b":
					if (narrow && details) setDetails(null);
					else toggle();
					break;
				case "k":
					setOverlay("search");
					break;
				case "n":
					w.newSession();
					break;
				case "o":
					void w.choose();
					break;
				case ",":
					openSettings("appearance");
					break;
				default:
					return;
			}
			e.preventDefault();
		}
		window.addEventListener("keydown", shortcuts);
		return () => window.removeEventListener("keydown", shortcuts);
	});
	useEffect(() => {
		if (w.dialogs.length) setOverlay(null);
	}, [w.dialogs]);
	return (
		<>
			{/* Keep the measured transcript mounted so returning preserves its scroll anchor. */}
			<div
				inert={settings !== null}
				aria-hidden={settings !== null || undefined}
				className={
					"shell workspace-shell" +
					(mac ? " mac" : "") +
					(compact ? " compact" : "") +
					(visible ? " with-nav" : "")
				}
				style={{ "--sidebar-width": sidebarWidth + "px" } as CSSProperties}
			>
				{visible && (
					<>
						<Sidebar
							workspace={w}
							project={w.project}
							recent={w.recent}
							locked={w.locked}
							title={title}
							open={w.choose}
							create={w.newSession}
							toggle={toggle}
							openSettings={openSettings}
							search={() => setOverlay("search")}
						/>
						<div
							className="resize"
							role="separator"
							aria-orientation="vertical"
							aria-label="调整侧栏宽度"
							aria-valuenow={sidebarWidth}
							aria-valuemin={198}
							aria-valuemax={330}
							tabIndex={0}
							onPointerDown={e => {
								e.currentTarget.setPointerCapture(e.pointerId);
								e.preventDefault();
							}}
							onPointerMove={e => {
								if (e.currentTarget.hasPointerCapture(e.pointerId))
									setWidth(Math.min(330, Math.max(198, e.clientX - 4)));
							}}
							onKeyDown={e => {
								if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
									e.preventDefault();
									setWidth(Math.min(330, Math.max(198, sidebarWidth + (e.key === "ArrowRight" ? 12 : -12))));
								}
							}}
							onDoubleClick={() => setWidth(238)}
						/>
					</>
				)}
				<main className="surface">
					<header data-tauri-drag-region="" className="bar">
						{!visible && (
							<IconButton
								icon={PanelLeft}
								label="展开侧栏"
								action={() => {
									if (narrow) setDetails(null);
									setSidebar(1);
								}}
							/>
						)}
						<b data-tauri-drag-region="" className="title">
							{title}
						</b>
						{w.project && (
							<button
								disabled={w.locked}
								className="path"
								title={w.project.path}
								onClick={() => void w.choose()}
							>
								<FolderOpen />
								{nameOf(w.project.path)}
							</button>
						)}
						<div className="bar-tools">
							<div className="status" title={status} aria-live="polite">
								<i className={w.phase} />
								{w.disconnected ? "本地工作区" : status}
							</div>
							{w.project && !w.disconnected && (
								<IconButton
									icon={FileDiff}
									label="查看工作区变更"
									action={() => setDetails(p => (p === "changes" ? null : "changes"))}
									active={details === "changes"}
								/>
							)}
							{!visible && <IconButton icon={Settings} label="设置" action={() => openSettings("appearance")} />}
							<IconButton icon={Search} label="搜索项目和对话" action={() => setOverlay("search")} />
							<IconButton
								icon={PanelRight}
								label="切换会话详情"
								action={() => setDetails(v => (v === "activity" ? null : "activity"))}
								active={details === "activity"}
							/>
						</div>
					</header>
					<div className={empty ? "stage blank" : "stage"}>
						{empty ? (
							<Welcome starting={w.phase === "starting"} />
						) : (
							<Timeline
								key={w.connectionId}
								api={timeline}
								rows={w.rows}
								renderRow={row => <ConversationRow row={row} />}
								activeLabel={w.active || w.phase === "background" ? status : undefined}
								hasOlder={w.hasOlder}
								loadingOlder={w.loadingOlder}
								loadOlder={w.loadOlder}
							/>
						)}
						<div className="dock">
							{w.failedProject && w.error && (
								<div className="recovery">
									<span title={w.failedProject.path}>{nameOf(w.failedProject.path)}</span>
									<button
										disabled={w.locked}
										onClick={() => w.failedProject && void w.connect(w.failedProject, true)}
									>
										重试连接
									</button>
									{w.failedProject.session && (
										<button
											disabled={w.locked}
											onClick={() => w.failedProject && void w.connect(w.failedProject, false)}
										>
											新建会话
										</button>
									)}
									<button onClick={() => openSettings("models")}>配置模型</button>
								</div>
							)}
							{w.dialogs[0] && <Dialog key={w.dialogs[0].id} request={w.dialogs[0]} reply={w.reply} />}
							<Composer workspace={w} empty={empty} showModels={() => setOverlay("models")} />
						</div>
					</div>
				</main>
				{details === "changes" && (
					<aside className="activity surface review-pane" aria-label="工作区变更">
						<div className="bar" data-tauri-drag-region="">
							<b>变更审查</b>
							<IconButton icon={X} label="关闭变更" action={() => setDetails(null)} />
						</div>
						{w.disconnected ? (
							<p className="changes-message">连接项目后可查看工作区变更。</p>
						) : (
							<Changes key={w.connectionId} connectionId={w.connectionId} revision={w.revision} />
						)}
					</aside>
				)}
				{details === "activity" && (
					<ActivityPane
						rows={w.rows}
						model={w.model?.name ?? null}
						project={w.project}
						status={status}
						close={() => setDetails(null)}
					/>
				)}
				{overlay && (
					<Modal key={overlay} heading={titles[overlay]} close={close}>
						{overlay === "search" && (
							<SearchPanel
								sessions={w.sessions}
								openSession={id => {
									close();
									void w.switchSession(id);
								}}
								recent={w.recent}
								rows={w.rows}
								open={p => {
									close();
									void w.choose(p);
								}}
								locked={w.locked}
								jump={jump}
							/>
						)}
						{overlay === "models" && <Models workspace={w} close={close} />}
					</Modal>
				)}
			</div>
			{settings && (
				<SettingsPage
					initial={settings}
					workspace={w}
					compact={!!compact}
					setCompact={value => setCompact(Number(value))}
					back={() => setSettings(null)}
				/>
			)}
		</>
	);
}

createRoot(document.getElementById("root")!).render(<App />);

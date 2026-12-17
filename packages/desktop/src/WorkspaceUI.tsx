import {
	Check,
	ChevronDown,
	CircleAlert,
	FileDiff,
	FolderClosed,
	FolderOpen,
	FolderPlus,
	Keyboard,
	Laptop,
	ListChecks,
	LoaderCircle,
	MessageSquare,
	PanelLeft,
	Search,
	Settings,
	ShieldCheck,
	SquarePen,
	SquareTerminal,
	X,
	type LucideIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createThemeStore } from "../../stats/src/client/theme-store";
import { ToolView } from "../../collab-web/src/tool-render/ToolView";
import type { Project, ProjectSession, Row } from "./session";
import type { Workspace } from "./useWorkspace";
import { SessionList } from "./SessionList";
import type { SettingsSection } from "./SettingsPage";

export const theme = createThemeStore("tokenbuddy.theme");
export const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;
export const mac = /Mac/.test(navigator.platform);
export const mod = mac ? "⌘" : "Ctrl+";
export type Overlay = "search" | "models";

export function Glyph() {
	return (
		<svg aria-hidden="true" viewBox="0 0 108 84" className="glyph" fill="currentColor">
			<path d="M25 9h10a2 2 0 0 1 2 2v11h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H37v15q0 11 11 11h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3q-25 0-25-24V35H11a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h12V11a2 2 0 0 1 2-2Z" />
			<path
				fillRule="evenodd"
				d="M58 11a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v22a21 21 0 1 1-14 20ZM72 53a8 8 0 1 0 16 0a8 8 0 1 0-16 0"
			/>
			<circle cx="90" cy="16" r="7" />
		</svg>
	);
}

export function IconButton({
	icon: Icon,
	label,
	action,
	active,
	disabled,
}: {
	icon: LucideIcon;
	label: string;
	action: () => void;
	active?: boolean;
	disabled?: boolean;
}) {
	return (
		<button
			className="icon-button"
			title={label}
			aria-label={label}
			aria-pressed={active}
			disabled={disabled}
			onClick={action}
		>
			<Icon />
		</button>
	);
}

interface Projects {
	recent: Project[];
	project: Project | null;
	locked: boolean;
	open: (project?: Project) => void;
}
export function Sidebar({
	workspace,
	recent,
	project,
	locked,
	open,
	create,
	toggle,
	openSettings,
	search,
	title,
}: {
	workspace: Workspace;
	create: () => void;
	toggle: () => void;
	openSettings: (section: SettingsSection) => void;
	search: () => void;
	title: string;
} & Projects) {
	const [folded, setFolded] = useState(false);
	return (
		<aside className="sidebar" aria-label="工作区导航">
			<div className="sidebar-top" data-tauri-drag-region="">
				<IconButton icon={PanelLeft} label="收起侧栏" action={toggle} />
			</div>
			<div className="nav-actions">
				<button className={project ? "nav-item" : "nav-item new-session"} disabled={locked} onClick={create}>
					<SquarePen />
					新建会话<kbd>{mod}N</kbd>
				</button>
				<button className="nav-item" onClick={search}>
					<Search />
					搜索<kbd>{mod}K</kbd>
				</button>
				<button className="nav-item" onClick={() => open()} disabled={locked}>
					<FolderOpen />
					打开项目<kbd>{mod}O</kbd>
				</button>
			</div>
			<div className="project-label">
				<button onClick={() => setFolded(!folded)} aria-expanded={!folded}>
					项目
					<ChevronDown className={folded ? "folded" : ""} />
				</button>
				<IconButton icon={FolderPlus} label="添加项目" action={() => open()} disabled={locked} />
			</div>
			{!folded && (
				<div className="project-list">
					{recent.length === 0 && <p className="empty-project">暂无最近项目</p>}
					{recent.map(item => {
						const selected = project?.path === item.path;
						return (
							<div className="project-group" key={item.path}>
								<button className="project-row" title={item.path} onClick={() => open(item)} disabled={locked}>
									{selected ? <FolderOpen /> : <FolderClosed />}
									<span>
										{nameOf(item.path)}
										{recent.some(p => p.path !== item.path && nameOf(p.path) === nameOf(item.path)) && (
											<small className="project-parent">
												{item.path.slice(0, -nameOf(item.path).length)}
											</small>
										)}
									</span>
								</button>
								{selected ? (
									<SessionList key={item.path} workspace={workspace} title={title} />
								) : (
									item.session && (
										<button
											className="thread-row"
											disabled={locked}
											onClick={() => open(item)}
											title={item.path}
										>
											<MessageSquare />
											<span>上次会话</span>
										</button>
									)
								)}
							</div>
						);
					})}
				</div>
			)}
			<div className="sidebar-bottom">
				<div className="wordmark">
					<Glyph />
					tokenbuddy
				</div>
				<IconButton icon={Keyboard} label="快捷键" action={() => openSettings("shortcuts")} />
				<IconButton icon={Settings} label="设置" action={() => openSettings("appearance")} />
			</div>
		</aside>
	);
}

export function Modal({ heading, children, close }: { heading: string; children: ReactNode; close: () => void }) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	return (
		<dialog
			ref={ref}
			className="modal"
			aria-label={heading}
			onCancel={close}
			onClick={e => {
				if (e.target === ref.current) close();
			}}
		>
			<div className="modal-body">
				<div className="modal-heading">
					<h2>{heading}</h2>
					<IconButton icon={X} label="关闭" action={close} />
				</div>
				{children}
			</div>
		</dialog>
	);
}

export function Shortcuts() {
	return (
		<div className="keys">
			{[
				["新建会话", mod + "N"],
				["打开项目", mod + "O"],
				["搜索项目、历史和消息", mod + "K"],
				["查看工作区变更", mod + "⇧D"],
				["引用项目文件", "@"],
				["常用命令", "/"],
				["切换侧栏", mod + "B"],
				["打开设置", mod + ","],
				["发送任务", "Enter"],
				["输入换行", "Shift + Enter"],
				["退出设置或关闭弹层", "Esc"],
			].map(([action, key]) => (
				<div key={action}>
					{action}
					<kbd>{key}</kbd>
				</div>
			))}
		</div>
	);
}

export function SearchPanel({
	sessions,
	openSession,
	recent,
	rows,
	open,
	locked,
	jump,
}: Omit<Projects, "project"> & {
	sessions: ProjectSession[];
	openSession: (id: string) => void;
	rows: Row[];
	jump: (key: string) => void;
}) {
	const [query, setQuery] = useState("");
	const value = query.trim().toLowerCase();
	const projects = recent.filter(p => p.path.toLowerCase().includes(value));
	const historyRows = sessions.filter(item => item.title.toLowerCase().includes(value));
	const matches = rows
		.filter(row => row.role !== "tool" && row.text.toLowerCase().includes(value))
		.slice(-30)
		.reverse();
	return (
		<>
			<label className="search-field">
				<Search />
				<input
					autoFocus
					placeholder="搜索项目、会话标题和已加载消息"
					value={query}
					onChange={e => setQuery(e.target.value)}
				/>
			</label>
			<div className="matches">
				{projects.length > 0 && <h3>最近项目</h3>}
				{projects.map(p => (
					<button disabled={locked} key={p.path} onClick={() => open(p)}>
						<FolderClosed />
						<span>
							{nameOf(p.path)}
							<small>{p.path}</small>
						</span>
					</button>
				))}
				{historyRows.length > 0 && <h3>当前项目的会话</h3>}
				{historyRows.slice(0, 40).map(item => (
					<button key={item.id} onClick={() => openSession(item.id)} disabled={locked}>
						<MessageSquare />
						<span>{item.title}</span>
					</button>
				))}
				{matches.length > 0 && <h3>已加载消息</h3>}
				{matches.map(
					row =>
						row.role !== "tool" && (
							<button key={row.key} onClick={() => jump(row.key)}>
								<MessageSquare />
								<span>{row.text}</span>
							</button>
						),
				)}
				{!matches.length && !projects.length && !historyRows.length && (
					<p className="no-match">{value ? "未找到匹配项" : "还没有可搜索的项目或对话"}</p>
				)}
			</div>
		</>
	);
}

export function ActivityPane({
	rows,
	close,
	project,
	model,
	status,
}: {
	rows: Row[];
	close: () => void;
	project: Project | null;
	model: string | null;
	status: string;
}) {
	const calls = rows.filter(row => row.role === "tool");
	const [limit, setLimit] = useState(30);
	return (
		<aside className="activity surface" aria-label="会话详情">
			<div className="bar" data-tauri-drag-region="">
				<b>会话详情</b>
				<IconButton icon={X} action={close} label="关闭详情" />
			</div>
			<div className="info">
				<h3>工作环境</h3>
				<div>
					<Laptop />
					状态<span>{status}</span>
				</div>
				<div>
					<FolderClosed />
					项目<span title={project?.path}>{project ? nameOf(project.path) : "未选择"}</span>
				</div>
				<div>
					<SquareTerminal />
					模型<span>{model || "未连接"}</span>
				</div>
				<div>
					<ShieldCheck />
					工具审批<span>按策略确认</span>
				</div>
			</div>
			<div className="call-list">
				<h3>工具记录 · {calls.length}</h3>
				{calls.length === 0 && (
					<div className="no-calls">
						<ListChecks />
						<p>运行工具后，调用记录会显示在这里。</p>
					</div>
				)}
				{calls.length > limit && <button onClick={() => setLimit(n => n + 30)}>展开更早的记录</button>}
				{calls.slice(-limit).map(row => (
					<div key={row.key} className="call">
						{row.tool.running ? (
							<LoaderCircle className="spinning" />
						) : row.tool.result?.isError ? (
							<CircleAlert />
						) : ["edit", "write"].includes(row.tool.name) ? (
							<FileDiff />
						) : (
							<Check />
						)}
						<ToolView {...row.tool} />
					</div>
				))}
			</div>
		</aside>
	);
}

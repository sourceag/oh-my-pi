import {
	ArrowLeft,
	Check,
	ChevronRight,
	FileText,
	Keyboard,
	Monitor,
	Moon,
	Palette,
	PencilLine,
	Search,
	ShieldCheck,
	SquareTerminal,
	Sun,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { modelSettingsSection } from "./ModelSettings";
import { Glyph, IconButton, mac, mod, Shortcuts, theme } from "./WorkspaceUI";
import type { Workspace } from "./useWorkspace";
import "./settings.css";

const sections = [
	{
		id: "appearance",
		group: "偏好设置",
		label: "界面外观",
		icon: Palette,
		view: Appearance,
		keywords: "主题 配色 深色 浅色 跟随系统 玻璃 图纸 紧凑 间距 对话 theme",
	},
	{
		id: "shortcuts",
		group: "偏好设置",
		label: "快捷键",
		icon: Keyboard,
		view: ShortcutSettings,
		keywords: "键盘 按键 命令 引用 发送 换行 搜索 侧栏 keyboard",
	},
	modelSettingsSection,
	{
		id: "permissions",
		group: "助手",
		label: "工具审批",
		icon: ShieldCheck,
		view: Permissions,
		keywords: "权限 安全 确认 读取 写入 文件 命令 执行 运行 审核 approval",
	},
] as const;

export type SettingsSection = (typeof sections)[number]["id"];
interface AppearanceProps {
	compact: boolean;
	setCompact: (next: boolean) => void;
}
interface SettingsProps extends AppearanceProps {
	initial: SettingsSection;
	workspace: Workspace;
	back: () => void;
}

function Appearance({ compact, setCompact }: AppearanceProps) {
	const { preference, setPreference } = theme.useThemePreference();
	return (
		<>
			<section className="settings-section">
				<h2>主题模式</h2>
				<div className="theme-options" role="group" aria-label="主题模式">
					{(
						[
							["system", "跟随系统", Monitor],
							["light", "浅色", Sun],
							["dark", "深色", Moon],
						] as const
					).map(([id, label, Icon]) => (
						<button key={id} aria-pressed={id === preference} onClick={() => setPreference(id)}>
							<span className={"swatch swatch-" + id} aria-hidden="true">
								<span className="sample-window">
									<span />
									<span />
								</span>
							</span>
							<span className="theme-label">
								<Icon />
								{label}
								{id === preference && <Check className="selected-check" />}
							</span>
						</button>
					))}
				</div>
			</section>
			<section className="settings-section">
				<h2>对话显示</h2>
				<button
					className="settings-group setting-row compact-setting"
					role="switch"
					aria-checked={compact}
					aria-labelledby="compact-label"
					aria-describedby="compact-help"
					onClick={() => setCompact(!compact)}
				>
					<span className="setting-copy">
						<strong id="compact-label">紧凑对话间距</strong>
						<small id="compact-help">减少消息之间的留白，在同一屏显示更多内容。</small>
					</span>
					<span className="switch" />
				</button>
			</section>
		</>
	);
}

function ShortcutSettings() {
	return (
		<section className="settings-group">
			<Shortcuts />
		</section>
	);
}

function Permissions() {
	return (
		<>
			<section className="settings-section">
				<h2>默认审批策略</h2>
				<div className="settings-group approval-rules">
					{(
						[
							[FileText, "读取项目文件", "读取、搜索和引用项目中的文件。", "默认允许"],
							[PencilLine, "修改文件", "新建、编辑或覆盖文件内容。", "执行前确认"],
							[SquareTerminal, "运行命令", "运行构建、测试或其他终端命令。", "执行前确认"],
						] as const
					).map(([Icon, title, hint, state]) => (
						<div key={title} className="setting-row">
							<Icon />
							<span className="setting-copy">
								<strong>{title}</strong>
								<small>{hint}</small>
							</span>
							<span className="rule-value">{state}</span>
						</div>
					))}
				</div>
			</section>
			<p className="policy">
				<ShieldCheck />
				<span>
					此处展示桌面端的默认策略。实际审批还取决于项目的工具规则和已有授权。需要确认时，请返回工作区处理。
				</span>
			</p>
		</>
	);
}

export function SettingsPage({ initial, workspace, compact, setCompact, back }: SettingsProps) {
	const [selected, setSelected] = useState<SettingsSection>(initial);
	const [query, setQuery] = useState("");
	const search = useRef<HTMLInputElement>(null);
	const nav = useRef<HTMLElement>(null);
	const filter = query.trim().toLowerCase();
	const visible = sections.filter(item => (item.label + " " + item.keywords).includes(filter));
	const section = visible.find(item => item.id === selected) ?? visible[0];
	const SectionView = section?.view;
	const waiting = workspace.dialogs.length > 0;

	function focusSection(id: SettingsSection) {
		setSelected(id);
		nav.current?.querySelector<HTMLButtonElement>('[data-section="' + id + '"]')?.focus();
	}
	function clearQuery() {
		setQuery("");
		search.current?.focus();
	}

	useEffect(() => {
		search.current?.focus({ preventScroll: true });
	}, []);
	useEffect(() => {
		function keydown(event: KeyboardEvent) {
			if (event.isComposing || event.defaultPrevented || event.altKey) return;
			if (event.key === "Escape") {
				event.preventDefault();
				if (query) clearQuery();
				else back();
			} else if ((mac ? event.metaKey : event.ctrlKey) && ["k", "f", ","].includes(event.key.toLowerCase())) {
				event.preventDefault();
				search.current?.select();
			}
		}
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [query, back]);

	return (
		<div className={"shell with-nav settings-shell" + (mac ? " mac" : "")}>
			<aside className="sidebar settings-sidebar" aria-label="设置导航">
				<div className="sidebar-top" data-tauri-drag-region="" />
				<button className="nav-item back-workspace" onClick={back}>
					<ArrowLeft />
					返回工作区<kbd aria-hidden="true">Esc</kbd>
				</button>
				<div className="settings-search">
					<Search />
					<input
						ref={search}
						placeholder="搜索设置"
						aria-label="搜索设置"
						value={query}
						onChange={event => setQuery(event.target.value)}
						onKeyDown={event => {
							if (event.nativeEvent.isComposing || !section) return;
							if (event.key === "Enter" || event.key === "ArrowDown") {
								event.preventDefault();
								focusSection(event.key === "Enter" ? section.id : visible[0].id);
							}
						}}
					/>
					{query ? <IconButton icon={X} label="清空搜索" action={clearQuery} /> : <kbd>{mod}K</kbd>}
				</div>
				<nav ref={nav} className="settings-nav" aria-label="设置分类">
					{visible.map(({ id, group, label, icon: Icon }, i) => (
						<div key={id}>
							{visible[i - 1]?.group !== group && <h3>{group}</h3>}
							<button
								aria-current={section?.id === id ? "page" : undefined}
								data-section={id}
								onKeyDown={event => {
									if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
									event.preventDefault();
									const next = visible[i + (event.key === "ArrowUp" ? -1 : 1)];
									if (next) focusSection(next.id);
									else if (i === 0 && event.key === "ArrowUp") search.current?.focus();
								}}
								className="nav-item"
								onClick={() => setSelected(id)}
							>
								<Icon />
								{label}
							</button>
						</div>
					))}
				</nav>
				<div className="sidebar-bottom">
					<div className="wordmark">
						<Glyph />
						tokenbuddy
					</div>
				</div>
			</aside>
			<main className="surface settings-main" aria-label="设置">
				<header className="bar" data-tauri-drag-region="">
					<b data-tauri-drag-region="" className="title">
						设置
					</b>
					<ChevronRight aria-hidden="true" />
					<span data-tauri-drag-region="">{section?.label ?? "搜索"}</span>
					{waiting && (
						<button className="pending-request" onClick={back}>
							有操作等待确认，返回处理
						</button>
					)}
				</header>
				<div key={section?.id ?? "empty"} className="settings-scroll">
					<div className="settings-content">
						<h1>{section?.label ?? "未找到匹配的设置"}</h1>
						{SectionView ? (
							<SectionView workspace={workspace} compact={compact} setCompact={setCompact} />
						) : (
							<button className="clear-query" onClick={clearQuery}>
								清空搜索，查看全部分类
							</button>
						)}
					</div>
				</div>
			</main>
		</div>
	);
}

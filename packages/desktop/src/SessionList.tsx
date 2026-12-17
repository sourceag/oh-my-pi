import { Check, MessageSquare, PencilLine, Pin, PinOff, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import type { Workspace } from "./useWorkspace";

const dateLabel = new Intl.DateTimeFormat("zh-CN", {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

export function SessionList({ workspace: w, title }: { workspace: Workspace; title: string }) {
	const [editing, setEditing] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [query, setQuery] = useState("");
	const [cap, setCap] = useState(12);
	const search = query.trim().toLowerCase();
	const filtered = w.sessions.filter(item => item.title.toLowerCase().includes(search));
	const current = w.sessions.find(item => item.id === w.sessionId);
	const visible = filtered.slice(0, cap);
	if (current && !search && !visible.includes(current)) visible.push(current);
	return (
		<div className="session-list">
			<div className="session-filter">
				<input
					aria-label="筛选项目会话"
					placeholder="筛选会话"
					value={query}
					onChange={e => {
						setQuery(e.target.value);
						setCap(12);
					}}
				/>
				<button
					aria-label="刷新项目历史"
					title="刷新项目历史"
					disabled={!w.ready}
					onClick={() => void w.refreshSessions()}
				>
					<RefreshCw />
				</button>
			</div>
			{!current && !search && (
				<div className="thread-row draft-row" aria-current="page">
					<MessageSquare />
					<span>{title}</span>
				</div>
			)}
			{visible.map(item => {
				const selected = item.id === w.sessionId;
				if (editing === item.id)
					return (
						<form
							key={item.id}
							className="session-editor"
							onSubmit={async e => {
								e.preventDefault();
								if (name.trim() && (await w.updateSession(item.id, { title: name.trim() }))) setEditing(null);
							}}
						>
							<input
								autoFocus
								aria-label="会话名称"
								value={name}
								onFocus={e => e.currentTarget.select()}
								maxLength={180}
								onChange={e => setName(e.target.value)}
								onKeyDown={e => {
									if (e.key === "Escape") setEditing(null);
								}}
							/>
							<button disabled={!w.ready || !name.trim()} aria-label="保存名称">
								<Check />
							</button>
							<button type="button" aria-label="取消重命名" onClick={() => setEditing(null)}>
								<X />
							</button>
						</form>
					);
				return (
					<div className="session-item" key={item.id}>
						<button
							className="thread-row"
							aria-current={selected ? "page" : undefined}
							title={item.title + " · " + dateLabel.format(item.modified)}
							onClick={() => void w.switchSession(item.id)}
							disabled={w.locked}
						>
							{item.pinned ? <Pin /> : <MessageSquare />}
							<span>{item.title}</span>
						</button>
						<div className="session-tools">
							<button
								disabled={!w.ready}
								aria-label={item.pinned ? "取消置顶" : "置顶会话"}
								title={item.pinned ? "取消置顶" : "置顶会话"}
								onClick={() => void w.updateSession(item.id, { pinned: !item.pinned })}
							>
								{item.pinned ? <PinOff /> : <Pin />}
							</button>
							<button
								disabled={!w.ready}
								aria-label="重命名会话"
								title="重命名会话"
								onClick={() => {
									setName(item.title);
									setEditing(item.id);
								}}
							>
								<PencilLine />
							</button>
						</div>
					</div>
				);
			})}
			{!visible.length && search && <p className="empty-project">没有匹配的会话</p>}
			{cap < filtered.length && (
				<button className="show-sessions" onClick={() => setCap(n => n + 24)}>
					显示更多会话
				</button>
			)}
		</div>
	);
}

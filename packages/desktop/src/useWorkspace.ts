import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Reply } from "./Dialog";
import {
	type Attachment,
	availableCommands,
	type CommandInfo,
	draftKey,
	type Frame,
	history,
	type MessagePage,
	type Model,
	type ModelSettings,
	type Project,
	type ProjectSession,
	type Question,
	type Row,
	type Snapshot,
	update,
} from "./session";

type Phase = "off" | "starting" | "idle" | "running" | "stopping" | "background";
export const phases = {
	off: "未连接",
	starting: "正在连接",
	idle: "就绪",
	running: "正在执行",
	stopping: "正在停止",
	background: "后台任务运行中",
};
interface Draft {
	message: string;
	attachments: Attachment[];
}
interface HistoryCursor {
	cursor: string;
	start: number;
}
export interface Workspace extends ModelSettings {
	recent: Project[];
	project: Project | null;
	sessionId: string | null;
	sessions: ProjectSession[];
	sessionName: string | null;
	phase: Phase;
	draft: string;
	setDraft: React.Dispatch<React.SetStateAction<string>>;
	attachments: Attachment[];
	setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
	commands: CommandInfo[];
	error: string;
	setError: (message: string) => void;
	rows: Row[];
	dialogs: Question[];
	editor: React.RefObject<HTMLTextAreaElement | null>;
	locked: boolean;
	ready: boolean;
	active: boolean;
	disconnected: boolean;
	connectionId: number;
	revision: number;
	choose: (project?: Project) => Promise<void>;
	connect: (project: Project, resume: boolean) => Promise<void>;
	switchSession: (id: string) => Promise<void>;
	updateSession: (sessionId: string, patch: { title: string } | { pinned: boolean }) => Promise<boolean>;
	refreshSessions: () => Promise<void>;
	refreshModelSettings: () => Promise<void>;
	submit: () => Promise<void>;
	stop: () => Promise<void>;
	reply: (data: Reply) => Promise<void>;
	changeModel: (next: Model) => Promise<void>;
	changeLevel: (level: string) => Promise<void>;
	newSession: () => void;
	hasOlder: boolean;
	loadingOlder: boolean;
	loadOlder: () => Promise<void>;
	failedProject: Project | null;
}
const offline: ModelSettings = { model: null, level: null, levels: [] };
export function useModelSettings(
	generation: React.RefObject<number>,
	ready: boolean,
	setChoosing: (value: boolean) => void,
	setError: (message: string) => void,
) {
	const [settings, setSettings] = useState<ModelSettings>(offline);
	async function refreshModelSettings() {
		const id = generation.current;
		if (!id) return;
		try {
			const current = await invoke<ModelSettings>("model_state", { id });
			if (id === generation.current) setSettings(current);
		} catch {
			if (id === generation.current) setError("无法读取当前模型设置，请重新打开项目。");
		}
	}
	async function changeSetting(command: "select_model" | "set_effort", params: Record<string, string>) {
		if (!ready) return;
		const id = generation.current;
		const previous = settings;
		if (command === "set_effort") setSettings({ ...settings, level: params.level });
		setChoosing(true);
		try {
			const next = await invoke<ModelSettings>(command, { id, ...params });
			if (id === generation.current) {
				setSettings(next);
				setError("");
			}
		} catch (e) {
			if (id === generation.current) {
				setSettings(previous);
				setError(String(e));
			}
		} finally {
			setChoosing(false);
		}
	}
	return { settings, setSettings, refreshModelSettings, changeSetting };
}

export function useWorkspace(): Workspace {
	const [recent, setRecent] = useState<Project[]>([]);
	const [project, setProject] = useState<Project | null>(null);
	const [failedProject, setFailedProject] = useState<Project | null>(null);
	const [sessions, setSessions] = useState<ProjectSession[]>([]);
	const [sessionId, setSessionId] = useState<string | null>(null);
	const [sessionName, setSessionName] = useState<string | null>(null);
	const [commands, setCommands] = useState<CommandInfo[]>([]);
	const [phase, setPhase] = useState<Phase>("off");
	const [draft, setDraft] = useState("");
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const drafts = useRef(new Map<string, Draft>());
	const latest = useRef<Draft>({ message: draft, attachments });
	latest.current = { message: draft, attachments };
	const [error, setError] = useState("");
	const [rows, setRows] = useState<Row[]>([]);
	const [dialogs, setDialogs] = useState<Question[]>([]);
	const [choosing, setChoosing] = useState(false);
	const [revision, setRevision] = useState(0);
	const [pager, setPager] = useState<HistoryCursor | null>(null);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const pageInFlight = useRef<number | null>(null);
	const generation = useRef(0);
	const sequence = useRef(0);
	const sessionQuery = useRef(0);
	const changing = useRef(false);
	const editor = useRef<HTMLTextAreaElement>(null);
	const locked = choosing || (phase !== "idle" && phase !== "off") || !!dialogs.length;
	const disconnected = phase === "off";
	const active = phase === "running" || phase === "stopping";
	const ready = phase === "idle" && !dialogs.length && !choosing;
	const { settings, setSettings, refreshModelSettings, changeSetting } = useModelSettings(
		generation,
		ready,
		setChoosing,
		setError,
	);
	useEffect(() => {
		if (!isTauri()) return;
		void invoke<Project[]>("startup")
			.then(setRecent)
			.catch(e => setError(String(e)));
	}, []);

	async function refreshSessions() {
		const id = generation.current;
		if (!id) return;
		const query = ++sessionQuery.current;
		try {
			const list = await invoke<ProjectSession[]>("list_sessions", { id });
			if (id === generation.current && query === sessionQuery.current) setSessions(list);
		} catch (e) {
			if (id === generation.current && query === sessionQuery.current) setError(String(e));
		}
	}
	async function updateSession(target: string, patch: { title: string } | { pinned: boolean }) {
		if (!ready) return false;
		const id = generation.current;
		setChoosing(true);
		try {
			const list = await invoke<ProjectSession[]>("update_session", { id, sessionId: target, ...patch });
			if (id !== generation.current) return false;
			sessionQuery.current++;
			setSessions(list);
			return true;
		} catch (e) {
			if (id === generation.current) setError(String(e));
			return false;
		} finally {
			setChoosing(false);
		}
	}
	function receive(frame: Frame) {
		switch (frame.type) {
			case "agent_start":
				setPhase("running");
				break;
			case "prompt_result":
				if (frame.status === "error") setError("任务失败，请检查模型配置、访问凭据和网络连接。");
				setPhase(frame.sessionSettled ? "idle" : "background");
				if (frame.sessionSettled) {
					void refreshSessions();
					setRevision(v => v + 1);
				}
				break;
			case "session_settled":
				setPhase("idle");
				void refreshSessions();
				setRevision(v => v + 1);
				break;
			case "session_info_update":
				setSessionName(frame.title ?? null);
				void refreshSessions();
				break;
			case "available_commands_update":
				setCommands(availableCommands(frame.commands));
				break;
			case "extension_ui_request":
				if (frame.method === "cancel") setDialogs(list => list.filter(q => q.id !== frame.targetId));
				else if (["select", "confirm", "input", "editor", "form", "ask"].includes(frame.method))
					setDialogs(list => [...list, frame]);
				else if (frame.method === "notify" && frame.message) setError(frame.message);
				break;
			case "disconnected":
				generation.current = 0;
				setPhase("off");
				setDialogs([]);
				setPager(null);
				setError("连接已断开。恢复会话前，请检查是否已有文件变更。");
				break;
			default:
				setRows(list => update(list, frame));
		}
	}
	async function connect(next: Project, resume: boolean) {
		if (changing.current) return;
		changing.current = true;
		const id = ++sequence.current;
		const previous = generation.current;
		setPhase("starting");
		setError("");
		setFailedProject(null);
		const events = new Channel<Frame>(frame => {
			if (id === generation.current && !(changing.current && frame.type === "disconnected")) receive(frame);
		});
		try {
			const state = await invoke<Snapshot>("connect", {
				id,
				projectPath: next.path,
				sessionId: resume ? next.session : null,
				events,
			});
			// Only swap draft, history and event ownership after the backend commits the change.
			generation.current = id;
			if (project) {
				const key = draftKey(project.path, sessions.some(item => item.id === sessionId) ? sessionId : null);
				if (latest.current.message || latest.current.attachments.length) drafts.current.set(key, latest.current);
				else drafts.current.delete(key);
				const saved = drafts.current.get(draftKey(next.path, resume ? state.session : null));
				setDraft(saved?.message ?? "");
				setAttachments(saved?.attachments ?? []);
			}
			setSessionId(state.session);
			setSessionName(state.title);
			setSessions(state.sessions);
			setProject({ ...next, session: state.session });
			setDialogs([]);
			setRecent(list => [next, ...list.filter(p => p.path !== next.path)].slice(0, 12));
			setCommands(availableCommands(state.commands));
			setSettings(state.settings);
			const start = state.totalMessages - state.messages.length;
			setPager(state.nextCursor ? { cursor: state.nextCursor, start } : null);
			pageInFlight.current = null;
			setLoadingOlder(false);
			setRows(history(state.messages, start));
			setPhase(state.settled ? "idle" : "background");
			setRevision(v => v + 1);
			if (!state.settings.model) setError("当前没有可用模型，请在设置中查看模型配置方式。");
			requestAnimationFrame(() => editor.current?.focus());
		} catch (e) {
			setFailedProject(next);
			setError(String(e));
			setPhase(previous && generation.current === previous ? "idle" : "off");
		} finally {
			changing.current = false;
		}
	}
	async function choose(last?: Project) {
		if (locked || changing.current) return;
		if (last && last.path === project?.path && !disconnected) {
			editor.current?.focus();
			return;
		}
		if (!isTauri()) {
			setError("浏览器仅供界面预览，选择本机目录请使用桌面应用。");
			return;
		}
		setChoosing(true);
		try {
			const next = await invoke<Project | null>("choose_project", { recentPath: last?.path ?? null });
			if (next) await connect(next, !!next.session && !drafts.current.has(draftKey(next.path, null)));
		} catch (e) {
			setError(String(e));
		} finally {
			setChoosing(false);
		}
	}
	async function switchSession(target: string) {
		if (locked || !project) return;
		if (target === sessionId && !disconnected) {
			editor.current?.focus();
			return;
		}
		await connect({ path: project.path, session: target }, true);
	}
	async function loadOlder() {
		const id = generation.current;
		if (!id || !pager || pageInFlight.current !== null || changing.current) return;
		pageInFlight.current = id;
		setLoadingOlder(true);
		try {
			const page = await invoke<MessagePage>("older_messages", { id, cursor: pager.cursor });
			if (id !== generation.current) return;
			const start = pager.start - page.messages.length;
			setRows(list => history(page.messages, start, list));
			setPager(page.nextCursor ? { cursor: page.nextCursor, start } : null);
		} catch (e) {
			if (id === generation.current) setError(String(e));
		} finally {
			if (pageInFlight.current === id) {
				pageInFlight.current = null;
				setLoadingOlder(false);
			}
		}
	}
	async function submit() {
		if (!ready || (!draft.trim() && !attachments.length) || !settings.model) return;
		const id = generation.current;
		setPhase("running");
		setDraft("");
		setAttachments([]);
		setError("");
		try {
			const runs = await invoke<boolean>("submit", { id, message: draft, attachments });
			if (id !== generation.current) return;
			if (!runs) {
				setPhase("idle");
				void refreshSessions();
				await refreshModelSettings();
			} else {
				const list = await invoke<Project[]>("recents").catch(() => null);
				if (id === generation.current && list) setRecent(list);
			}
		} catch (e) {
			if (id === generation.current || !generation.current) {
				setError(String(e));
				setDraft(text => text || draft);
				setAttachments(files => (files.length ? files : attachments));
				setPhase(p => (p === "off" ? p : "idle"));
			}
		}
	}
	async function stop() {
		const id = generation.current;
		setPhase("stopping");
		try {
			await invoke("stop", { id });
		} catch (e) {
			if (id === generation.current) {
				setError(String(e));
				setPhase(p => (p === "stopping" ? "running" : p));
			}
		}
	}
	async function reply(data: Reply) {
		const request = dialogs[0],
			id = generation.current;
		try {
			await invoke("answer", { id, response: { type: "extension_ui_response", id: request.id, ...data } });
			if (id === generation.current) setDialogs(list => list.filter(q => q.id !== request.id));
		} catch (e) {
			if (id === generation.current) setError(String(e));
		}
	}
	function newSession() {
		if (locked) return;
		if (!project) {
			editor.current?.focus();
			return;
		}
		void connect(project, false);
	}
	return {
		recent,
		project,
		sessionId,
		sessions,
		sessionName,
		phase,
		...settings,
		draft,
		setDraft,
		attachments,
		setAttachments,
		commands,
		error,
		setError,
		rows,
		dialogs,
		editor,
		locked,
		ready,
		active,
		disconnected,
		connectionId: generation.current,
		revision,
		choose,
		connect,
		switchSession,
		updateSession,
		refreshSessions,
		refreshModelSettings,
		submit,
		stop,
		reply,
		newSession,
		failedProject,
		hasOlder: !!pager,
		loadingOlder,
		loadOlder,
		changeLevel: level => changeSetting("set_effort", { level }),
		changeModel: next => changeSetting("select_model", { provider: next.provider, modelId: next.id }),
	};
}

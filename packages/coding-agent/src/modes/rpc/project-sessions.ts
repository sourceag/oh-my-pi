import { fuzzyFind } from "@oh-my-pi/pi-natives";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import type { SessionInfo } from "../../session/session-listing";
import { SessionManager } from "../../session/session-manager";
import { loadPinnedSessionIds, setSessionPinned, sortPinnedFirst } from "../../session/session-pins";
import type { RpcCommand } from "./rpc-types";

export interface ProjectSession {
	id: string;
	title: string;
	modified: number;
	pinned: boolean;
}

// Keep the same picker visibility rules as the terminal, but never fold in sibling worktrees.
async function projectRows(manager: SessionManager): Promise<SessionInfo[]> {
	const listing = await SessionManager.listForPicker(
		manager.getCwd(),
		manager.getSessionDir() || undefined,
		manager.getStorage(),
		"directory",
	);
	return listing.complete;
}

export async function listProjectSessions(manager: SessionManager): Promise<ProjectSession[]> {
	const [rows, pins] = await Promise.all([projectRows(manager), loadPinnedSessionIds()]);
	return sortPinnedFirst(rows, pins).map(row => ({
		id: row.id,
		title: flattenLine(sanitizeText((row.title || row.firstMessage).slice(0, 180))) || row.id,
		modified: row.modified.getTime(),
		pinned: pins.has(row.id),
	}));
}

export async function projectSessionPath(manager: SessionManager, sessionId: string): Promise<string> {
	if (!sessionId || typeof sessionId !== "string") throw new Error("An exact project session id is required");
	const matches = (await projectRows(manager)).filter(row => row.id === sessionId);
	if (matches.length !== 1) throw new Error("Session does not resolve uniquely in this project");
	return matches[0].path;
}

export async function updateProjectSession(
	session: AgentSession,
	command: Extract<RpcCommand, { type: "update_session" }>,
): Promise<void> {
	const { sessionId, title, pinned } = command;
	const manager = session.sessionManager;
	if ((title === undefined) === (pinned === undefined)) throw new Error("Supply either title or pinned");
	const file = await projectSessionPath(manager, sessionId);
	if (pinned !== undefined) {
		if (typeof pinned !== "boolean") throw new Error("Invalid pin state");
		await setSessionPinned(sessionId, pinned);
		return;
	}
	if (typeof title !== "string" || !title.trim()) throw new Error("Empty title");
	const renamed =
		manager.getSessionId() === sessionId
			? await session.setSessionName(title.trim(), "user")
			: await SessionManager.renameSessionTitle(file, title.trim(), { cwd: manager.getCwd() });
	if (!renamed) throw new Error("Session rename refused or session is in use");
}

export async function projectFiles(cwd: string, query: string): Promise<string[]> {
	if (typeof query !== "string" || query.length > 512) throw new Error("Invalid file query");
	const result = await fuzzyFind({
		path: cwd,
		query,
		maxResults: 60,
		hidden: false,
		gitignore: true,
		cache: true,
		timeoutMs: 1500,
	});
	return result.matches.filter(entry => !entry.isDirectory && !/[\r\n]/.test(entry.path)).map(entry => entry.path);
}

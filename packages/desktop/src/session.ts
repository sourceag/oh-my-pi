import type { ToolViewProps } from "../../collab-web/src/tool-render/ToolView";
import type { ToolResultLike } from "../../collab-web/src/tool-render/types";

export interface Project {
	path: string;
	session: string | null;
}
export interface Model {
	provider: string;
	id: string;
	name: string;
	overContext?: boolean;
}
export interface Attachment {
	name: string;
	mimeType: string;
	data: string;
}
export interface ProjectSession {
	id: string;
	title: string;
	modified: number;
	pinned: boolean;
}
export interface CommandInfo {
	name: string;
	description: string;
}
export interface ModelSettings {
	model: Model | null;
	levels: string[];
	level: string | null;
}
export interface MessagePage {
	messages: Message[];
	totalMessages: number;
	nextCursor?: string | null;
}
export interface Snapshot extends MessagePage {
	session: string;
	title: string | null;
	settings: ModelSettings;
	settled: boolean;
	sessions: ProjectSession[];
	commands: CommandInfo[];
}
export interface Question {
	type: "extension_ui_request";
	method: string;
	id: string;
	title?: string;
	message?: string;
	approval?: boolean;
	options?: string[];
	optionDetails?: { description?: string }[];
	html?: string;
	secret?: boolean;
	placeholder?: string;
	prefill?: string;
	targetId?: string;
}
interface Block {
	data?: string;
	mimeType?: string;
	type: string;
	text?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
}
export interface Message {
	role: string;
	content?: Block[] | string;
	toolCallId?: string;
	toolName?: string;
	details?: unknown;
	isError?: boolean;
}
export type Frame =
	| Question
	| { type: "session_info_update"; title?: string; sessionId: string }
	| { type: "available_commands_update"; commands: CommandInfo[] }
	| { type: "agent_start" | "session_settled" | "disconnected" }
	| { type: "message_start" | "message_update" | "message_end"; messageId: string; message: Message }
	| {
			type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
			toolCallId: string;
			toolName: string;
			args?: unknown;
			intent?: string;
			partialResult?: ToolResultLike;
			result?: ToolResultLike;
			isError?: boolean;
	  }
	| { type: "command_output"; text?: string }
	| { type: "prompt_result"; status: string; sessionSettled: boolean; error?: { message: string } };
export type Row =
	| {
			key: string;
			role: "user" | "assistant";
			text: string;
			images?: string[];
			files?: { name: string; text: string }[];
	  }
	| { key: string; role: "tool"; tool: ToolViewProps; callId?: string };

function upsert(rows: Row[], next: Row): Row[] {
	const index = rows.findIndex(row => row.key === next.key);
	return index < 0 ? [...rows, next] : rows.map((row, i) => (i === index ? next : row));
}

function messageRow(key: string, message: Message): Row | undefined {
	const { role, content } = message;
	if (role !== "assistant" && role !== "user") return;
	const text =
		typeof content === "string"
			? content
			: (content
					?.filter(part => part.type === "text")
					.map(part => part.text)
					.join("\n") ?? "");
	const images =
		role === "user" && Array.isArray(content)
			? content.flatMap(part => {
					if (part.type !== "image") return [];
					if (!part.data || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(part.mimeType ?? ""))
						return [""];
					return ["data:" + part.mimeType + ";base64," + part.data];
				})
			: [];
	if (role === "user" && text.endsWith('"text-files/v1"}')) {
		const split = text.lastIndexOf("\n\n");
		try {
			const body: unknown = JSON.parse(text.slice(split < 0 ? 0 : split + 2));
			if (
				body &&
				typeof body === "object" &&
				"attachments" in body &&
				Array.isArray(body.attachments) &&
				body.attachments.every(item => item && typeof item.name === "string" && typeof item.text === "string")
			) {
				return { key, role, text: split < 0 ? "" : text.slice(0, split), files: body.attachments, images };
			}
		} catch {
			/* An ordinary message may end with the same bytes. */
		}
	}
	if (text || images.length) return { key, role, text, ...(images.length ? { images } : {}) };
}

/** Keys are offsets in the frozen RPC window. Prepending a page never renumbers a displayed row. */
export function history(messages: Message[], start = 0, following: Row[] = []): Row[] {
	const rows: Row[] = [];
	const calls = new Map<string, Block>();
	for (const [i, message] of messages.entries()) {
		const index = start + i;
		const row = messageRow("history-" + index, message);
		if (row) rows.push(row);
		if (!Array.isArray(message.content)) continue;
		for (const block of message.content) if (block.type === "toolCall" && block.id) calls.set(block.id, block);
		if (message.role === "toolResult" && message.toolCallId) {
			const call = calls.get(message.toolCallId);
			rows.push({
				key: "past-tool-" + index,
				role: "tool",
				callId: message.toolCallId,
				tool: {
					name: message.toolName ?? call?.name ?? "tool",
					args: call?.arguments,
					result: { content: message.content, details: message.details, isError: message.isError },
				},
			});
		}
	}
	// A result may sit on the next page after its assistant tool call.
	for (const row of following) {
		if (row.role === "tool" && row.callId && row.tool.args === undefined) {
			const call = calls.get(row.callId);
			if (call) {
				rows.push({ ...row, tool: { ...row.tool, args: call.arguments, name: call.name ?? row.tool.name } });
				continue;
			}
		}
		rows.push(row);
	}
	return rows;
}

export function draftKey(path: string, session: string | null): string {
	return JSON.stringify([path, session]);
}

export function availableCommands(commands: CommandInfo[]): CommandInfo[] {
	return commands.map(command => ({ name: command.name.replace(/^\//, ""), description: command.description ?? "" }));
}

export function update(rows: Row[], frame: Frame): Row[] {
	if ("messageId" in frame) {
		const row = messageRow("message-" + frame.messageId, frame.message);
		return row ? upsert(rows, row) : rows;
	}
	if (frame.type === "command_output" && frame.text)
		return [...rows, { key: "output-" + rows.length, role: "assistant", text: frame.text }];
	if (!("toolCallId" in frame)) return rows;
	const key = "tool-" + frame.toolCallId;
	const prev = rows.find(row => row.key === key);
	const tool = prev?.role === "tool" ? prev.tool : undefined;
	const result = frame.result ?? frame.partialResult;
	return upsert(rows, {
		key,
		role: "tool",
		tool: {
			name: frame.toolName,
			args: frame.args ?? tool?.args,
			intent: frame.intent ?? tool?.intent,
			running: frame.type !== "tool_execution_end",
			result: result && { ...result, isError: frame.isError ?? result.isError },
		},
	});
}

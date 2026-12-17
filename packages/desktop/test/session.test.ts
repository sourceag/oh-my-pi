import { expect, it } from "bun:test";
import { history, type Row, update } from "../src/session";

it("keeps interleaved tool results with the right arguments and replaces streamed snapshots", () => {
	let rows: Row[] = [];
	for (const id of ["one", "two"]) {
		rows = update(rows, { type: "tool_execution_start", toolName: "read", toolCallId: id, args: { path: id } });
	}
	rows = update(rows, {
		type: "message_update",
		messageId: "a",
		message: { role: "assistant", content: [{ type: "text", text: "ha" }] },
	});
	rows = update(rows, {
		type: "tool_execution_end",
		toolName: "read",
		toolCallId: "two",
		result: { content: [{ type: "text", text: "2" }] },
	});
	rows = update(rows, {
		type: "message_end",
		messageId: "a",
		message: { role: "assistant", content: [{ type: "text", text: "half" }] },
	});
	expect(rows).toMatchObject([
		{ tool: { args: { path: "one" }, running: true } },
		{ tool: { args: { path: "two" }, running: false, result: { content: [{ text: "2" }] } } },
		{ role: "assistant", text: "half" },
	]);
});

it("fills in arguments across a page split without moving existing row keys or losing live replies", () => {
	const recent = history(
		[
			{ role: "toolResult", toolCallId: "a", content: [{ type: "text", text: "output" }] },
			{ role: "assistant", content: "done" },
		],
		60,
	);
	const live = update(recent, { type: "message_end", messageId: "live", message: { role: "user", content: "more" } });
	const all = history(
		[
			{ role: "user", content: "read" },
			{
				role: "assistant",
				content: [{ type: "toolCall", name: "read", id: "a", arguments: { path: "src/file.ts" } }],
			},
		],
		58,
		live,
	);
	expect(all.slice(1).map(row => row.key)).toEqual(live.map(row => row.key));
	expect(all[1]).toMatchObject({ tool: { name: "read", args: { path: "src/file.ts" } } });
	expect(all.at(-1)).toMatchObject({ text: "more" });
});

it("displays uploaded text as a separate file, leaving plain JSON messages alone", () => {
	const data = JSON.stringify({
		attachments: [{ name: "entry.ts", text: "@config" }],
		format: "text-files/v1",
	}).replace("@", "\\u0040");
	const rows = history([
		{ role: "user", content: "check\n\n" + data },
		{ role: "user", content: '{"attachments":[]}' },
	]);
	expect(rows).toMatchObject([
		{ text: "check", files: [{ name: "entry.ts", text: "@config" }] },
		{ text: '{"attachments":[]}' },
	]);
});

it("restores an edit card with its original call and result without replaying hidden reasoning", () => {
	const rows = history([
		{
			role: "assistant",
			content: [
				{ type: "thinking", text: "private" },
				{ type: "toolCall", name: "edit", id: "call-3", arguments: { path: "file.ts" } },
			],
		},
		{
			role: "toolResult",
			toolCallId: "call-3",
			content: [{ type: "text", text: "applied" }],
			details: { diff: "+ added" },
		},
	]);
	expect(rows).toMatchObject([
		{ role: "tool", tool: { name: "edit", args: { path: "file.ts" }, result: { details: { diff: "+ added" } } } },
	]);
});

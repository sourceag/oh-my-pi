import { expect, it } from "bun:test";
import { completionAt, encodeImage, fileReference, insertCompletion, readAttachments } from "../src/InputTools";

it("completes a quoted file at the caret without duplicating the quote or consuming the following text", () => {
	const draft = '检查\n@"src/my file" 并说明';
	const token = completionAt(draft, draft.indexOf('" 并'))!;
	expect(token.query).toBe("src/my file");
	const next = insertCompletion(draft, token, fileReference("src/my file.ts")!);
	expect(next.text).toBe('检查\n@"src/my file.ts" 并说明');
	expect(next.text.slice(next.cursor)).toBe("并说明");
	expect(completionAt(next.text, next.cursor)).toBeNull();
});

it("does not complete email addresses, absolute path segments or mid-sentence slash commands", () => {
	for (const draft of ["me@example.org", "/usr/bin", "查看 /test"]) {
		expect(completionAt(draft, draft.length)).toBeNull();
	}
	const draft = "  /co";
	expect(insertCompletion(draft, completionAt(draft, draft.length)!, "/compact")).toEqual({
		text: "  /compact ",
		cursor: 11,
	});
});

it("keeps @ in the filename in a single mention and rejects ambiguous quoted paths", () => {
	expect(fileReference('src/a"b @c')).toBe(`@'src/a"b @c'`);
	expect(fileReference(`a'" @other`)).toBeNull();
	expect(fileReference("file\n@other")).toBeNull();
});

it("decodes UTF-8 code as plain text and counts prior multibyte text against the shared limit", async () => {
	const existing = [{ name: "notes", mimeType: "text/plain", data: "字".repeat(43690) }];
	const exact = new File([new Uint8Array([0xc3, 0xa9])], "code.ts", { type: "video/mp2t" });
	expect(await readAttachments([exact], existing)).toEqual([{ name: "code.ts", mimeType: "text/plain", data: "é" }]);
	await expect(readAttachments([new File(["字"], "more")], existing)).rejects.toThrow(/128 KiB/);
});

it("rejects non-UTF-8 and binary files even if they have a text extension", async () => {
	const malformed = new File([new Uint8Array([0xff, 0xfe])], "bad.txt");
	await expect(readAttachments([malformed], [])).rejects.toThrow(/UTF-8/);
	await expect(readAttachments([new File(["abc\0def"], "binary.txt")], [])).rejects.toThrow(/二进制/);
});

it("refuses a seventh file and a mixed batch that overflows only after base64 padding", async () => {
	const prior = [{ name: "notes", mimeType: "text/plain", data: "字" }];
	const files = Array.from({ length: 6 }, () => new File(["a"], "a.txt"));
	await expect(readAttachments(files, prior)).rejects.toThrow(/6/);
	const almost = new File([new Uint8Array(3 * 1024 * 1024 - 2)], "photo.png", { type: "image/png" });
	await expect(readAttachments([almost], prior)).rejects.toThrow(/4 MiB/);
});

it("preserves image bytes across encoding chunks and rejects an SVG masquerading as a PNG", () => {
	const bytes = new Uint8Array(0x8003);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
	bytes.set([0xfe, 0xff, 0x80], 0x8000);
	expect(encodeImage(bytes, "image/png")).toBe(bytes.toBase64());
	expect(() => encodeImage(new TextEncoder().encode("<svg/>"), "image/png")).toThrow();
});

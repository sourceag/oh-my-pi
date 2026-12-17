import { localIPv4Range } from "@oh-my-pi/pi-utils/ipv4";

/** The desktop and its runtime must agree before using a credential on a provider URL. */
export function providerAddress(input: unknown): { url: URL; lanHttp: boolean } | { error: string } {
	const value = typeof input === "string" ? input.trim() : "";
	const invalid = { error: "请填写完整的 Base URL，不要包含账号、密码、查询参数或片段。" };
	if (value.length > 2048 || !/^https?:\/\/[^/]/i.test(value) || /[\s\\?#\p{Cc}]/u.test(value)) return invalid;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return invalid;
	}
	const authority = value.slice(value.indexOf("//") + 2).split("/", 1)[0];
	if (url.username || url.password || authority.includes("@")) return invalid;
	if (url.protocol === "https:") return { url, lanHttp: false };
	const range = localIPv4Range(url.hostname);
	if (url.hostname === "localhost" || url.hostname === "[::1]" || range === "loopback") {
		return { url, lanHttp: false };
	}
	// A URL parser also accepts shorthand, octal and integer spellings. Only
	// explicitly typed private IPv4 literals qualify for the LAN exception.
	if (range === "private" && authority.split(":", 1)[0] === url.hostname) return { url, lanHttp: true };
	return { error: "请使用 HTTPS。HTTP 仅限本机回环地址和局域网私有 IPv4 地址。" };
}

/** Classify dotted-decimal IPv4 literals without DNS resolution or platform dependencies. */
export function localIPv4Range(host: string): "private" | "loopback" | "link-local" | "unspecified" | undefined {
	if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return undefined;
	const octets = host.split(".").map(Number);
	if (octets.some(value => value > 255)) return undefined;
	const [first, second] = octets;
	if (first === 127) return "loopback";
	if (first === 0) return "unspecified";
	if (first === 169 && second === 254) return "link-local";
	if (first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)) {
		return "private";
	}
	return undefined;
}

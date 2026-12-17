/** One local provider operation, independent of session startup and project extensions. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import type { SqliteAuthCredentialStore } from "@oh-my-pi/pi-ai";
import { openLocalAuthCredentialStore } from "@oh-my-pi/pi-ai/auth-broker";
import { providerEntry } from "@oh-my-pi/pi-catalog/compat/providers";
import { fetchGeminiModels } from "@oh-my-pi/pi-catalog/discovery/gemini";
import {
	buildAnthropicDiscoveryHeaders,
	toAnthropicDiscoveryBaseUrl,
} from "@oh-my-pi/pi-catalog/provider-models/openai-compat";
import { apiServesKind, modelKind } from "@oh-my-pi/pi-catalog/types";
import { $envExact, type FetchImpl, getAgentDir, isEnoent, isRecord, withFileLock } from "@oh-my-pi/pi-utils";
import { readBoundedBody } from "@oh-my-pi/pi-utils/bounded-json";
import { isMap, parseDocument } from "yaml";
import { discoverOpenAIModelsList, normalizeBareDiscoveryBaseUrl } from "../config/model-discovery";
import { ModelsConfigFile, normalizeModelsConfig, validateProviderConfiguration } from "../config/models-config";
import { getModelsConfigSchema, PROVIDER_APIS } from "../config/models-config-schema-bundle";
import { providerAddress } from "../config/provider-address";
import {
	providerModelDefaults,
	ProviderModelError,
	readProviderModel,
	validModelId,
} from "../config/provider-model-validation";
import { type ProviderModelConfig, providerLimitConflict } from "../config/provider-model-settings";
import { isCommandConfigValue } from "../config/resolve-config-value";
import { writeFileAtomically } from "../utils/atomic-file";

const apis = PROVIDER_APIS.filter(api => apiServesKind(api, "chat"));
const prefix = "custom-";
const validName = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u;
const maxModels = 4096;
const maxRequestBytes = 4 * 1024 * 1024;

// Only this class can contribute text to an error frame. Never forward server
// responses, command diagnostics, parse errors, credentials or config values.
class ProviderError extends Error {}

function endpoint(input: unknown): string {
	const parsed = providerAddress(input);
	if ("error" in parsed) throw new ProviderError(parsed.error);
	return normalizeBareDiscoveryBaseUrl(parsed.url.href);
}

function checkKey(input: unknown): string {
	const key = typeof input === "string" ? input.trim() : "";
	if (!key) throw new ProviderError("请填写 API Key。");
	// Login keys also pass through the runtime's env/!command resolver. This
	// form only accepts literal credentials, never references or commands.
	if (key.length > 8192 || /[\p{Cc}]/u.test(key) || isCommandConfigValue(key) || $envExact(key)) {
		throw new ProviderError("请输入有效的 API Key 原文，不支持命令或环境变量引用。");
	}
	return key;
}

interface Connection {
	id: string;
	api: string;
	baseUrl: string;
}

async function discover({ id, api, baseUrl }: Connection, key: string): Promise<string[]> {
	const deadline = AbortSignal.timeout(15_000);
	let status = 0;
	let remaining = 8 * 1024 * 1024;
	// Constrain every page to the exact origin the user selected. No redirects
	// with credentials, including redirects between two HTTPS hosts.
	const request: FetchImpl = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.origin !== new URL(baseUrl).origin) throw new ProviderError("模型列表地址与供应商不一致。");
		const headers = new Headers(init?.headers);
		if (api === "google-generative-ai") {
			url.searchParams.delete("key");
			headers.set("x-goog-api-key", key);
		}
		const response = await fetch(url, { ...init, headers, redirect: "manual", signal: deadline });
		status = response.status;
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw new ProviderError("无法获取模型列表。");
		}
		const body = await readBoundedBody(response, remaining, { signal: deadline });
		if (!body || body.truncated) throw new ProviderError("模型列表为空或过大。");
		remaining -= body.bytes.length;
		return new Response(body.bytes);
	};
	try {
		let ids: string[];
		if (api === "google-generative-ai") {
			const models = await fetchGeminiModels({ apiKey: key, baseUrl, signal: deadline, fetch: request });
			if (!models) throw new ProviderError("获取模型失败。");
			ids = models.map(model => model.id);
		} else {
			const anthropic = api === "anthropic-messages";
			const root = anthropic ? toAnthropicDiscoveryBaseUrl(baseUrl) : baseUrl;
			const headers = anthropic
				? buildAnthropicDiscoveryHeaders(key, root)
				: api === "azure-openai-responses"
					? { "api-key": key }
					: undefined;
			const models = await discoverOpenAIModelsList(
				{
					provider: id,
					api,
					baseUrl: root,
					headers,
					discovery: { type: "openai-models-list", injectV1: false, timeoutMs: 15_000 },
				},
				{
					fetch: request,
					getBearerApiKeyResolver: async () => (headers ? undefined : key),
				},
			);
			ids = models.filter(model => modelKind(model) === "chat").map(model => model.id);
		}
		return [...new Set(ids.filter(id => validModelId(id) && !id.includes(key)))].slice(0, maxModels);
	} catch {
		if (status === 401 || status === 403) throw new ProviderError("供应商拒绝访问，请检查 API Key 和模型列表权限。");
		if (status === 429) throw new ProviderError("请求过于频繁，请稍后再试。");
		if (deadline.aborted) throw new ProviderError("获取模型超时，请检查网络和 Base URL。");
		if (status >= 300 && status < 400) throw new ProviderError("供应商返回了重定向，请填写最终的 Base URL。");
		throw new ProviderError("获取模型失败，请检查协议和 Base URL，或手动添加模型 ID。");
	}
}

interface SavedProvider extends Connection {
	name: string;
	models: string[];
	modelConfigs: ProviderModelConfig[];
	hasKey: boolean;
}

function credential(store: SqliteAuthCredentialStore, id: string) {
	const rows = store.listAuthCredentials(id);
	const stored = rows[0]?.credential;
	if (rows.length > 1 || (stored && stored.type !== "api_key")) {
		throw new ProviderError("此名称已有其他登录凭据，请更换供应商名称。");
	}
	return stored;
}

/** Leave hand-configured providers, routing overrides and per-model settings alone. */
function managedProvider(store: SqliteAuthCredentialStore, id: string, value: unknown): SavedProvider | undefined {
	if (!id.startsWith(prefix) || !validName.test(id.slice(prefix.length)) || providerEntry(id) || !isRecord(value))
		return;
	const { api, auth, baseUrl, models } = value;
	if (auth !== "stored" || typeof baseUrl !== "string" || typeof api !== "string" || !apis.some(item => item === api))
		return;
	if (Object.keys(value).some(field => !["api", "auth", "baseUrl", "models"].includes(field))) return;
	if (!Array.isArray(models)) return;
	try {
		if (endpoint(baseUrl) !== baseUrl) return;
		const entries = models.map(readProviderModel);
		if (new Set(entries.map(model => model.id)).size !== entries.length) return;
		return {
			id,
			name: id.slice(prefix.length),
			api,
			baseUrl,
			models: entries.map(m => m.id),
			modelConfigs: entries.filter(model => Object.keys(model).length > 1),
			hasKey: !!credential(store, id),
		};
	} catch {
		return;
	}
}

/** An absent patch preserves a prior edit. Sending just {id} explicitly restores inheritance. */
function configuredModels(
	ids: string[],
	patches: unknown,
	existing: SavedProvider | undefined,
	key: string,
	connection: Connection,
) {
	const selected = new Set(ids);
	const configs = new Map(existing?.modelConfigs.map(config => [config.id, config]));
	if (patches !== undefined) {
		if (!Array.isArray(patches) || patches.length > selected.size)
			throw new ProviderError("模型配置与已选列表不匹配。");
		const seen = new Set<string>();
		for (const item of patches) {
			const config = readProviderModel(item);
			if (!selected.has(config.id) || seen.has(config.id)) throw new ProviderError("请检查重复或未选择的模型配置。");
			if ((config.contextWindow === undefined) !== (config.maxTokens === undefined)) {
				const defaults = providerModelDefaults(connection.id, connection.api, connection.baseUrl, config.id);
				if (providerLimitConflict(config, defaults.model))
					throw new ProviderError("最大输出不能超过上下文窗口，请检查未填写项的推荐值。");
			}
			seen.add(config.id);
			configs.set(config.id, config);
		}
	}
	return [...selected].map(id => {
		const model = configs.get(id) ?? { id };
		if (
			model.name?.includes(key) ||
			Object.values(model.thinking?.effortMap ?? {}).some(value => value.includes(key))
		) {
			throw new ProviderError("请勿在模型配置中填写 API Key。");
		}
		return model;
	});
}

async function readSource(file: string) {
	try {
		return await Bun.file(file).text();
	} catch (error) {
		if (!isEnoent(error)) throw error;
		return "";
	}
}

async function handle(request: unknown) {
	if (!isRecord(request)) throw new ProviderError("供应商请求无效。");
	const { action } = request;
	// Defaults are local catalog data. Looking them up needs neither a login nor a credential store.
	if (action === "model_defaults") {
		const api = apis.find(value => value === request.api);
		if (!api || !validModelId(request.modelId)) throw new ProviderError("请先选择协议并填写模型 ID。");
		const name = typeof request.name === "string" && validName.test(request.name) ? request.name : "";
		const address = providerAddress(request.baseUrl);
		return providerModelDefaults(
			prefix + name,
			api,
			"url" in address ? normalizeBareDiscoveryBaseUrl(address.url.href) : "",
			request.modelId,
		);
	}
	const dir = getAgentDir();
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const store = await openLocalAuthCredentialStore(dir);
	try {
		// The lock covers the YAML read/modify/write and its credential change,
		// never a network request. The settings process handles a single request.
		const result = await withFileLock(path.join(dir, "models.yml"), async () => {
			const loaded = ModelsConfigFile.tryLoad(); // Includes the runtime's legacy JSON migration.
			const file = ModelsConfigFile.path();
			const source = await readSource(file);
			const doc = parseDocument(source);
			const invalid = new ProviderError("模型配置无法解析，请先检查 models.yml。原有配置未改动。");
			if (doc.errors.length || (doc.contents && !isMap(doc.contents)) || (loaded.status === "error" && doc.contents))
				throw invalid;
			if (doc.has("providers") && !isMap(doc.get("providers"))) throw invalid;
			const snapshot = () => {
				const providers: SavedProvider[] = [];
				const raw: unknown = doc.toJS();
				if (isRecord(raw) && isRecord(raw.providers)) {
					for (const [id, spec] of Object.entries(raw.providers)) {
						const managed = managedProvider(store, id, spec);
						if (managed) providers.push(managed);
					}
				}
				return { apis, providers };
			};
			if (action === "list") return snapshot();
			if (action !== "save" && action !== "discover" && action !== "remove")
				throw new ProviderError("未知供应商操作。");
			const name = typeof request.name === "string" ? request.name.trim() : "";
			if (!validName.test(name))
				throw new ProviderError(
					"名称请用 1 到 48 个字母、汉字、数字、点、短横线或下划线，以字母、汉字或数字开头。",
				);
			const id = prefix + name;
			const keys = ["providers", id];
			const existing = snapshot().providers.find(item => item.id === id);
			const editing = action === "remove" || request.editing === true;
			if (editing && !existing) throw new ProviderError("此供应商已变更或不由设置页管理，请重新打开设置。");
			if (!editing && (doc.hasIn(keys) || providerEntry(id) || store.listAuthCredentials(id).length)) {
				throw new ProviderError("供应商名称已存在，请更换名称或编辑已有供应商。");
			}
			const previous = credential(store, id);
			let replacement: string | undefined;
			if (action === "remove") {
				doc.deleteIn(keys);
			} else {
				const api = apis.find(value => value === request.api);
				if (!api) throw new ProviderError("请选择运行时支持的对话协议。");
				const baseUrl = endpoint(request.baseUrl);
				// A saved key must never follow an edited URL or a different protocol.
				if (existing && (baseUrl !== existing.baseUrl || api !== existing.api)) {
					throw new ProviderError("更改地址或协议需要新建供应商并重新输入密钥。");
				}
				const entered = typeof request.apiKey === "string" ? request.apiKey.trim() : "";
				const key = checkKey(entered || previous?.key);
				if (baseUrl.includes(key) || id.includes(key)) throw new ProviderError("请勿在名称或地址中填写 API Key。");
				if (action === "discover") return { connection: { id, api, baseUrl }, key };
				if (
					!Array.isArray(request.models) ||
					!request.models.length ||
					request.models.length > maxModels ||
					!request.models.every(model => validModelId(model) && !model.includes(key))
				) {
					throw new ProviderError("请选择或手动输入有效的模型 ID。");
				}
				const models = configuredModels(request.models, request.modelConfigs, existing, key, { id, api, baseUrl });
				const config = { api, baseUrl, auth: "stored" as const, models };
				validateProviderConfiguration(id, config, "models-config");
				if (existing) doc.setIn([...keys, "models"], doc.createNode(models));
				else doc.setIn(keys, doc.createNode(config));
				if (entered && entered !== previous?.key) replacement = entered;
			}
			const next = doc.toString({ lineWidth: 0 });
			const parsed = normalizeModelsConfig(Bun.YAML.parse(next), () => {});
			if (getModelsConfigSchema()(parsed) instanceof type.errors) throw invalid;
			if ((await readSource(file)) !== source) throw new ProviderError("配置已被其他程序修改，请重新打开设置。");
			if (replacement)
				await store.replaceAuthCredentials(id, [{ type: "api_key", key: replacement, source: "login" }]);
			else if (action === "remove" && previous) await store.deleteAuthCredentials(id, "deleted by user");
			try {
				await writeFileAtomically(file, next);
			} catch (error) {
				if (replacement || action === "remove") await store.replaceAuthCredentials(id, previous ? [previous] : []);
				throw error;
			}
			return snapshot();
		});
		if ("connection" in result) return { models: await discover(result.connection, result.key) };
		return result;
	} finally {
		store.close();
	}
}

export async function runProviderRequest(): Promise<void> {
	try {
		const text = await Bun.stdin.text();
		if (text.length > maxRequestBytes) throw new ProviderError("供应商请求过大。");
		const result = await handle(JSON.parse(text));
		process.stdout.write(JSON.stringify(result) + "\n");
	} catch (error) {
		const message =
			error instanceof ProviderError || error instanceof ProviderModelError
				? error.message
				: "无法读取或保存供应商，请检查本机配置和凭据库权限。";
		process.stdout.write(JSON.stringify({ error: message }) + "\n");
	}
}

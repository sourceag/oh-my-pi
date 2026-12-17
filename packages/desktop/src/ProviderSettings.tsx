import { invoke, isTauri } from "@tauri-apps/api/core";
import {
	Check,
	ChevronDown,
	ChevronUp,
	Download,
	LoaderCircle,
	LockKeyhole,
	PencilLine,
	Plus,
	Search,
	SlidersHorizontal,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerAddress } from "../../coding-agent/src/config/provider-address";
import type { ProviderModelConfig } from "../../coding-agent/src/config/provider-model-settings";
import { ModelEditor } from "./ModelEditor";
import type { Workspace } from "./useWorkspace";
import "./provider-settings.css";

interface Provider {
	id: string;
	name: string;
	api: string;
	baseUrl: string;
	models: string[];
	modelConfigs?: ProviderModelConfig[];
	hasKey: boolean;
}

interface ProviderResult {
	apis: string[];
	providers: Provider[];
	warning?: string;
}

type Panel = { action: "edit"; provider?: Provider } | { action: "remove"; provider: Provider };
type Mutation =
	| { action: "remove"; name: string }
	| {
			action: "save";
			name: string;
			api: string;
			baseUrl: string;
			apiKey: string;
			editing: boolean;
			models: string[];
			modelConfigs: ProviderModelConfig[];
	  };

function providerError(reason: unknown, fallback: string, apiKey?: string) {
	// Only the bridge's localized messages are suitable for display.
	if (typeof reason !== "string" || !/\p{Script=Han}/u.test(reason) || (apiKey && reason.includes(apiKey)))
		return fallback;
	return reason;
}

// Presentation only. The runtime supplies the supported transports and their order.
function protocolHelp(api: string) {
	const url = "https://api.example.com/v1";
	const note = "此协议可能需要专用凭据。若无法自动获取，请手动填写模型 ID。";
	switch (api) {
		case "openai-completions":
			return { label: "OpenAI Chat Completions", url };
		case "openai-responses":
			return { label: "OpenAI Responses", url };
		case "anthropic-messages":
			return { label: "Anthropic Messages", url: "https://api.example.com" };
		case "google-generative-ai":
			return { label: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta" };
		case "openai-codex-responses":
			return { label: "OpenAI Codex Responses", url, note };
		case "azure-openai-responses":
			return { label: "Azure OpenAI Responses", url: "https://example.openai.azure.com/openai/v1", note };
		case "google-vertex":
			return { label: "Google Vertex AI", url, note };
		case "bedrock-converse-stream":
			return { label: "Amazon Bedrock Converse", url, note };
		default:
			return { label: api, url, note: "将尝试从 /models 获取模型，也可手动填写模型 ID。" };
	}
}

interface EditorProps {
	data: ProviderResult;
	provider?: Provider;
	current?: string;
	locked: boolean;
	writing: boolean;
	error: string;
	cancel: () => void;
	update: (request: Mutation) => void;
}

function ProviderEditor({ data, provider, current, locked, writing, error, cancel, update }: EditorProps) {
	const form = useRef<HTMLFormElement>(null);
	const key = useRef<HTMLInputElement>(null);
	const [name, setName] = useState(provider?.name ?? "");
	const [api, setApi] = useState(provider?.api ?? data.apis[0]);
	const [address, setAddress] = useState(provider?.baseUrl ?? "");
	const [discovering, setDiscovering] = useState(false);
	const [discovered, setDiscovered] = useState<string[] | null>(null);
	const [manual, setManual] = useState("");
	const [choices, setChoices] = useState(provider?.models ?? []);
	const [configs, setConfigs] = useState(() => new Map(provider?.modelConfigs?.map(config => [config.id, config])));
	const [editingId, setEditingId] = useState<string | null>(null);
	const returnTarget = useRef<{ button: HTMLButtonElement; scroll: number; list: number } | null>(null);
	const [feedback, setFeedback] = useState("");
	const [connectionOpen, setConnectionOpen] = useState(!provider?.hasKey);
	const [selected, setSelected] = useState(() => new Set(choices));
	const [search, setSearch] = useState("");
	const [problem, setProblem] = useState("");
	const busy = discovering || writing;
	const help = protocolHelp(api);
	const endpoint = providerAddress(address);
	const lanHttp = "lanHttp" in endpoint && endpoint.lanHttp;
	const models = new Set(selected);
	if (current) models.add(current);
	const options = new Set([...choices, ...(discovered ?? []), ...models]);
	const filter = search.trim().toLowerCase();
	const visible = [...options].filter(
		id => id.toLowerCase().includes(filter) || configs.get(id)?.name?.toLowerCase().includes(filter),
	);
	const selectable = visible.filter(id => id !== current);
	const all = selectable.length > 0 && selectable.every(id => models.has(id));
	const additions = manual.split(/[\s,，]+/).filter(Boolean);

	useEffect(() => {
		const target = form.current?.parentElement;
		const viewport = target?.closest(".settings-scroll");
		if (!target || !viewport) return;
		// scrollIntoView would also move the outer shell and its title bar.
		const top = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
		if (top < 0 || top + target.offsetHeight > viewport.clientHeight) viewport.scrollTop += top - 16;
	}, []);

	useLayoutEffect(() => {
		if (editingId || !returnTarget.current) return;
		const { button, scroll, list } = returnTarget.current;
		returnTarget.current = null;
		const viewport = form.current?.closest(".settings-scroll");
		const rows = form.current?.querySelector(".provider-checks");
		if (viewport) viewport.scrollTop = scroll;
		if (rows) rows.scrollTop = list;
		if (button.isConnected) button.focus({ preventScroll: true });
		else form.current?.querySelector<HTMLInputElement>(".provider-options input")?.focus({ preventScroll: true });
	}, [editingId]);

	function configure(id: string, button: HTMLButtonElement) {
		returnTarget.current = {
			button,
			scroll: button.closest(".settings-scroll")?.scrollTop ?? 0,
			list: button.closest(".provider-checks")?.scrollTop ?? 0,
		};
		setEditingId(id);
	}

	function applyConfig(config: ProviderModelConfig) {
		setConfigs(previous => new Map(previous).set(config.id, config));
		toggle([config.id], true);
		setFeedback("已更新「" + (config.name || config.id) + "」的草稿，请保存供应商。");
		setEditingId(null);
	}

	function resetDiscovery() {
		if (discovered) {
			setSelected(new Set(choices.filter(id => selected.has(id))));
			const keep = new Set(choices);
			setConfigs(existing => new Map([...existing].filter(([id]) => keep.has(id))));
			setFeedback("");
			setDiscovered(null);
			setSearch("");
		}
		setProblem("");
	}

	function toggle(ids: string[], checked: boolean) {
		const next = new Set(models);
		for (const id of ids) {
			if (checked) next.add(id);
			else if (id !== current) next.delete(id);
		}
		setSelected(next);
		setProblem("");
	}

	function addModels() {
		setChoices([...new Set([...choices, ...additions])]);
		toggle(additions, true);
		setManual("");
		setSearch("");
	}

	async function submit(action: "discover" | "save") {
		if (busy || editingId || (action === "save" && locked)) return;
		const request = {
			name: name.trim(),
			api,
			baseUrl: address.trim(),
			apiKey: key.current?.value.trim() ?? "",
			editing: !!provider,
			models: [...new Set([...models, ...additions])],
		};
		if (!/^[\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9_.-]{0,47}$/u.test(request.name)) {
			return setProblem("名称限 1–48 位，以汉字、英文字母或数字开头，还可包含 _ . - 。");
		}
		if (!provider && data.providers.some(item => item.name === request.name))
			return setProblem("名称已被使用，请换一个名称。");
		if ("error" in endpoint) return setProblem(endpoint.error);
		if (!provider?.hasKey && !request.apiKey) return setProblem("请填写 API Key。");
		setProblem("");
		if (action === "save") {
			if (!request.models.length) return setProblem("请至少选择或填写一个模型 ID。");
			const modelConfigs = request.models.flatMap(id => configs.get(id) ?? []);
			update({ action, ...request, modelConfigs });
			return;
		}
		setDiscovering(true);
		try {
			const result = await invoke<{ models: string[] }>("provider_settings", { request: { action, ...request } });
			setDiscovered(result.models);
			setSearch("");
		} catch (reason) {
			setProblem(providerError(reason, "无法获取模型，请检查服务地址和密钥，或手动填写模型 ID。", request.apiKey));
		} finally {
			setDiscovering(false);
		}
	}

	return (
		<>
			{editingId && (
				<ModelEditor
					key={editingId}
					value={configs.get(editingId) ?? { id: editingId }}
					providerName={name.trim()}
					api={api}
					baseUrl={address.trim()}
					onApply={applyConfig}
					onCancel={() => setEditingId(null)}
				/>
			)}
			<form
				hidden={!!editingId}
				ref={form}
				className="provider-form"
				aria-label={provider ? "编辑供应商" : "添加供应商"}
				aria-busy={busy}
				autoComplete="off"
				noValidate
				onSubmit={event => {
					event.preventDefault();
					void submit("save");
				}}
			>
				<fieldset disabled={busy}>
					{provider && (
						<button
							type="button"
							className="provider-connection-toggle"
							aria-expanded={connectionOpen}
							onClick={() => setConnectionOpen(open => !open)}
						>
							<LockKeyhole />
							连接与密钥
							<ChevronDown />
						</button>
					)}
					<div className="provider-connection" hidden={!connectionOpen}>
						<div className="provider-pair">
							<label>
								供应商名称
								<input
									required
									value={name}
									readOnly={!!provider}
									autoFocus={!provider}
									placeholder="my-gateway"
									onChange={event => setName(event.target.value)}
								/>
							</label>
							<label>
								对话协议
								<select
									value={api}
									disabled={!!provider}
									onChange={event => {
										setApi(event.target.value);
										resetDiscovery();
									}}
								>
									{data.apis.map(id => (
										<option key={id} value={id} title={id}>
											{protocolHelp(id).label}
										</option>
									))}
								</select>
							</label>
						</div>
						<label>
							服务地址（Base URL）
							<input
								required
								type="url"
								aria-describedby={lanHttp ? "provider-http-warning" : undefined}
								spellCheck={false}
								readOnly={!!provider}
								value={address}
								placeholder={help.url}
								onChange={event => {
									setAddress(event.target.value);
									resetDiscovery();
								}}
							/>
						</label>
						{lanHttp && (
							<p className="provider-warning provider-http" id="provider-http-warning" role="status">
								<TriangleAlert aria-hidden="true" />
								<span>HTTP 会明文传输 API Key 和对话内容。请仅在可信局域网中使用，建议优先使用 HTTPS。</span>
							</p>
						)}
						{provider && <p>名称、协议和地址已锁定，修改这些信息请添加新供应商。</p>}
						{help.note && <p>{help.note}</p>}
						<label>
							API Key
							<input
								ref={key}
								type="password"
								autoComplete="new-password"
								onChange={resetDiscovery}
								spellCheck={false}
								required={!provider?.hasKey}
								autoFocus={!!provider && !provider.hasKey}
								aria-describedby="provider-privacy"
								placeholder={provider?.hasKey ? "留空沿用已保存的密钥" : "输入 API Key"}
							/>
						</label>
						<p id="provider-privacy">
							<LockKeyhole aria-hidden="true" />
							密钥保存在本机凭据库。本地签名版可能以明文存储，仅当前用户可读写。
						</p>
					</div>
					<div className="provider-line provider-models">
						<strong>
							模型{" "}
							<span aria-live="polite">
								已选 {models.size} / {options.size}
							</span>
						</strong>
						<button type="button" className="provider-action" onClick={() => void submit("discover")}>
							{discovering ? <LoaderCircle className="spinning" /> : <Download />}
							{discovering ? "正在获取…" : "自动获取模型"}
						</button>
					</div>
					{discovered?.length === 0 && <p role="status">未发现模型，请手动补充模型 ID。</p>}
					{options.size > 0 && (
						<div className="provider-options">
							<div className="provider-line">
								<Search aria-hidden="true" />
								<input
									aria-label="搜索模型"
									placeholder="搜索模型 ID 或显示名称"
									value={search}
									onChange={event => setSearch(event.target.value)}
									onKeyDown={event => {
										if (event.nativeEvent.isComposing) return;
										if (event.key === "Enter") event.preventDefault();
										if (event.key === "Escape" && search) {
											event.preventDefault();
											setSearch("");
										}
									}}
								/>
								<button type="button" disabled={!selectable.length} onClick={() => toggle(selectable, !all)}>
									{all ? "取消全选" : "全选"}
									{filter ? "匹配项" : ""}
								</button>
							</div>
							<div className="provider-checks" role="group" aria-label="选择模型">
								{visible.map(id => {
									const config = configs.get(id);
									const custom = config && Object.keys(config).some(field => field !== "id");
									const label = config?.name || id;
									return (
										<div className="provider-model-row" key={id}>
											<label>
												<input
													type="checkbox"
													aria-label={id}
													checked={models.has(id)}
													disabled={id === current}
													onChange={event => toggle([id], event.target.checked)}
												/>
												<span className="provider-model-label">
													<span>{label}</span>
													{label !== id && <span className="provider-model-id">{id}</span>}
												</span>
												{id === current && <small>使用中</small>}
											</label>
											<button
												type="button"
												className="provider-configure"
												data-custom={!!custom}
												aria-label={"配置模型 " + id}
												title={custom ? "编辑自定义参数" : "配置模型参数"}
												onClick={event => configure(id, event.currentTarget)}
											>
												<SlidersHorizontal />
												{custom ? "已配置" : "配置"}
											</button>
										</div>
									);
								})}
								{!visible.length && <p>没有匹配的模型</p>}
							</div>
						</div>
					)}
					<div className="provider-line provider-manual">
						<input
							aria-label="手动补充模型 ID"
							placeholder="手动输入模型 ID，多个用逗号分隔"
							spellCheck={false}
							value={manual}
							onChange={event => setManual(event.target.value)}
							onKeyDown={event => {
								if (event.key === "Enter" && !event.nativeEvent.isComposing) {
									event.preventDefault();
									if (additions.length) addModels();
								}
							}}
						/>
						<button type="button" disabled={!additions.length} onClick={addModels}>
							<Plus />
							补充
						</button>
					</div>
				</fieldset>
				{problem || error ? (
					<p role="alert">{problem || error}</p>
				) : (
					feedback && (
						<p className="provider-draft-feedback" role="status">
							{feedback}
						</p>
					)
				)}
				<div className="provider-line provider-actions">
					{locked && <p>请等待当前操作结束后再保存。</p>}
					<button type="button" disabled={writing} onClick={cancel}>
						取消
					</button>
					<button type="submit" className="provider-save" disabled={locked || busy}>
						{writing ? <LoaderCircle className="spinning" /> : <Check />}
						{writing ? "正在保存…" : "保存供应商"}
					</button>
				</div>
			</form>
		</>
	);
}

export function ProviderSettings({ workspace: w, onSaved }: { workspace: Workspace; onSaved: () => void }) {
	const native = isTauri();
	const connect = w.connect;
	const [data, setData] = useState<ProviderResult | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [panel, setPanel] = useState<Panel | null>(null);
	const [writing, setWriting] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const section = useRef<HTMLElement>(null);
	const add = useRef<HTMLButtonElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const active = w.disconnected ? null : w.model;
	const adding = panel?.action === "edit" && !panel.provider;

	useEffect(() => {
		if (!native) return;
		let disposed = false;
		void invoke<ProviderResult>("provider_settings", { request: { action: "list" } })
			.then(result => {
				if (disposed) return;
				setData(result);
				// Never gate first-time setup on a handshake that itself requires a model.
				if (result.providers.some(provider => provider.hasKey && provider.models.length)) void connect();
			})
			.catch(reason => {
				if (!disposed) setError(providerError(reason, "无法读取供应商配置。"));
			});
		return () => {
			disposed = true;
		};
	}, [native, attempt, connect]);

	function close() {
		setPanel(null);
		setError("");
	}

	useEffect(() => {
		if (!panel) {
			if (trigger.current) {
				(trigger.current.isConnected ? trigger.current : add.current)?.focus();
				trigger.current = null;
			}
			return;
		}
		function escape(event: KeyboardEvent) {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			if (event.target instanceof Node && event.target !== document.body && !section.current?.contains(event.target))
				return;
			event.preventDefault();
			if (!writing) close();
		}
		document.addEventListener("keydown", escape);
		return () => document.removeEventListener("keydown", escape);
	}, [panel, writing]);

	function open(button: HTMLButtonElement, next: Panel) {
		trigger.current = button;
		setNotice("");
		setPanel(next);
	}

	async function update(request: Mutation) {
		if (w.locked || writing || !panel) return;
		if (request.action === "remove" && panel.provider?.id === active?.provider) return;
		setWriting(true);
		setError("");
		try {
			const result = await invoke<ProviderResult>("provider_settings", { request });
			setData(result);
			setNotice(request.action === "remove" ? "已删除供应商。" : "供应商已保存。");
			close();
			if (active || request.action === "save") onSaved();
		} catch (reason) {
			setError(
				request.action === "remove"
					? providerError(reason, "删除失败，请重试。")
					: providerError(reason, "保存失败，请检查配置后重试。", request.apiKey),
			);
		} finally {
			setWriting(false);
		}
	}

	const editor = data && panel?.action === "edit" && (
		<ProviderEditor
			data={data}
			provider={panel.provider}
			current={active && active.provider === panel.provider?.id ? active.id : undefined}
			locked={w.locked}
			writing={writing}
			error={error}
			cancel={close}
			update={update}
		/>
	);

	return (
		<section ref={section} className="settings-group provider-settings" aria-labelledby="provider-title">
			<div className="provider-line provider-heading">
				<h2 id="provider-title">自定义供应商</h2>
				<button
					ref={add}
					className="provider-action"
					aria-expanded={adding}
					disabled={!data?.apis.length || writing || (!!panel && !adding)}
					onClick={event => (adding ? close() : open(event.currentTarget, { action: "edit" }))}
				>
					{adding ? <ChevronUp /> : <Plus />}
					{adding ? "收起" : "添加供应商"}
				</button>
			</div>
			{!native ? (
				<p>浏览器仅供预览，请在桌面应用中管理供应商和密钥。</p>
			) : !data ? (
				error ? (
					<div className="provider-line">
						<p role="alert">{error}</p>
						<button
							onClick={() => {
								setError("");
								setAttempt(n => n + 1);
							}}
						>
							重试
						</button>
					</div>
				) : (
					<p role="status">正在读取供应商…</p>
				)
			) : (
				<>
					{data.warning && (
						<p className="provider-warning" role="status">
							{data.warning}
						</p>
					)}
					{notice && (
						<div className="provider-line provider-notice" role="status">
							<p>
								{notice}
								{!data.warning && active && "可在「当前会话」中选择模型。"}
							</p>
						</div>
					)}
					{adding
						? editor
						: !data.providers.length && <p>还没有自定义供应商。添加服务地址和 API Key，即可选择要使用的模型。</p>}
					{data.providers.map(provider => {
						const current = provider.id === active?.provider;
						const expanded = panel?.provider === provider;
						const removing = expanded && panel.action === "remove";
						const editing = expanded && !removing;
						return (
							<div key={provider.id} className="provider-item">
								<div className="provider-line">
									<div className="provider-summary">
										<strong>
											{provider.name}
											{current && <small>使用中</small>}
											{provider.baseUrl.startsWith("http://") && (
												<small className="provider-warning">HTTP 明文</small>
											)}
										</strong>
										<p title={provider.baseUrl}>{provider.baseUrl}</p>
										<p>
											{protocolHelp(provider.api).label} · {provider.models.length} 个模型 ·{" "}
											{provider.hasKey ? "已配置密钥" : <span className="provider-warning">缺少密钥</span>}
										</p>
									</div>
									<button
										aria-label={(editing ? "收起 " : "管理模型 ") + provider.name}
										aria-expanded={editing}
										disabled={writing || (!!panel && !editing)}
										onClick={event =>
											editing ? close() : open(event.currentTarget, { action: "edit", provider })
										}
									>
										{editing ? <ChevronUp /> : <PencilLine />}
										{editing ? "收起" : "管理模型"}
									</button>
									<button
										className="icon-button provider-delete"
										aria-label={"删除 " + provider.name}
										title={current ? "切换当前模型或断开会话后才能删除" : "删除供应商"}
										aria-expanded={removing}
										disabled={current || w.locked || !!panel}
										onClick={event => open(event.currentTarget, { action: "remove", provider })}
									>
										<Trash2 />
									</button>
								</div>
								{removing ? (
									<div className="provider-confirm" role="group" aria-label="确认删除供应商">
										<p>
											{current
												? "请先切换到其他供应商的模型。"
												: "确定删除「" + provider.name + "」及其模型和本机凭据？"}
										</p>
										{error && <p role="alert">{error}</p>}
										<div className="provider-line provider-actions">
											<button autoFocus disabled={writing} onClick={close}>
												取消
											</button>
											<button
												className="provider-delete"
												disabled={current || w.locked || writing}
												onClick={() => void update({ action: "remove", name: provider.name })}
											>
												{writing ? "正在删除…" : "确认删除"}
											</button>
										</div>
									</div>
								) : (
									expanded && editor
								)}
							</div>
						);
					})}
				</>
			)}
		</section>
	);
}

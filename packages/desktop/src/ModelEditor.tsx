import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Check, ChevronRight, LoaderCircle, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	type ProviderModelConfig,
	type ProviderModelDefaults,
	providerLimitConflict,
	validDisplayName,
	validEffortMapping,
} from "../../coding-agent/src/config/provider-model-settings";
import { levelLabels } from "./InputTools";
import "./model-editor.css";

interface ModelEditorProps {
	value: ProviderModelConfig;
	providerName: string;
	api: string;
	baseUrl: string;
	onApply: (value: ProviderModelConfig) => void;
	onCancel: () => void;
}

type Level = ProviderModelDefaults["levels"][number];
type Mode = ProviderModelDefaults["modes"][number];
type Problem = { field: string; message: string };

interface Draft {
	name: string;
	contextWindow: string;
	maxTokens: string;
	manualInput: boolean;
	image: boolean;
	audio: boolean;
	supportsTools?: boolean;
	reasoning?: boolean | "custom";
	mode?: Mode;
	efforts: Level[];
	defaultLevel?: Level;
	effortMap: Partial<Record<Level, string>>;
}

function toDraft(value: ProviderModelConfig): Draft {
	return {
		name: value.name ?? "",
		contextWindow: value.contextWindow?.toString() ?? "",
		maxTokens: value.maxTokens?.toString() ?? "",
		manualInput: value.input !== undefined,
		image: value.input?.includes("image") ?? false,
		audio: value.input?.includes("audio") ?? false,
		supportsTools: value.supportsTools,
		reasoning: value.thinking ? "custom" : value.reasoning,
		mode: value.thinking?.mode,
		efforts: value.thinking?.efforts ?? [],
		defaultLevel: value.thinking?.defaultLevel,
		effortMap: value.thinking?.effortMap ?? {},
	};
}

const inputLabels = { text: "文本", image: "图片", audio: "音频" };
const tokenFields = [
	["contextWindow", "上下文窗口"],
	["maxTokens", "最大输出"],
] as const;

function modelConfig(id: string, draft: Draft, inherited?: ProviderModelConfig): ProviderModelConfig | Problem {
	const model: ProviderModelConfig = { id };
	const name = draft.name.trim();
	if (!validDisplayName(name)) return { field: "name", message: "显示名称限 1–96 个字符，请使用单行文本。" };
	if (name) model.name = name;
	for (const [field, label] of tokenFields) {
		const raw = draft[field].trim();
		if (!raw) continue;
		const count = Number(raw);
		if (!/^\d+$/.test(raw) || !Number.isSafeInteger(count) || count < 1)
			return { field, message: label + "必须是正整数，留空可继承推荐值。" };
		model[field] = count;
	}
	const conflict = providerLimitConflict(model, inherited);
	if (conflict) {
		const { context, output } = conflict;
		return {
			field: model.maxTokens ? "maxTokens" : "contextWindow",
			message: "最大输出（" + output + "）不能超过上下文窗口（" + context + "）。请调整其中一项。",
		};
	}
	if (draft.manualInput) {
		model.input = ["text"];
		if (draft.image) model.input.push("image");
		if (draft.audio) model.input.push("audio");
	}
	if (draft.supportsTools !== undefined) model.supportsTools = draft.supportsTools;
	if (draft.reasoning === "custom") {
		if (!draft.mode) return { field: "mode", message: "请选择推理控制方式。" };
		if (!draft.efforts.length) return { field: "level", message: "请至少选择一个推理等级。" };
		model.reasoning = true;
		model.thinking = { mode: draft.mode, efforts: draft.efforts };
		if (draft.defaultLevel) {
			if (!draft.efforts.includes(draft.defaultLevel))
				return { field: "defaultLevel", message: "请从已选档位中选择默认等级。" };
			model.thinking.defaultLevel = draft.defaultLevel;
		}
		for (const level of draft.efforts) {
			const mapped = draft.effortMap[level]?.trim();
			if (!mapped) continue;
			if (!validEffortMapping(mapped))
				return { field: "map-" + level, message: "映射值限 1–48 位，只能使用英文字母、数字和 _ . - 。" };
			(model.thinking.effortMap ??= {})[level] = mapped;
		}
	} else if (draft.reasoning !== undefined) model.reasoning = draft.reasoning;
	return model;
}

function reveal(target: HTMLElement) {
	const viewport = target.closest(".settings-scroll");
	if (!viewport) return;
	const top = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
	if (top < 16 || top + target.offsetHeight + 48 > viewport.clientHeight) viewport.scrollTop += top - 32;
}

function automatic(supported?: boolean) {
	return supported === undefined ? "自动" : supported ? "自动（支持）" : "自动（不支持）";
}

function feedback(problem: Problem | undefined, field: string) {
	return problem?.field === field && <span role="alert">{problem.message}</span>;
}

// Display names only. The runtime supplies the available choices and their order.
const modeLabels = new Map<Mode, string>([
	["effort", "推理强度"],
	["budget", "Token 预算"],
	["google-level", "Google 推理等级"],
	["anthropic-adaptive", "Anthropic 自适应"],
	["anthropic-budget-effort", "Anthropic 预算与强度"],
]);

function ThinkingFields({
	draft,
	modes,
	levels,
	change,
	problem,
}: {
	draft: Draft;
	modes: readonly Mode[];
	levels: readonly Level[];
	change: (patch: Partial<Draft>) => void;
	problem?: Problem;
}) {
	function toggle(level: Level, checked: boolean) {
		const efforts = levels.filter(item => (item === level ? checked : draft.efforts.includes(item)));
		change({ efforts, defaultLevel: draft.defaultLevel === level ? undefined : draft.defaultLevel });
	}

	return (
		<div className="model-editor-thinking">
			<div className="model-editor-pair">
				<label>
					控制方式
					<select
						name="mode"
						value={draft.mode ?? ""}
						aria-invalid={problem?.field === "mode"}
						onChange={e => change({ mode: modes.find(mode => mode === e.target.value) })}
					>
						<option disabled value="">
							请选择控制方式
						</option>
						{modes.map(mode => (
							<option key={mode} value={mode} title={mode}>
								{modeLabels.get(mode) ?? mode}
							</option>
						))}
					</select>
					{feedback(problem, "mode")}
				</label>
				<label>
					默认等级
					<select
						name="defaultLevel"
						value={draft.defaultLevel ?? ""}
						disabled={!draft.efforts.length}
						aria-invalid={problem?.field === "defaultLevel"}
						onChange={e => change({ defaultLevel: draft.efforts.find(level => level === e.target.value) })}
					>
						<option value="">自动</option>
						{draft.efforts.map(level => (
							<option key={level} value={level}>
								{levelLabels.get(level) ?? level}
							</option>
						))}
					</select>
					{feedback(problem, "defaultLevel")}
				</label>
			</div>
			<strong>推理等级与映射值</strong>
			<p>至少选择一个等级。映射值留空时沿用默认值。</p>
			{feedback(problem, "level")}
			<div className="model-editor-pair" role="group" aria-label="推理等级与映射值">
				{levels.map(level => {
					const selected = draft.efforts.includes(level);
					const label = levelLabels.get(level) ?? level;
					const field = "map-" + level;
					return (
						<div key={level}>
							<div className="provider-line model-editor-level">
								<label title={level}>
									<input
										type="checkbox"
										name="level"
										checked={selected}
										onChange={e => toggle(level, e.target.checked)}
									/>
									{label}
								</label>
								<input
									name={field}
									aria-label={label + "等级映射值"}
									aria-invalid={problem?.field === field}
									disabled={!selected}
									spellCheck={false}
									placeholder="可选映射值"
									value={selected ? (draft.effortMap[level] ?? "") : ""}
									onChange={e => change({ effortMap: { ...draft.effortMap, [level]: e.target.value } })}
								/>
							</div>
							{feedback(problem, field)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

export function ModelEditor({ value, providerName, api, baseUrl, onApply, onCancel }: ModelEditorProps) {
	const form = useRef<HTMLFormElement>(null);
	const composing = useRef(false);
	const [draft, setDraft] = useState(() => toDraft(value));
	const [problem, setProblem] = useState<Problem>();
	const [attempt, setAttempt] = useState(0);
	const [defaults, setDefaults] = useState<ProviderModelDefaults | "failed" | null>(null);
	const data = defaults === "failed" ? undefined : defaults;
	const inherited = data?.model;
	const modes = data?.modes ?? (value.thinking ? [value.thinking.mode] : []);
	const levels = data?.levels ?? value.thinking?.efforts ?? [];
	const custom = draft.reasoning === "custom";
	const inputs = inherited?.input?.map(type => inputLabels[type]);

	useEffect(() => {
		let disposed = false;
		setDefaults(null);
		void invoke<ProviderModelDefaults>("provider_settings", {
			request: { action: "model_defaults", name: providerName, api, baseUrl, modelId: value.id },
		})
			.then(result => {
				if (!disposed) setDefaults(result ?? "failed");
			})
			.catch(() => {
				if (!disposed) setDefaults("failed");
			});
		return () => {
			disposed = true;
		};
	}, [providerName, api, baseUrl, value.id, attempt]);

	useLayoutEffect(() => {
		if (form.current) {
			reveal(form.current);
			form.current.querySelector("input")?.focus({ preventScroll: true });
		}
	}, []);

	useEffect(() => {
		// WebKit can leave focus on the body after clicking a button.
		function escape(event: KeyboardEvent) {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (event.target instanceof Element && event.target !== document.body && !form.current?.contains(event.target))
				return;
			event.stopPropagation();
			if (event.isComposing || composing.current || event.keyCode === 229) return;
			event.preventDefault();
			onCancel();
		}
		document.addEventListener("keydown", escape, true);
		return () => document.removeEventListener("keydown", escape, true);
	}, [onCancel]);

	function change(patch: Partial<Draft>) {
		setDraft({ ...draft, ...patch });
		setProblem(undefined);
	}

	function apply() {
		if (!defaults || composing.current) return;
		const result = modelConfig(value.id, draft, inherited);
		if (!("field" in result)) return onApply(result);
		setProblem(result);
		const target = form.current?.querySelector<HTMLElement>('[name="' + result.field + '"]');
		if (!target) return;
		const details = target.closest("details");
		if (details) details.open = true;
		target.focus({ preventScroll: true });
		reveal(target);
	}

	return (
		<form
			ref={form}
			className="model-editor"
			aria-label="模型配置"
			autoComplete="off"
			noValidate
			onCompositionStart={() => {
				composing.current = true;
			}}
			onCompositionEnd={() => {
				composing.current = false;
			}}
			onSubmit={event => event.preventDefault()}
			onKeyDown={event => {
				// Handle Enter explicitly, so accepting an IME candidate cannot implicitly apply the form.
				if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229 || composing.current)
					return;
				if (event.target instanceof HTMLInputElement && event.target.type === "text") {
					event.preventDefault();
					apply();
				}
			}}
		>
			<div className="provider-line model-editor-heading">
				<button type="button" onClick={onCancel}>
					<ArrowLeft />
					返回
				</button>
				<strong>模型配置</strong>
				<code title={value.id}>{value.id}</code>
				<button type="button" onClick={() => change(toDraft({ id: value.id }))}>
					<RotateCcw />
					恢复默认
				</button>
			</div>
			<label>
				显示名称
				<input
					name="name"
					aria-invalid={problem?.field === "name"}
					value={draft.name}
					placeholder={value.id}
					onChange={e => change({ name: e.target.value })}
				/>
				{feedback(problem, "name")}
			</label>
			<div className="model-editor-pair">
				{tokenFields.map(([field, label]) => (
					<label key={field}>
						{label}（Token）
						<input
							name={field}
							inputMode="numeric"
							aria-invalid={problem?.field === field}
							value={draft[field]}
							placeholder={inherited?.[field]?.toString() ?? "自动"}
							onChange={e => change({ [field]: e.target.value })}
						/>
						{feedback(problem, field)}
					</label>
				))}
			</div>
			{!defaults ? (
				<p className="provider-line" role="status">
					<LoaderCircle className="spinning" />
					正在读取本机推荐值…
				</p>
			) : defaults === "failed" ? (
				<div className="provider-line">
					<p className="provider-warning" role="status">
						无法读取本机推荐值，仍可手动填写。
					</p>
					<button type="button" className="provider-action" onClick={() => setAttempt(n => n + 1)}>
						重试
					</button>
				</div>
			) : (
				<p>名称留空时显示模型 ID，Token 上限留空时继承推荐值。</p>
			)}
			<details>
				<summary>
					<ChevronRight />
					高级设置<span>输入类型 · 工具调用 · 推理</span>
				</summary>
				<div className="model-editor-advanced">
					<div className="model-editor-pair">
						<label>
							输入类型
							<select
								value={draft.manualInput ? "manual" : "auto"}
								onChange={e => change({ manualInput: e.target.value === "manual" })}
							>
								<option value="auto">{inputs?.length ? "继承（" + inputs.join("、") + "）" : "继承"}</option>
								<option value="manual">手动选择</option>
							</select>
						</label>
						{draft.manualInput && (
							<div className="model-editor-inputs" role="group" aria-label="手动选择输入类型">
								<label>
									<input type="checkbox" checked disabled />
									文本
								</label>
								<label>
									<input
										type="checkbox"
										checked={draft.image}
										onChange={e => change({ image: e.target.checked })}
									/>
									图片
								</label>
								<label>
									<input
										type="checkbox"
										checked={draft.audio}
										onChange={e => change({ audio: e.target.checked })}
									/>
									音频
								</label>
							</div>
						)}
					</div>
					<p>仅声明模型支持的输入类型，不会新增上传功能。</p>
					<div className="model-editor-pair">
						<label>
							原生工具调用
							<select
								value={String(draft.supportsTools ?? "auto")}
								onChange={e =>
									change({ supportsTools: e.target.value === "auto" ? undefined : e.target.value === "true" })
								}
							>
								<option value="auto">{automatic(inherited?.supportsTools)}</option>
								<option value="true">支持</option>
								<option value="false">不支持</option>
							</select>
						</label>
						<label>
							推理能力
							<select
								value={String(draft.reasoning ?? "auto")}
								onChange={e => {
									const next = e.target.value;
									change({
										reasoning: next === "auto" ? undefined : next === "custom" ? "custom" : next === "true",
									});
								}}
							>
								<option value="auto">{automatic(inherited?.reasoning)}</option>
								<option value="false">不支持</option>
								<option value="true">支持</option>
								<option value="custom" disabled={!levels.length || !modes.length}>
									自定义档位
								</option>
							</select>
						</label>
					</div>
					<p>原生工具调用仅声明模型能力，不会更改工具执行权限。</p>
					{custom && (
						<ThinkingFields draft={draft} levels={levels} modes={modes} change={change} problem={problem} />
					)}
				</div>
			</details>
			<div className="provider-line provider-actions">
				<p>应用后仅更新草稿，点击「保存供应商」统一生效。</p>
				<button type="button" onClick={onCancel}>
					取消
				</button>
				<button type="button" className="provider-save" disabled={!defaults} onClick={apply}>
					<Check />
					应用配置
				</button>
			</div>
		</form>
	);
}

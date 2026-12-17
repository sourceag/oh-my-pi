import { STANDARD_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import { withoutUnverifiedThinking } from "@oh-my-pi/pi-catalog/model-thinking";
import { isRecord } from "@oh-my-pi/pi-utils";
import { finalizeCustomModel } from "./custom-models";
import { supportedInputModalities } from "./models-config-schema-bundle";
import {
	MODEL_THINKING_MODES,
	type ProviderModelConfig,
	type ProviderModelDefaults,
	providerLimitConflict,
	validDisplayName,
	validEffortMapping,
} from "./provider-model-settings";
import { resolveProviderEndpointType } from "./provider-endpoint-type";

/** Safe, localized validation errors only. Never include untrusted field values. */
export class ProviderModelError extends Error {}

export function validModelId(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\s\p{Cc}]/u.test(value);
}

const modelFields = new Set<keyof ProviderModelConfig>([
	"id",
	"name",
	"contextWindow",
	"maxTokens",
	"input",
	"supportsTools",
	"reasoning",
	"thinking",
]);
const modeFields = new Set(["mode", "efforts", "defaultLevel", "effortMap"]);
const supportedInputs = new Set(supportedInputModalities());

function readThinking(value: unknown): NonNullable<ProviderModelConfig["thinking"]> {
	if (!isRecord(value) || Object.keys(value).some(k => !modeFields.has(k)))
		throw new ProviderModelError("推理设置包含不支持的字段。");
	const mode = MODEL_THINKING_MODES.find(m => m === value.mode);
	const { efforts, defaultLevel, effortMap } = value;
	if (!mode || !Array.isArray(efforts) || !efforts.length)
		throw new ProviderModelError("请选择推理控制方式和至少一个等级。");
	const ordered = STANDARD_EFFORTS.filter(level => efforts.includes(level));
	if (ordered.length !== efforts.length) throw new ProviderModelError("推理等级重复或不受支持。");
	const result: NonNullable<ProviderModelConfig["thinking"]> = { mode, efforts: ordered };
	if (defaultLevel !== undefined) {
		const selected = ordered.find(level => level === defaultLevel);
		if (!selected) throw new ProviderModelError("默认推理等级必须在已选等级中。");
		result.defaultLevel = selected;
	}
	if (effortMap !== undefined) {
		if (!isRecord(effortMap)) throw new ProviderModelError("请检查推理等级映射。");
		for (const [key, wire] of Object.entries(effortMap)) {
			const level = ordered.find(item => item === key);
			if (!level || typeof wire !== "string" || !validEffortMapping(wire))
				throw new ProviderModelError("请检查推理等级映射，只能映射已选择的等级。");
			(result.effortMap ??= {})[level] = wire;
		}
	}
	return result;
}

/** Reject unsupported fields instead of dropping a manually configured route or forwarding its headers. */
export function readProviderModel(value: unknown): ProviderModelConfig {
	if (
		!isRecord(value) ||
		!validModelId(value.id) ||
		Object.keys(value).some(field => !modelFields.has(field as keyof ProviderModelConfig))
	) {
		throw new ProviderModelError("模型 ID 无效或包含不支持的配置项。");
	}
	const model: ProviderModelConfig = { id: value.id };
	if (value.name !== undefined) {
		if (typeof value.name !== "string" || !value.name.trim() || !validDisplayName(value.name))
			throw new ProviderModelError("显示名称必须为 1 到 96 个字符，不能换行。");
		model.name = value.name.trim();
	}
	for (const field of ["contextWindow", "maxTokens"] as const) {
		const n = value[field];
		if (n === undefined) continue;
		if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0)
			throw new ProviderModelError("上下文窗口和最大输出必须为正整数。");
		model[field] = n;
	}
	if (providerLimitConflict(model)) throw new ProviderModelError("最大输出不能超过上下文窗口。");
	for (const field of ["reasoning", "supportsTools"] as const) {
		const enabled = value[field];
		if (enabled === undefined) continue;
		if (typeof enabled !== "boolean") throw new ProviderModelError("请检查推理和工具调用能力设置。");
		model[field] = enabled;
	}
	if (value.input !== undefined) {
		const input = value.input;
		if (
			!Array.isArray(input) ||
			!input.includes("text") ||
			new Set(input).size !== input.length ||
			input.some(format => !supportedInputs.has(format))
		)
			throw new ProviderModelError("输入类型需包含文本，且不应有重复或未知类型。");
		model.input = input;
	}
	if (value.thinking !== undefined) {
		if (model.reasoning !== true) throw new ProviderModelError("自定义推理档位需要启用推理。");
		model.thinking = readThinking(value.thinking);
	}
	return model;
}

export function providerModelDefaults(
	provider: string,
	api: string,
	baseUrl: string,
	id: string,
): ProviderModelDefaults {
	const resolved = withoutUnverifiedThinking(
		finalizeCustomModel(
			{ id, provider, api, baseUrl, providerType: resolveProviderEndpointType(provider, {}) },
			{ useDefaults: true },
		),
	);
	const model: ProviderModelConfig = {
		id,
		name: resolved.name,
		contextWindow: resolved.contextWindow ?? undefined,
		maxTokens: resolved.maxTokens ?? undefined,
		input: [...resolved.input],
		supportsTools: resolved.supportsTools,
		reasoning: resolved.reasoning,
	};
	const thinking = resolved.thinking;
	if (thinking) {
		const efforts = STANDARD_EFFORTS.filter(level => thinking.efforts.includes(level));
		const defaultLevel = efforts.find(level => level === thinking.defaultLevel);
		if (efforts.length) model.thinking = { mode: thinking.mode, efforts, defaultLevel };
	}
	return { model, modes: MODEL_THINKING_MODES, levels: STANDARD_EFFORTS };
}

import type { StandardEffort } from "@oh-my-pi/pi-catalog/effort";

/** Wire control modes accepted on a model's explicit thinking configuration. */
export const MODEL_THINKING_MODES = [
	"effort",
	"budget",
	"google-level",
	"anthropic-adaptive",
	"anthropic-budget-effort",
] as const;

type ThinkingControlMode = (typeof MODEL_THINKING_MODES)[number];

/** Only editable model metadata crosses the settings bridge. Routing and credentials stay on the provider. */
export interface ProviderModelConfig {
	id: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
	input?: ("text" | "image" | "audio")[];
	supportsTools?: boolean;
	reasoning?: boolean;
	thinking?: {
		mode: ThinkingControlMode;
		efforts: StandardEffort[];
		defaultLevel?: StandardEffort;
		effortMap?: Partial<Record<StandardEffort, string>>;
	};
}

/** Shared by the editor and the runtime, including drafts that override only one limit. */
export function providerLimitConflict(config: ProviderModelConfig, defaults?: ProviderModelConfig) {
	if (!config.contextWindow && !config.maxTokens) return;
	const context = config.contextWindow ?? defaults?.contextWindow;
	const output = config.maxTokens ?? defaults?.maxTokens;
	if (context && output && output > context) return { context, output };
}

export function validDisplayName(value: string) {
	return value.length <= 96 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function validEffortMapping(value: string) {
	return /^[a-zA-Z0-9_.-]{1,48}$/.test(value);
}

/** A read-only projection of runtime defaults, never written back as user overrides. */
export interface ProviderModelDefaults {
	model: ProviderModelConfig;
	modes: readonly ThinkingControlMode[];
	levels: readonly StandardEffort[];
}

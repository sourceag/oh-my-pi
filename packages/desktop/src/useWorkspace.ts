import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useRef, useState } from "react";
import type { Model, ModelSettings } from "./session";

export interface Workspace extends ModelSettings {
	error: string;
	locked: boolean;
	ready: boolean;
	connecting: boolean;
	disconnected: boolean;
	connectionId: number;
	connect: () => Promise<void>;
	disconnect: () => Promise<void>;
	refreshModelSettings: () => Promise<void>;
	changeModel: (next: Model) => Promise<void>;
	changeLevel: (level: string) => Promise<void>;
}
const offline: ModelSettings = { model: null, level: null, levels: [] };
export function useModelSettings(): Workspace {
	const generation = useRef(0);
	const [settings, setSettings] = useState<ModelSettings>(offline);
	const [connecting, setConnecting] = useState(false);
	const [choosing, setChoosing] = useState(false);
	const [error, setError] = useState("");
	const locked = connecting || choosing;
	const ready = !!settings.model && !locked;
	const connect = useCallback(async () => {
		if (!isTauri()) return;
		const id = ++generation.current;
		setConnecting(true);
		setError("");
		try {
			const next = await invoke<ModelSettings>("connect", { id });
			if (id === generation.current && next) setSettings(next);
		} catch (e) {
			if (id === generation.current) {
				setSettings(offline);
				setError(String(e));
			}
		} finally {
			if (id === generation.current) setConnecting(false);
		}
	}, []);
	async function disconnect() {
		if (!ready) return;
		const id = generation.current;
		setChoosing(true);
		try {
			await invoke("disconnect", { id });
			if (id === generation.current) {
				setSettings(offline);
				setError("");
			}
		} catch (e) {
			if (id === generation.current) setError(String(e));
		} finally {
			if (id === generation.current) setChoosing(false);
		}
	}
	async function refreshModelSettings() {
		if (!settings.model) return connect();
		const id = generation.current;
		setChoosing(true);
		try {
			const current = await invoke<ModelSettings>("model_state", { id });
			if (id === generation.current) {
				setSettings(current);
				setError("");
			}
		} catch {
			if (id === generation.current) setError("无法读取最新模型设置，请重新连接。");
		} finally {
			if (id === generation.current) setChoosing(false);
		}
	}
	async function changeSetting(command: "select_model" | "set_effort", params: Record<string, string>) {
		if (!ready) return;
		const id = generation.current;
		const previous = settings;
		if (command === "set_effort") setSettings({ ...settings, level: params.level });
		setChoosing(true);
		try {
			const next = await invoke<ModelSettings>(command, { id, ...params });
			if (id === generation.current) {
				setSettings(next);
				setError("");
			}
		} catch (e) {
			if (id === generation.current) {
				setSettings(previous);
				setError(String(e));
			}
		} finally {
			setChoosing(false);
		}
	}

	return {
		...settings,
		error,
		locked,
		ready,
		connecting,
		disconnected: !settings.model,
		connectionId: generation.current,
		connect,
		disconnect,
		refreshModelSettings,
		changeModel: next => changeSetting("select_model", { provider: next.provider, modelId: next.id }),
		changeLevel: level => changeSetting("set_effort", { level }),
	};
}

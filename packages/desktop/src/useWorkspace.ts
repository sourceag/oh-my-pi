import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import type { Model, ModelSettings, Project } from "./session";

export interface Workspace extends ModelSettings {
	error: string;
	locked: boolean;
	ready: boolean;
	active: boolean;
	disconnected: boolean;
	connectionId: number;
	connect: (project: Project, resume: boolean) => Promise<void>;
	refreshModelSettings: () => Promise<void>;
	changeModel: (next: Model) => Promise<void>;
	changeLevel: (level: string) => Promise<void>;
	failedProject: Project | null;
}

const offline: ModelSettings = { model: null, level: null, levels: [] };
export function useModelSettings(
	generation: React.RefObject<number>,
	ready: boolean,
	setChoosing: (value: boolean) => void,
	setError: (message: string) => void,
) {
	const [settings, setSettings] = useState<ModelSettings>(offline);
	async function refreshModelSettings() {
		const id = generation.current;
		if (!id) return;
		try {
			const current = await invoke<ModelSettings>("model_state", { id });
			if (id === generation.current) setSettings(current);
		} catch {
			if (id === generation.current) setError("无法读取当前模型设置，请重新打开项目。");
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
	return { settings, setSettings, refreshModelSettings, changeSetting };
}

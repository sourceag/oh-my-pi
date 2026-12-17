import { Brain, ChevronDown } from "lucide-react";
import type { Workspace } from "./useWorkspace";

export const levelLabels = new Map([
	["off", "关闭"],
	["auto", "自动"],
	["minimal", "最低"],
	["low", "低"],
	["medium", "中"],
	["high", "高"],
	["xhigh", "极高"],
	["max", "最高"],
	["persistent", "持续"],
]);

export function ReasoningLevel({ workspace: w }: { workspace: Workspace }) {
	if (!w.model || !w.levels.length || w.disconnected) return null;
	const current = w.level && w.levels.includes(w.level) ? w.level : "";
	const label = current ? (levelLabels.get(current) ?? current) : "推理";
	return (
		<label className="tool-button level-trigger" title={current ? "推理等级 · " + label : "选择推理等级"}>
			<Brain />
			<span>{label}</span>
			<ChevronDown />
			<select
				aria-label="推理等级"
				value={current}
				disabled={!w.ready}
				onChange={e => void w.changeLevel(e.currentTarget.value)}
			>
				{!current && (
					<option value="" disabled>
						选择推理等级
					</option>
				)}
				{w.levels.map(level => (
					<option key={level} value={level}>
						{levelLabels.get(level) ?? level}
					</option>
				))}
			</select>
		</label>
	);
}

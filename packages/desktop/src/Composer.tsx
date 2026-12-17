import { invoke } from "@tauri-apps/api/core";
import { Box, Check, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { Model } from "./session";
import type { Workspace } from "./useWorkspace";

export function Models({ workspace: w, close }: { workspace: Workspace; close: () => void }) {
	const [query, setQuery] = useState("");
	const [list, setList] = useState<Model[] | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let disposed = false;
		setFailed(false);
		setList(null);
		let timer = window.setTimeout(readPicker, query ? 160 : 0);
		async function readPicker() {
			try {
				const { picker, pending } = await invoke<{ picker: { rows: Model[] }; pending: boolean }>("models", {
					id: w.connectionId,
					query,
				});
				if (disposed) return;
				setList(pending && !picker.rows.length ? null : picker.rows);
				// Local choices are usable even while unrelated catalogs are loading.
				if (pending) timer = window.setTimeout(readPicker, 1000);
			} catch {
				if (!disposed) setFailed(true);
			}
		}
		return () => {
			disposed = true;
			window.clearTimeout(timer);
		};
	}, [query, w.connectionId]);
	return (
		<>
			<label className="search-field">
				<Search />
				<input placeholder="按名称或提供商搜索" value={query} onChange={e => setQuery(e.target.value)} autoFocus />
			</label>
			<div className="matches">
				{failed ? (
					<p className="no-match">无法加载模型，请检查运行时连接。</p>
				) : list === null ? (
					<p className="no-match">正在读取可用模型…</p>
				) : list.length === 0 ? (
					<p className="no-match">没有可用的匹配模型</p>
				) : (
					list.map(model => {
						const current = model.provider === w.model?.provider && model.id === w.model.id;
						return (
							<button
								key={model.provider + "/" + model.id}
								disabled={w.locked || model.overContext}
								onClick={() => {
									close();
									if (!current) void w.changeModel(model);
								}}
							>
								<Box />
								<span>
									{model.name}
									<small>
										{model.provider} / {model.id}
										{model.overContext ? " · 上下文已超出限制" : ""}
									</small>
								</span>
								{current && <Check />}
							</button>
						);
					})
				)}
			</div>
		</>
	);
}

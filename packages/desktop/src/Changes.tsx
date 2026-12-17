import { invoke } from "@tauri-apps/api/core";
import { FileDiff, RefreshCw, WrapText } from "lucide-react";
import { useEffect, useState } from "react";
import "./changes.css";

interface WorkspaceChanges {
	root: string;
	baseline: string;
	files: Array<{ path: string; status: string }>;
	diff?: string;
	notice?: string;
}

interface ChangesProps {
	connectionId: number;
	revision: number;
}

const kinds: Record<string, string> = { A: "新增", M: "修改", D: "删除", R: "重命名", C: "复制", T: "类型变更" };

function statusLabel(status: string) {
	if (status === "??") return "未跟踪";
	if (status === "D?") return "暂存删除 · 未跟踪";
	if (status.includes("U") || status === "AA" || status === "DD") return "冲突";
	const [index, work] = status;
	if (index !== " " && work !== " ") return "部分暂存";
	return (index === " " ? "未暂存" : "已暂存") + " · " + (kinds[status.trim()] ?? status);
}

function lineClass(line: string) {
	if (line.startsWith("@@")) return "hunk";
	if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("\\ ")) return "meta";
	if (line.startsWith("+")) return "add";
	if (line.startsWith("-")) return "remove";
	if (line && !line.startsWith(" ")) return "stage";
}

export function Changes(props: ChangesProps) {
	// A new connection must never display or request the previous project's selection.
	if (!props.connectionId) return <p className="changes-message">连接项目后可查看工作区变更。</p>;
	return <ChangeBrowser key={props.connectionId} {...props} />;
}

function ChangeBrowser({ connectionId, revision }: ChangesProps) {
	const [file, setFile] = useState<string | null>(null);
	const [refresh, setRefresh] = useState(0);
	const [wrap, setWrap] = useState(true);
	const [loading, setLoading] = useState(true);
	const [data, setData] = useState<WorkspaceChanges>();

	useEffect(() => {
		let current = true;
		setLoading(true);
		invoke<WorkspaceChanges>("workspace_changes", { id: connectionId, file }).then(
			result => {
				if (!current) return;
				setData(result);
				setLoading(false);
				if (file && !result.files.some(entry => entry.path === file)) setFile(null);
			},
			() => {
				if (!current) return;
				setData({ root: "", baseline: "", files: [], notice: "无法读取变更，请刷新后重试。" });
				setLoading(false);
			},
		);
		return () => {
			current = false;
		};
	}, [connectionId, revision, refresh, file]);

	return (
		<section className="changes" aria-label="工作区变更" aria-busy={loading}>
			<div className="changes-header">
				<div className="changes-toolbar">
					<FileDiff aria-hidden="true" />
					<strong title={data?.root}>工作区变更{data?.baseline && " · " + data.files.length}</strong>
					<button
						type="button"
						className="icon-button"
						title="刷新变更"
						aria-label="刷新变更"
						disabled={loading}
						onClick={() => setRefresh(v => v + 1)}
					>
						<RefreshCw className={loading ? "spinning" : undefined} />
					</button>
				</div>
				{data?.baseline && (
					<>
						<p className="changes-baseline">{data.baseline}</p>
						<p>包含你原有的改动，无法据此判断哪些由本轮 Agent 修改。</p>
					</>
				)}
			</div>
			{!loading && data?.notice && (
				<p className="changes-message changes-notice" role="status">
					{data.notice}
				</p>
			)}
			{loading && !data && (
				<p className="changes-message" role="status">
					正在读取变更…
				</p>
			)}
			{data && !data.files.length && !data.notice && <p className="changes-message">工作区没有未提交的变更。</p>}
			{!!data?.files.length && (
				<div className="changes-files" aria-label="变更文件">
					{data.files.map(entry => {
						const slash = entry.path.lastIndexOf("/");
						return (
							<button
								type="button"
								key={entry.path}
								title={entry.path}
								aria-pressed={file === entry.path}
								onClick={() => {
									setLoading(true);
									setFile(file === entry.path ? null : entry.path);
								}}
							>
								<span className="changes-name">
									<span>{entry.path.slice(slash + 1)}</span>
									{slash >= 0 && <span>{entry.path.slice(0, slash)}</span>}
								</span>
								<small>{statusLabel(entry.status)}</small>
							</button>
						);
					})}
				</div>
			)}
			{file && !!data?.files.length && (
				<>
					<div className="changes-toolbar changes-file">
						<strong title={file}>{file}</strong>
						<button
							type="button"
							className="icon-button"
							title="自动换行"
							aria-label="自动换行"
							aria-pressed={wrap}
							onClick={() => setWrap(v => !v)}
						>
							<WrapText />
						</button>
					</div>
					{loading ? (
						<p className="changes-message" role="status">
							正在读取差异…
						</p>
					) : (
						data.diff && (
							<pre
								key={file}
								className={wrap ? "changes-diff wrap" : "changes-diff"}
								tabIndex={0}
								aria-label={file + " 的差异"}
							>
								{data.diff.split("\n").map((line, i) => (
									<span key={i} className={lineClass(line)}>
										{line}
										{"\n"}
									</span>
								))}
							</pre>
						)
					)}
				</>
			)}
		</section>
	);
}

import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import { modelSettingsSection } from "./ModelSettings";
import { useModelSettings } from "./useWorkspace";
import "./base.css";

const Section = modelSettingsSection.view;
function App() {
	const workspace = useModelSettings();
	return (
		<main className="settings-scroll">
			<div className="settings-content">
				<header className="model-page-heading">
					<div>
						<span className="wordmark">tokenbuddy</span>
						<h1>{modelSettingsSection.label}</h1>
					</div>
					{isTauri() && (
						<button
							type="button"
							disabled={workspace.locked}
							onClick={() => void (workspace.disconnected ? workspace.connect() : workspace.disconnect())}
							title={workspace.disconnected ? "载入本机模型" : "结束临时会话后可以移除当前使用的模型"}
						>
							{workspace.connecting ? (
								<LoaderCircle className="spinning" />
							) : workspace.disconnected ? (
								<RefreshCw />
							) : (
								<Unplug />
							)}
							{workspace.connecting ? "正在连接…" : workspace.disconnected ? "连接会话" : "断开会话"}
						</button>
					)}
				</header>
				<Section workspace={workspace} />
			</div>
		</main>
	);
}
const dark = window.matchMedia("(prefers-color-scheme: dark)");
function syncTheme() {
	document.documentElement.dataset.theme = dark.matches ? "dark" : "light";
}
syncTheme();
dark.addEventListener("change", syncTheme);
createRoot(document.getElementById("root")!).render(<App />);

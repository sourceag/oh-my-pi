import { ChevronDown, Cpu } from "lucide-react";
import { useRef, useState } from "react";
import { Models } from "./Composer";
import { ReasoningLevel } from "./InputTools";
import { ProviderSettings } from "./ProviderSettings";
import type { Workspace } from "./useWorkspace";
import "./settings.css";

export const modelSettingsSection = {
	id: "models",
	group: "助手",
	label: "模型设置",
	icon: Cpu,
	view: ModelSettings,
	keywords:
		"凭据 密钥 配置 提供商 自定义供应商 添加供应商 服务地址 协议 网关 自动获取模型 模型 id 显示名称 别名 上下文 窗口 最大输出 输入类型 图片 音频 工具调用 推理 等级 档位 映射 model token context api key apikey base url baseurl provider openai anthropic google gemini",
} as const;

function ModelSettings({ workspace: w }: { workspace: Workspace }) {
	const trigger = useRef<HTMLButtonElement>(null);
	const [picking, setPicking] = useState(false);
	const connected = !!w.model && !w.disconnected;
	return (
		<>
			<section className="settings-group">
				<h2>当前会话</h2>
				{connected ? (
					<>
						<div className="setting-row">
							<span className="setting-copy">
								<strong>模型</strong>
								<small>{w.model?.provider}</small>
							</span>
							<button
								type="button"
								ref={trigger}
								className="model-choice"
								disabled={!w.ready}
								aria-expanded={picking}
								onClick={() => setPicking(v => !v)}
							>
								<Cpu />
								<span>{w.model?.name}</span>
								<ChevronDown />
							</button>
						</div>
						{picking && (
							<div
								className="settings-picker"
								onKeyDown={event => {
									if (event.key === "Escape" && !event.nativeEvent.isComposing) {
										event.preventDefault();
										setPicking(false);
										trigger.current?.focus();
									}
								}}
							>
								<Models workspace={w} close={() => setPicking(false)} />
							</div>
						)}
						{!!w.levels.length && (
							<div className="setting-row">
								<strong>推理等级</strong>
								<ReasoningLevel workspace={w} />
							</div>
						)}
						{w.active && <p className="settings-note">任务结束后可以切换模型和推理等级。</p>}
					</>
				) : (
					<p className="settings-note">打开项目并连接后，可以在这里为当前会话选择模型和推理等级。</p>
				)}
				{connected && w.error && (
					<p role="alert" className="settings-error">
						{w.error}
					</p>
				)}
			</section>
			<ProviderSettings
				workspace={w}
				onSaved={() => {
					setPicking(false);
					if (connected) void w.refreshModelSettings();
				}}
			/>
		</>
	);
}

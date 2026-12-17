use std::{io::Write, process::Stdio};

use agent_rpc::{
	GetModelPickerSnapshotCommand, GetModelPickerSnapshotResult, GetStateCommand,
	ReloadModelsCommand, SetModelCommand,
};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
	Desktop, blocking,
	runtime::{self, Result},
	workspace,
};

/// A session may not even start until its first model is configured. Use the
/// same executable and profile as launch(), without a project or a prompt.
pub fn provider_request(app: &AppHandle, request: &Value) -> Result<Value> {
	let input = serde_json::to_vec(request).map_err(|_| "供应商请求无效")?;
	if input.len() > 4 * 1024 * 1024 {
		return Err("供应商请求过大".into());
	}
	let mut child = runtime::command(app)?
		.args(["models", "--provider-request"])
		.current_dir(app.path().resource_dir().map_err(|_| "无法定位运行资源")?)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::null())
		.spawn()
		.map_err(|_| "无法启动供应商设置服务")?;
	// No credentials in argv, environment variables, RPC history or diagnostics.
	if child
		.stdin
		.take()
		.is_none_or(|mut pipe| pipe.write_all(&input).is_err())
	{
		let _ = child.kill();
		let _ = child.wait();
		return Err("无法提交供应商设置".into());
	}
	let output = child.wait_with_output().map_err(|_| "无法读取供应商设置")?;
	if !output.status.success() {
		return Err("供应商设置服务异常退出".into());
	}
	let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| "无法解析供应商设置")?;
	if let Some(error) = result["error"].as_str() {
		return Err(error.to_owned());
	}
	Ok(result)
}

#[tauri::command]
pub async fn provider_settings(app: AppHandle, request: Value) -> Result<Value> {
	blocking(move || {
		let action = request["action"].as_str().ok_or("供应商请求无效")?;
		match action {
			"list" | "discover" | "model_defaults" => {
				return provider_request(&app, &request);
			},
			"save" | "remove" => {},
			_ => return Err("未知供应商操作".into()),
		}
		let desktop = app.state::<Desktop>();
		let _switch = desktop
			.switching
			.try_lock()
			.map_err(|_| "请等待会话操作结束")?;
		let active = desktop
			.active
			.lock()
			.unwrap()
			.as_ref()
			.map(|c| c.client.clone());
		if let Some(client) = &active {
			let state = client
				.call(&GetStateCommand {})
				.map_err(|_| "无法确认当前会话状态，请重新连接后重试")?;
			if !state.is_settled {
				return Err("请等待当前任务结束后再修改供应商".into());
			}
			let name = request["name"].as_str().ok_or("请填写供应商名称")?.trim();
			if let Some(model) = state
				.model
				.filter(|m| m.provider == format!("custom-{name}"))
			{
				if action == "remove"
					|| !request["models"]
						.as_array()
						.is_some_and(|ids| ids.iter().any(|v| v == &model.id))
				{
					return Err("请先切换到其他模型，再移除当前使用的模型或供应商".into());
				}
			}
		}
		let mut result = provider_request(&app, &request)?;
		if let Some(client) = active {
			if client.call(&ReloadModelsCommand {}).is_err() {
				result["warning"] = json!("配置已保存，当前会话刷新失败，请重新打开项目。");
			}
		}
		Ok(result)
	})
	.await
}

#[tauri::command]
pub async fn models(
	app: AppHandle,
	id: u32,
	query: String,
) -> Result<GetModelPickerSnapshotResult> {
	blocking(move || {
		let (client, _) = app.state::<Desktop>().connection(id)?;
		client
			.call(&GetModelPickerSnapshotCommand { query: Some(query), limit: Some(80) })
			.map_err(|_| "无法读取可用模型".into())
	})
	.await
}

#[tauri::command]
pub async fn select_model(
	app: AppHandle,
	id: u32,
	provider: String,
	model_id: String,
) -> Result<Value> {
	blocking(move || {
		let desktop = app.state::<Desktop>();
		let _switch = desktop
			.switching
			.try_lock()
			.map_err(|_| "请等待会话操作结束")?;
		let (client, _) = desktop.connection(id)?;
		client
			.call(&SetModelCommand { provider, model_id, thinking_level: None, role: None })
			.map_err(|_| "无法切换模型，请检查模型配置和凭据")?;
		workspace::settings(&client)
	})
	.await
}

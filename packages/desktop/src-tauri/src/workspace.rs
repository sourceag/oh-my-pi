use std::sync::Arc;

use agent_rpc::{
	Client, ConfiguredThinkingLevel, GetModelPickerSnapshotCommand, GetStateCommand,
	SetThinkingLevelCommand,
};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
	Connection, Desktop, blocking, providers,
	runtime::{self, Result},
};

pub fn settings(client: &Client) -> Result<Value> {
	let state = client
		.call(&GetStateCommand {})
		.map_err(|_| "无法读取当前模型设置。")?;
	let m = state.model.ok_or("请先添加可用的模型。")?;
	Ok(json!({
		"model":{"provider":m.provider,"name":m.name,"id":m.id},
		"level":state.configured_thinking_level,"levels":state.thinking_levels.unwrap_or_default(),
	}))
}

fn open(app: &AppHandle, id: u32) -> Result<Value> {
	let state = app.state::<Desktop>();
	let _guard = state
		.switching
		.try_lock()
		.map_err(|_| "模型设置正在更新，请稍后重试。")?;
	let previous = state.active.lock().unwrap().take();
	drop(previous);
	let client = Arc::new(runtime::start(app)?);
	let result = settings(&client)?;
	*state.active.lock().unwrap() = Some(Connection { id, client });
	Ok(result)
}

// Triggered by the same WebView mount as a normal launch. This probe never
// sends a prompt.
fn smoke(app: &AppHandle, id: u32) -> Result<()> {
	let state = open(app, id)?;
	let client = app.state::<Desktop>().connection(id)?;
	let active = &state["model"];
	let query = active["id"].as_str().ok_or("缺少测试模型")?;
	let picker = client
		.call(&GetModelPickerSnapshotCommand { query: Some(query.into()), limit: Some(80) })
		.map_err(|_| "无法读取模型列表")?;
	if client.protocol_version() != 2
		|| !picker
			.picker
			.rows
			.iter()
			.any(|r| r.id == query && r.provider == active["provider"])
	{
		return Err("RPC 模型与当前会话不匹配".into());
	}
	let catalog = providers::provider_request(app, &json!({"action":"list"}))?;
	if !catalog["apis"].is_array() {
		return Err("无法读取供应商配置".into());
	}
	Ok(())
}

#[tauri::command]
pub async fn connect(app: AppHandle, id: u32) -> Result<Value> {
	blocking(move || {
		if std::env::args().any(|arg| arg == "--smoke-test") {
			let result = smoke(&app, id);
			match &result {
				Ok(()) => println!("tokenbuddy: WebView, provider settings and RPC v2 picker OK"),
				Err(err) => eprintln!("tokenbuddy: {err}"),
			}
			app.exit(if result.is_ok() { 0 } else { 1 });
			return Ok(Value::Null);
		}
		open(&app, id)
	})
	.await
}

// Closing the temporary session also makes the last provider removable.
#[tauri::command]
pub async fn disconnect(app: AppHandle, id: u32) -> Result<()> {
	blocking(move || {
		let state = app.state::<Desktop>();
		let _guard = state
			.switching
			.try_lock()
			.map_err(|_| "模型设置正在更新，请稍后重试。")?;
		let previous = state.active.lock().unwrap().take_if(|c| c.id == id);
		if previous.is_none() {
			return Err("此模型会话已经结束。".into());
		}
		drop(previous);
		Ok(())
	})
	.await
}

#[tauri::command]
pub async fn model_state(app: AppHandle, id: u32) -> Result<Value> {
	blocking(move || {
		let client = app.state::<Desktop>().connection(id)?;
		settings(&client)
	})
	.await
}

#[tauri::command]
pub async fn set_effort(app: AppHandle, id: u32, level: ConfiguredThinkingLevel) -> Result<Value> {
	blocking(move || {
		let desktop = app.state::<Desktop>();
		let _guard = desktop
			.switching
			.try_lock()
			.map_err(|_| "请等待模型设置更新完成")?;
		let client = desktop.connection(id)?;
		let state = client
			.call(&GetStateCommand {})
			.map_err(|_| "无法读取当前模型")?;
		if !state.thinking_levels.unwrap_or_default().contains(&level) {
			return Err("当前模型不支持此推理等级".into());
		}
		client
			.call(&SetThinkingLevelCommand { level })
			.map_err(|_| "无法切换推理等级")?;
		settings(&client)
	})
	.await
}

use std::sync::Arc;

use agent_rpc::{
	Client, ConfiguredThinkingLevel, GetStateCommand, ImageContent, ListSessionsCommand, LitImage,
	MessagesPage, ProjectFilesCommand, ProjectSession, PromptCommand, SetThinkingLevelCommand,
	UpdateSessionCommand, WorkspaceChangesCommand, WorkspaceChangesResult,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
	Desktop, blocking,
	runtime::{self, Result},
};

async fn with_client<T: Send + 'static>(
	app: AppHandle,
	id: u32,
	operation: impl FnOnce(Arc<Client>) -> Result<T> + Send + 'static,
) -> Result<T> {
	blocking(move || {
		let (client, _) = app.state::<Desktop>().connection(id)?;
		operation(client)
	})
	.await
}

#[tauri::command]
pub async fn list_sessions(app: AppHandle, id: u32) -> Result<Vec<ProjectSession>> {
	with_client(app, id, |client| {
		client
			.call(&ListSessionsCommand {})
			.map_err(|_| "无法读取会话列表".into())
	})
	.await
}

#[tauri::command]
pub async fn update_session(
	app: AppHandle,
	id: u32,
	session_id: String,
	title: Option<String>,
	pinned: Option<bool>,
) -> Result<Vec<ProjectSession>> {
	with_client(app, id, move |client| {
		client
			.call(&UpdateSessionCommand { session_id, title, pinned })
			.map_err(|_| "无法修改此会话，请检查名称或会话占用状态")?;
		client
			.call(&ListSessionsCommand {})
			.map_err(|_| "会话已更新，请刷新列表".into())
	})
	.await
}

#[tauri::command]
pub async fn older_messages(app: AppHandle, id: u32, cursor: String) -> Result<MessagesPage> {
	with_client(app, id, move |client| runtime::history(&client, Some(cursor))).await
}

#[tauri::command]
pub async fn project_files(app: AppHandle, id: u32, query: String) -> Result<Vec<String>> {
	with_client(app, id, move |client| {
		client
			.call(&ProjectFilesCommand { query })
			.map_err(|_| "无法搜索项目文件".into())
	})
	.await
}

#[tauri::command]
pub async fn workspace_changes(
	app: AppHandle,
	id: u32,
	file: Option<String>,
) -> Result<WorkspaceChangesResult> {
	with_client(app, id, move |client| {
		client
			.call(&WorkspaceChangesCommand { file })
			.map_err(|_| "暂时无法读取工作区变更，请刷新后重试".into())
	})
	.await
}

pub fn settings(client: &Client) -> Result<Value> {
	let state = client
		.call(&GetStateCommand {})
		.map_err(|_| "无法查询模型状态")?;
	Ok(runtime::model_settings(&state))
}

#[tauri::command]
pub async fn model_state(app: AppHandle, id: u32) -> Result<Value> {
	with_client(app, id, |client| settings(&client)).await
}

#[tauri::command]
pub async fn set_effort(app: AppHandle, id: u32, level: ConfiguredThinkingLevel) -> Result<Value> {
	with_client(app, id, move |client| {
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
	name:      String,
	mime_type: String,
	data:      String,
}

pub fn submission(mut message: String, attachments: Vec<Attachment>) -> Result<PromptCommand> {
	if !attachments.is_empty() && message.trim_start().starts_with('/') {
		return Err("请将附件与斜杠命令分开发送".into());
	}
	if attachments.len() > 6
		|| attachments
			.iter()
			.map(|item| item.data.len())
			.sum::<usize>()
			> 4 * 1024 * 1024
	{
		return Err("附件超出数量或大小上限".into());
	}
	let mut images = Vec::new();
	let mut files = Vec::new();
	let mut bytes = 0;
	for item in attachments {
		if item.name.len() > 1024 {
			return Err("附件名称过长".into());
		}
		if item.mime_type.starts_with("image/") {
			if !matches!(
				item.mime_type.as_str(),
				"image/png" | "image/jpeg" | "image/gif" | "image/webp"
			) || item.data.is_empty()
			{
				return Err("图片格式不受支持".into());
			}
			images.push(ImageContent {
				r#type: Some(LitImage),
				data: Some(item.data),
				mime_type: Some(item.mime_type),
				..Default::default()
			});
		} else {
			bytes += item.data.len();
			if bytes > 128 * 1024 || item.data.contains('\0') {
				return Err("请使用总计不超过 128 KiB 的纯文本文件".into());
			}
			files.push(json!({"name":item.name,"text":item.data}));
		}
	}
	if !files.is_empty() {
		// Attach user data as JSON. Escape @ inside that data only so file
		// content never triggers the runtime's automatic file-mention resolver.
		let data = json!({"attachments":files,"format":"text-files/v1"})
			.to_string()
			.replace('@', "\\u0040");
		if !message.is_empty() {
			message.push_str("\n\n");
		}
		message.push_str(&data);
	}
	if message.trim().is_empty() && images.is_empty() {
		return Err("请输入消息或添加附件".into());
	}
	Ok(PromptCommand {
		message,
		images: (!images.is_empty()).then_some(images),
		streaming_behavior: None,
	})
}

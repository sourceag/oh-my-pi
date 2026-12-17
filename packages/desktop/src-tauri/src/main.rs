#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod providers;
mod runtime;
mod workspace;

use std::{
	path::PathBuf,
	sync::{Arc, Mutex},
	thread,
};

use agent_rpc::{
	AbortCommand, Client, Event, ExtensionUiResponse, GetModelPickerCommand, GetStateCommand,
	ReloadModelsCommand, RpcInbound,
};
use runtime::{Project, Result};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

struct Connection {
	id:     u32,
	client: Arc<Client>,
	path:   PathBuf,
}

#[derive(Default)]
struct Desktop {
	switching: Mutex<()>,
	selected:  Mutex<Option<Project>>,
	active:    Mutex<Option<Connection>>,
}

impl Desktop {
	fn connection(&self, id: u32) -> Result<(Arc<Client>, PathBuf)> {
		self
			.active
			.lock()
			.unwrap()
			.as_ref()
			.filter(|c| c.id == id)
			.map(|c| (c.client.clone(), c.path.clone()))
			.ok_or_else(|| "连接已失效，请重新打开项目".into())
	}
}

// No synchronous process or dialog waits on the WebView thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
	tauri::async_runtime::spawn_blocking(f)
		.await
		.map_err(|_| "后台任务异常退出")?
}

#[tauri::command]
async fn startup(app: AppHandle) -> Result<Vec<Project>> {
	blocking(move || {
		// Invoked by the mounted React view. The probe never submits a model
		// request.
		if std::env::args().any(|arg| arg == "--smoke-test") {
			let check = smoke_test(&app);
			match &check {
				Ok(version) => {
					println!("tokenbuddy: webview mounted, RPC v{version}, get_state OK, runtime closed")
				},
				Err(error) => eprintln!("tokenbuddy: {error}"),
			}
			app.exit(if check.is_ok() { 0 } else { 1 });
			return Ok(Vec::new());
		}
		runtime::recent(&app)
	})
	.await
}

fn smoke_test(app: &AppHandle) -> Result<u32> {
	let cwd = std::env::current_dir().map_err(|_| "无效测试目录")?;
	let (client, _events) = runtime::launch(app, &cwd, true)?;
	let state = runtime::initialize(&client, &Project { path: cwd, session: None })?;
	let version = client.protocol_version();
	if state["session"].as_str().is_none_or(str::is_empty)
		|| !state["messages"].is_array()
		|| version != 2
	{
		return Err("会话握手异常".into());
	}
	let catalog = providers::provider_request(app, &json!({"action":"list"}))?;
	if !catalog["apis"]
		.as_array()
		.is_some_and(|apis| apis.iter().any(|api| api == "openai-completions"))
	{
		return Err("无法读取运行时支持的对话协议".into());
	}
	client
		.call(&ReloadModelsCommand {})
		.map_err(|_| "无法刷新供应商配置")?;
	let active = &state["settings"]["model"];
	let query = active["id"].as_str().ok_or("测试会话未加载模型")?;
	let choices = client
		.call(&GetModelPickerCommand { query: Some(query.to_owned()), limit: Some(80) })
		.map_err(|_| "无法读取模型列表")?;
	if !choices
		.rows
		.iter()
		.any(|row| row.id == query && row.provider == active["provider"])
	{
		return Err("模型列表中没有当前会话模型".into());
	}
	client.close().map_err(|_| "无法关闭运行时")?;
	Ok(version)
}

#[tauri::command]
async fn recents(app: AppHandle) -> Result<Vec<Project>> {
	blocking(move || runtime::recent(&app)).await
}

#[tauri::command]
async fn choose_project(app: AppHandle, recent_path: Option<PathBuf>) -> Result<Option<Project>> {
	blocking(move || {
		let saved = runtime::recent(&app)?;
		let path = if let Some(recent) = recent_path {
			saved
				.iter()
				.find(|p| p.path == recent)
				.ok_or("该项目不在最近列表中，请重新选择目录")?
				.path
				.clone()
		} else {
			let Some(folder) = app
				.dialog()
				.file()
				.set_title("选择工作目录")
				.blocking_pick_folder()
			else {
				return Ok(None);
			};
			folder.into_path().map_err(|_| "需要本地文件夹")?
		};
		let path = path.canonicalize().map_err(|_| "目录已失效，请重新选择")?;
		if !path.is_dir() {
			return Err("请选择文件夹".into());
		}
		let accepted = app
			.dialog()
			.message(format!(
				"{}\n\n打开后，助手可读取项目文件和项目指令。写入和执行操作遵循工具审批策略。\
				 仅打开你信任的目录。",
				path.display()
			))
			.title("信任这个项目吗？")
			.buttons(MessageDialogButtons::OkCancelCustom("信任并打开".into(), "取消".into()))
			.blocking_show();
		if !accepted {
			return Ok(None);
		}
		let session = saved
			.into_iter()
			.find(|p| p.path == path)
			.and_then(|p| p.session);
		let project = Project { path, session };
		*app.state::<Desktop>().selected.lock().unwrap() = Some(project.clone());
		Ok(Some(project))
	})
	.await
}

#[tauri::command]
async fn connect(
	app: AppHandle,
	id: u32,
	project_path: PathBuf,
	session_id: Option<String>,
	events: Channel<Value>,
) -> Result<Value> {
	blocking(move || {
		let desktop = app.state::<Desktop>();
		let _switch = desktop.switching.try_lock().map_err(|_| "正在切换会话")?;
		let selected = desktop
			.selected
			.lock()
			.unwrap()
			.as_ref()
			.is_some_and(|p| p.path == project_path);
		let current = desktop
			.active
			.lock()
			.unwrap()
			.as_ref()
			.is_some_and(|c| c.path == project_path);
		if !selected && !current {
			return Err("请先选择并信任项目".into());
		}
		let project = Project { path: project_path, session: session_id };
		if project.path.canonicalize().ok().as_ref() != Some(&project.path) {
			return Err("目录已改变，请重新选择".into());
		}
		let previous = desktop
			.active
			.lock()
			.unwrap()
			.as_ref()
			.map(|c| c.client.clone());
		if let Some(client) = previous
			&& client
				.call(&GetStateCommand {})
				.is_ok_and(|s| !s.is_settled)
		{
			return Err("当前会话仍有任务，请等待结束再切换".into());
		}
		// Keep the current connection usable if the candidate is locked or its
		// model cannot be restored.
		let (client, rx) = runtime::launch(&app, &project.path, false)?;
		let client = Arc::new(client);
		// Consume dialogs immediately, including ones that may hold up
		// initialization.
		thread::spawn(move || {
			for event in rx {
				let frame = match event {
					Event::Notification(frame) => match serde_json::to_value(frame) {
						Ok(v) => v,
						Err(_) => continue,
					},
					Event::Undecodable { raw, .. } => raw,
					Event::UnmatchedResponse(_) => continue,
				};
				if matches!(
					frame["type"].as_str(),
					Some(
						"message_start"
							| "message_update"
							| "message_end"
							| "tool_execution_start"
							| "tool_execution_update"
							| "tool_execution_end"
							| "extension_ui_request"
							| "prompt_result"
							| "agent_start"
							| "session_settled"
							| "command_output"
							| "session_info_update"
							| "available_commands_update"
					)
				) && events.send(frame).is_err()
				{
					break;
				}
			}
			let _ = events.send(json!({"type":"disconnected"}));
		});
		let initialized = runtime::initialize(&client, &project)?;
		runtime::remember(&app, &project)?;
		let previous = desktop.active.lock().unwrap().replace(Connection {
			id,
			client,
			path: project.path.clone(),
		});
		*desktop.selected.lock().unwrap() = Some(project);
		drop(previous);
		Ok(initialized)
	})
	.await
}

#[tauri::command]
async fn submit(
	app: AppHandle,
	id: u32,
	message: String,
	attachments: Vec<workspace::Attachment>,
) -> Result<bool> {
	blocking(move || {
		let desktop = app.state::<Desktop>();
		let _switch = desktop.switching.try_lock().map_err(|_| "正在切换会话")?;
		let (client, path) = desktop.connection(id)?;
		let ack = client
			.call(&workspace::submission(message, attachments)?)
			.map_err(|_| "提交失败，请检查模型和凭据。重试前请核对工作区。")?;
		if ack.agent_invoked == Some(false) {
			return Ok(false);
		}
		if let Ok(state) = client.call(&GetStateCommand {})
			&& desktop.connection(id).is_ok()
		{
			let project = Project { path, session: Some(state.session_id) };
			// A persistence failure must not make an admitted prompt look
			// unsent.
			if let Err(error) = runtime::remember(&app, &project) {
				app.dialog()
					.message(error)
					.title("无法记录最近会话")
					.show(|_| {});
			}
			*desktop.selected.lock().unwrap() = Some(project);
		}
		Ok(true)
	})
	.await
}

#[tauri::command]
async fn stop(app: AppHandle, id: u32) -> Result<()> {
	blocking(move || {
		let (client, _) = app.state::<Desktop>().connection(id)?;
		client
			.call(&AbortCommand {})
			.map_err(|_| "中止请求失败".to_owned())?;
		Ok(())
	})
	.await
}

#[tauri::command]
fn answer(state: tauri::State<'_, Desktop>, id: u32, response: ExtensionUiResponse) -> Result<()> {
	let (client, _) = state.connection(id)?;
	client
		.send(&RpcInbound::ExtensionUiResponse(response))
		.map_err(|_| "此请求已失效".into())
}

fn main() {
	tauri::Builder::default()
		.manage(Desktop::default())
		.plugin(tauri_plugin_dialog::init())
		.invoke_handler(tauri::generate_handler![
			startup,
			providers::provider_settings,
			recents,
			choose_project,
			connect,
			submit,
			providers::models,
			providers::select_model,
			workspace::project_files,
			workspace::workspace_changes,
			workspace::list_sessions,
			workspace::update_session,
			workspace::older_messages,
			workspace::model_state,
			workspace::set_effort,
			stop,
			answer
		])
		.build(tauri::generate_context!())
		.expect("tokenbuddy failed to start")
		.run(|app, event| {
			if let tauri::RunEvent::Exit = event {
				let connection = app.state::<Desktop>().active.lock().unwrap().take();
				drop(connection);
			}
		});
}

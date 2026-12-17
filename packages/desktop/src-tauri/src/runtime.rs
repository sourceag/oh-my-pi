use std::{
	fs,
	path::{Path, PathBuf},
	process::{Command, Stdio},
	sync::mpsc::Receiver,
	time::Duration,
};

use agent_rpc::{
	Client, ClientOptions, Event, GetAvailableCommandsCommand, GetHistoryPageCommand,
	GetSessionLeaseCommand, GetStateCommand, ListSessionsCommand, MessagesPage, SessionState,
	SwitchSessionCommand,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

pub type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize, Clone)]
pub struct Project {
	pub path:    PathBuf,
	pub session: Option<String>,
}

fn recent_path(app: &AppHandle) -> Result<PathBuf> {
	app.path()
		.app_local_data_dir()
		.map(|dir| dir.join("recent.json"))
		.map_err(|_| "无法定位应用数据目录".into())
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RecentFile {
	List(Vec<Project>),
	Legacy(Project),
}

pub fn recent(app: &AppHandle) -> Result<Vec<Project>> {
	match fs::read(recent_path(app)?) {
		Ok(bytes) => serde_json::from_slice::<RecentFile>(&bytes)
			.map(|saved| match saved {
				RecentFile::List(list) => list,
				RecentFile::Legacy(project) => vec![project],
			})
			.map_err(|_| "最近项目记录无法读取，请检查应用数据目录中的 recent.json".into()),
		Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
		Err(_) => Err("无法读取上次的项目记录".into()),
	}
}

pub fn remember(app: &AppHandle, project: &Project) -> Result<()> {
	let path = recent_path(app)?;
	let tmp = path.with_extension("tmp");
	let mut projects = recent(app)?;
	let mut entry = project.clone();
	if let Some(index) = projects.iter().position(|item| item.path == entry.path) {
		let previous = projects.remove(index);
		// A blank draft must not displace the last saved conversation.
		if entry.session.is_none() {
			entry.session = previous.session;
		}
	}
	projects.insert(0, entry);
	projects.truncate(12);
	let bytes = serde_json::to_vec(&projects).map_err(|_| "无法记录项目路径")?;
	fs::create_dir_all(path.parent().unwrap())
		.and_then(|_| fs::write(&tmp, bytes))
		.and_then(|_| fs::rename(tmp, path))
		.map_err(|_| "无法保存项目记录".into())
}

/// Always use the packaged binary in a release, including for credential
/// operations.
pub fn command(app: &AppHandle) -> Result<Command> {
	let dir = app.path().resource_dir().map_err(|_| "无法定位运行资源")?;
	#[cfg(not(debug_assertions))]
	let mut cmd = Command::new(dir.join("tokenbuddy-runtime"));
	#[cfg(debug_assertions)]
	let mut cmd = {
		let entry =
			std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../coding-agent/src/cli.ts");
		let mut dev = Command::new("bun");
		dev.arg(entry);
		dev
	};
	cmd.current_dir(dir).stderr(Stdio::null());
	Ok(cmd)
}

pub fn launch(app: &AppHandle, dir: &Path, smoke: bool) -> Result<(Client, Receiver<Event>)> {
	if !dir.is_dir() {
		return Err("所选目录已失效，请重新选择".into());
	}
	let mut process = command(app)?;
	process
		.current_dir(dir)
		.env("PI_NEUTRAL_PROMPTS", "1")
		.args([
			"--mode",
			"rpc-ui",
			"--approval-mode",
			"always-ask",
			"--offline",
			"--no-tools",
			"--tools",
			"read,grep,edit,write,bash,ask",
		]);
	if smoke {
		process.args(["--no-session", "--no-skills"]);
	}
	Client::spawn(process, ClientOptions {
		ready_timeout: Duration::from_secs(45),
		..Default::default()
	})
	.map_err(|err| {
		match err {
			agent_rpc::Error::Timeout { .. } => {
				"连接超时。请确认已配置可用模型，并检查网络和本地运行环境。"
			},
			agent_rpc::Error::Closed => "运行时在连接前退出。请先配置可用的模型和访问凭据，然后重试。",
			agent_rpc::Error::Io(_) => "无法启动运行时，请检查可执行文件和目录权限",
			_ => "运行时握手失败，请检查本机依赖和版本",
		}
		.into()
	})
}

pub fn initialize(client: &Client, project: &Project) -> Result<Value> {
	if let Some(id) = &project.session {
		let lease = client
			.call(&GetSessionLeaseCommand { session_ids: vec![id.clone()] })
			.map_err(|_| "无法检查会话占用状态")?;
		if !lease.held.is_empty() || !lease.unknown.is_empty() {
			return Err("会话正在使用或占用状态未知。请稍后重试，或新建会话。".into());
		}
		let result = client
			.call(&SwitchSessionCommand {
				session_id: Some(id.clone()),
				project_only: Some(true),
				..Default::default()
			})
			.map_err(|_| "无法恢复当前项目的会话。请检查文件、原模型和凭据，或新建会话。")?;
		if result.cancelled {
			return Err("已取消恢复会话".into());
		}
	}
	let state = client
		.call(&GetStateCommand {})
		.map_err(|_| "无法读取会话状态")?;
	if project
		.session
		.as_ref()
		.is_some_and(|id| id != &state.session_id)
	{
		return Err("会话身份不匹配，请重新选择".into());
	}
	let page = history(client, None)?;
	let commands = client
		.call(&GetAvailableCommandsCommand {})
		.map_err(|_| "无法获取常用命令")?;
	let sessions = client
		.call(&ListSessionsCommand {})
		.map_err(|_| "无法读取项目会话列表")?;
	Ok(json!({
		 "session":state.session_id,"title":state.session_name,"settings":model_settings(&state),
		 "settled":state.is_settled, "protocol":client.protocol_version(),
		 "messages":page.messages,"totalMessages":page.total_messages,"nextCursor":page.next_cursor,
		 "sessions":sessions,"commands":commands
	}))
}

pub fn model_settings(state: &SessionState) -> Value {
	json!({
		 "model":state.model.as_ref().map(|m| json!({"provider":m.provider,"name":m.name,"id":m.id})),
		 "level":state.configured_thinking_level, "levels":state.thinking_levels.as_deref().unwrap_or_default()
	})
}

pub fn history(client: &Client, cursor: Option<String>) -> Result<MessagesPage> {
	client
		.call(&GetHistoryPageCommand { cursor, limit: Some(60) })
		.map_err(|_| "历史记录已变化，请重新打开会话".into())
}

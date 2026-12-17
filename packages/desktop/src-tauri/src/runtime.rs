use std::{
	process::{Command, Stdio},
	thread,
	time::Duration,
};

use agent_rpc::{Client, ClientOptions};
use tauri::{AppHandle, Manager};

pub type Result<T> = std::result::Result<T, String>;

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

/// The model picker owns an ephemeral session. No project history or tools are
/// needed.
pub fn start(app: &AppHandle) -> Result<Client> {
	let mut process = command(app)?;
	process.args([
		"--mode",
		"rpc",
		"--offline",
		"--no-session",
		"--no-tools",
		"--no-context-files",
		"--no-rules",
		"--no-skills",
		"--no-extensions",
		"--no-title",
	]);
	let (client, events) = Client::spawn(process, ClientOptions {
		ready_timeout: Duration::from_secs(40),
		..Default::default()
	})
	.map_err(|err| match err {
		agent_rpc::Error::Timeout { .. } => "模型会话连接超时，请重试。",
		agent_rpc::Error::Io(_) => "无法启动本机运行时，请检查应用资源。",
		_ => "未连接模型会话。请先配置可用模型和凭据，再重新连接。",
	})?;
	// Only RPC responses are consumed here. Drain notifications until the client
	// closes.
	thread::spawn(move || for _ in events {});
	Ok(client)
}

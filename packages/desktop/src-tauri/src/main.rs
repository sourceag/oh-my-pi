#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod providers;
mod runtime;
mod workspace;

use std::sync::{Arc, Mutex};

use agent_rpc::Client;
use runtime::Result;
use tauri::Manager;

struct Connection {
	id:     u32,
	client: Arc<Client>,
}

#[derive(Default)]
struct Desktop {
	switching: Mutex<()>,
	active:    Mutex<Option<Connection>>,
}

impl Desktop {
	fn connection(&self, id: u32) -> Result<Arc<Client>> {
		self
			.active
			.lock()
			.unwrap()
			.as_ref()
			.filter(|c| c.id == id)
			.map(|c| c.client.clone())
			.ok_or_else(|| "模型会话已断开，请重新连接。".into())
	}
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
	tauri::async_runtime::spawn_blocking(f)
		.await
		.map_err(|_| "后台任务异常退出")?
}

fn main() {
	tauri::Builder::default()
		.manage(Desktop::default())
		.invoke_handler(tauri::generate_handler![
			workspace::connect,
			workspace::disconnect,
			workspace::model_state,
			workspace::set_effort,
			providers::provider_settings,
			providers::models,
			providers::select_model,
		])
		.build(tauri::generate_context!())
		.expect("无法启动模型设置")
		.run(|app, event| {
			if let tauri::RunEvent::Exit = event {
				let active = app.state::<Desktop>().active.lock().unwrap().take();
				drop(active);
			}
		});
}

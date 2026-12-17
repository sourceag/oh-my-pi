# 桌面端 RPC 接入

桌面端通过 `connect` 和 `disconnect` 管理独立的临时 RPC 会话。模型操作通过 `get_state`、`get_model_picker_snapshot`、`set_model` 和 `set_thinking_level` 接入。打开模型列表时立即显示本地可用的模型。若 `pending` 为真，选择器在打开期间会继续刷新，直到后台发现结束。

自定义供应商由 `provider_settings` 原生命令调用同一运行时的 `models --provider-request`。请求经标准输入传递，独立于项目和会话，支持 `list`、`discover`、`model_defaults`、`save`、`remove`。已保存的密钥不会返回给前端。表单只在点击“自动获取模型”时查询列表，使用运行时的协议适配和本地模型目录。会话启动时的后台发现、端点探测和实际推理仍遵循运行时原有规则。修改配置前先检查会话空闲状态，并禁止移除正在使用的模型。保存后发送 `reload_models` 重新读取凭据和目录。若同一模型的元数据变化，会话会刷新其有效参数和推理等级。前端通过 `model_state` 读取最新状态。

`model_defaults` 根据协议、供应商名称、地址和模型 ID 在本机解析默认配置，不需要 API Key。`models` 仍为已选模型 ID 数组。可选的 `modelConfigs` 携带逐模型设置，未提供的模型保留先前配置，只提供 `{ id }` 表示恢复默认。模型条目不允许改写请求地址、凭据、请求头或路由。

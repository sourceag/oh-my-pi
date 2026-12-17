# 桌面端 RPC 接入

[桌面端概览](./README.md) · [架构与进程管理](./architecture.md) · [开发计划与验收](./roadmap.md)

本文说明桌面端如何使用现有 [OMP RPC 协议](../rpc.md)。命令和事件的完整定义见 [rpc-types.ts](../../packages/coding-agent/src/modes/rpc/rpc-types.ts)。工作台使用的项目、会话、历史和模型接口见下文。

## 启动与握手

用户确认信任项目后，[原生端](../../packages/desktop/src-tauri/src/runtime.rs) 以该项目为工作目录，使用以下参数启动随包运行时。

```sh
PI_NEUTRAL_PROMPTS=1 tokenbuddy-runtime --mode rpc-ui --approval-mode always-ask --offline --no-tools --tools read,grep,edit,write,bash,ask
```

这是 Agent 后端的启动命令。它等待标准输入中的 JSON 消息，直接运行不会打开桌面窗口。

- `rpc-ui` 允许工具发出交互请求。例如 `ask` 工具会发送完整的 HTML 表单。不要添加 `--no-ui`，该参数会关闭扩展界面，需要审批的操作将无法弹出授权请求。
- 桌面端使用 `always-ask`。按通常的权限分级，读取自动通过，写入和执行需要询问。实际决定仍由 OMP 结合工具策略和已有授权作出。详情见[审批模式](../approval-mode.md)。
- Rust SDK 的 [LaunchOptions::process()](../../sdk/rust/omp-rpc/src/launch.rs) 当前固定生成 `--mode rpc`。桌面端显式构造带有上述参数的进程命令，传给 [Client::spawn](../../sdk/rust/omp-rpc/src/client.rs)。避免重复传入两个 `--mode`。

标准输入和输出采用 JSONL，每行一个 JSON 对象。SDK 收到 `ready` 后会在服务端支持时协商协议 v2，并处理大消息分片。`ready` 之后扩展仍可能在启动。取得事件接收器就开始处理弹窗，再等待 `get_state` 等初始化请求，避免扩展与窗口互相等待。

## 从发送到完成

以下是一次提交及其关键结果的示例，省略了中间的流式事件。请求由桌面端发出。

```json
{ "id": "req_1", "type": "prompt", "message": "检查当前项目的测试入口" }
```

OMP 可能先完成本轮回复，稍后才结束后台工作。下列两行分别表示这两个时刻。

```jsonl
{ "type": "prompt_result", "id": "req_1", "agentInvoked": true, "status": "completed", "sessionSettled": false }
{ "type": "session_settled" }
```

| 协议消息 | 桌面端应如何处理 |
| --- | --- |
| `response` | 按请求 `id` 匹配。失败时保留可编辑的输入并显示原因。成功通常只表示请求已受理 |
| `message_start`、`message_update`、`message_end` | 按连接和 `messageId` 更新同一条消息。收到完整快照时替换旧内容，避免重复追加 |
| `tool_execution_start`、`tool_execution_update`、`tool_execution_end` | 按 `toolCallId` 更新对应卡片。并行调用同名工具时分别显示结果 |
| `extension_ui_request` | 显示对应的提问或审批，允许用户在当前任务运行期间回答 |
| `prompt_result` | 根据 `status` 区分完成、中止和出错。`sessionSettled` 为假时保持连接，继续接收事件 |
| `session_settled` | 结合当前是否有新请求判断能否切换或回收进程。重新连接时可查询 `get_state.isSettled` |

两个容易误判的情况见[请求完成语义](../rpc.md#prompt-payload)。

- 同步执行完毕的内置斜杠命令可能在成功响应中返回 `data.agentInvoked: false`。这类命令不会再发 `prompt_result`，界面应结束等待。
- `agent_end.messages` 在消息过大时可能省略已发送的内容。保留 `message_end` 确认过的消息，不能用结束事件覆盖整段对话。

用户点击停止时发送 `abort`，显示“正在停止”。收到中止结果后更新本次请求，再根据会话状态判断是否仍有后台工作。等待超时或连接中断时，执行结果可能未知，避免自动重试写文件和执行命令的任务。

## 审批与表单

[扩展 UI 子协议](../rpc.md#extension-ui-sub-protocol)为每个弹窗分配独立的 `id`。响应使用该弹窗的 `id`，不能复用触发它的 `prompt` 请求 ID。

| 请求 | 显示与响应 |
| --- | --- |
| `select` 且 `approval: true` | 显示权限请求、操作范围和服务端提供的选项。可将展示文案翻译为中文，提交时在 `value` 中返回原始选项值 |
| `confirm` | 明确展示要确认的操作，返回布尔值 `confirmed` |
| `input`、`editor` | 返回 `value`。带有 `secret: true` 的输入应遮盖显示，并排除在日志和草稿缓存之外 |
| `form` | 根据表单控件的 `name` 组装 `data`，保留数字和多选数组的类型。无法安全展示时主动取消 |
| `cancel` | 根据 `targetId` 关闭对应弹窗，丢弃尚未发出的答案 |

例如，用户在提问表单 `form_7` 中选择了值为 `unit` 的测试范围，客户端发送以下响应。

```json
{ "type": "extension_ui_response", "id": "form_7", "data": { "scope": "unit" } }
```

如果用户主动关闭同一表单，则只发送取消响应。

```json
{ "type": "extension_ui_response", "id": "form_7", "cancelled": true }
```

主动取消时不要附加 `timedOut: true`。OMP 对超时表单会提交默认值。已经关闭或属于旧连接的请求不能再次提交。表单渲染时只允许支持的控件和属性，拦截脚本、网络请求和浏览器原生表单提交。

## 恢复历史会话

1. 选择项目时，读取该项目上次成功保存的会话 ID。没有记录时使用新会话。
2. 使用 `get_session_lease` 探测候选 ID。`held` 表示已被占用，`unknown` 表示无法判断。首版在这两种情况下均提示用户重试或新建，不强制接管。探测不会锁定会话，仍须处理实际切换的失败。
3. 恢复指定会话使用 `switch_session`。找不到 ID 时该请求会失败。`open_session` 在指定 ID 不存在时可以新建会话，适合明确允许新建的流程。切换失败或被扩展取消时保留原会话，不提前替换标题和消息。
4. 桌面端传入 `projectOnly: true` 和精确会话 ID，服务端只在当前项目的会话目录解析它。成功后再读取 `get_state` 并核对 ID。目标进程准备完成前，旧进程仍保留，失败时可以返回原对话或为目标项目新建会话。

## 工作台接口

| 命令 | 范围和返回值 |
| --- | --- |
| `list_sessions` | 使用 [SessionManager.listForPicker()](../../packages/coding-agent/src/session/session-manager.ts) 的目录范围，过滤空记录并保留置顶排序。仅返回 ID、标题、修改时间和置顶状态 |
| `update_session` | 指定 `sessionId` 并且只提供 `title` 或 `pinned`。修改未加载的会话标题时先取得所有权租约 |
| `get_history_page` | 不传游标时从最新一页开始。用 `nextCursor` 向前读，每页内部按时间正序。新事件单独追加。新的翻页请求序列或会话切换使旧游标失效 |
| `project_files` | 用 `query` 匹配当前目录下的相对路径，沿用原生模糊匹配和 Git 忽略规则 |
| `workspace_changes` | 无 `file` 时读取当前工作区文件清单、状态和基准。指定已列出的文件时，返回限长的只读差异或跳过原因 |

模型与命令通过 `get_state`、`get_model_picker_snapshot`、`set_model`、`set_thinking_level` 和 `get_available_commands` 接入。打开模型列表时立即显示本地可用的模型。若 `pending` 为真，选择器在打开期间会继续刷新，直到后台发现结束。文本附件作为 JSON 数据附在用户消息末尾，附件内的 `@` 会被 JSON 转义，避免触发额外的文件读取。图片使用 `prompt.images`。

自定义供应商由 `provider_settings` 原生命令调用同一运行时的 `models --provider-request`。请求经标准输入传递，独立于项目和会话，支持 `list`、`discover`、`model_defaults`、`save`、`remove`。已保存的密钥不会返回给前端。表单只在点击“自动获取模型”时查询列表，使用运行时的协议适配和本地模型目录。会话启动时的后台发现、端点探测和实际推理仍遵循运行时原有规则。修改配置前先检查会话空闲状态，并禁止移除正在使用的模型。保存后发送 `reload_models` 重新读取凭据和目录。若同一模型的元数据变化，会话会刷新其有效参数和推理等级。前端通过 `model_state` 读取最新状态。

`model_defaults` 根据协议、供应商名称、地址和模型 ID 在本机解析默认配置，不需要 API Key。`models` 仍为已选模型 ID 数组。可选的 `modelConfigs` 携带逐模型设置，未提供的模型保留先前配置，只提供 `{ id }` 表示恢复默认。模型条目不允许改写请求地址、凭据、请求头或路由。

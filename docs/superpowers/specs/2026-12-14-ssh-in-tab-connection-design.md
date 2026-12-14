# SSH 标签页内连接状态设计

**日期：** 2026-12-14

**状态：** 已确认

**范围：** 桌面端手动打开 saved-host 与 ad-hoc SSH 终端

## 1. 背景

当前 SSH 打开流程由主机管理面板或新建 SSH 弹窗直接等待
`NewSshSessionByID` / `NewSshSession`。只有完整 SSH 握手成功、后端创建并注册
session id 后，前端才关闭弹窗并打开终端标签页。

这导致两个体验问题：

1. 网络、代理或跳板链响应较慢时，用户仍停留在弹窗或主机列表，容易把正常等待误判为卡死。
2. 未知主机密钥（TOFU）确认出现在管理弹窗顶部，与用户正在执行的“打开这台主机”动作脱节。

目标是点击连接后立即进入目标标签页，并把等待、TOFU 与错误展示在标签页内容区。真实
xterm 只在 SSH session 成功建立后挂载。

## 2. 目标与非目标

### 2.1 目标

- saved-host 卡片和 ad-hoc SSH 表单提交后立即打开单 pane 标签页。
- 标签页连接页展示主机、当前阶段、等待时长和可执行操作。
- 未知主机密钥在连接页原位确认；ProxyJump 链逐 hop 展示和确认。
- 接受操作继续原样回送后端给出的精确 `(host, fingerprint)`，不降低 TOFU 安全性。
- SSH 成功后在同一 pane 原位切换为现有 `TerminalView`，不另开 tab、不清空 tab 布局。
- 密码、私钥和 passphrase 不进入 pane/tab 数据、恢复快照、日志或任何持久化。
- 关闭仍在连接的 tab 后，迟到的成功 session 不成为孤儿。

### 2.2 非目标

- 不新增 keyboard-interactive、2FA、ssh-agent 或终端内密码输入。
- 不改变端口转发与 SFTP 的现有 TOFU 交互。
- 不改变 SSH 协议实现、`known_hosts` 写入规则或 jump-chain 拨号逻辑。
- 不新增 proto frame，不修改 relay wire protocol。
- 不为连接中的临时页提供远程 attach；只有成功建立的真实 session 可被接管。
- 本次不重构自动恢复 SSH pane 的启动编排；恢复仍使用现有重连路径。

## 3. 方案选择

### 3.1 采用：前端临时连接 pane

前端先创建一个只有 attempt id 的临时 pane，后台继续调用现有 Wails SSH binding。
binding 成功后，把同一 pane 的临时状态替换成真实 session id。

优点：

- 后端 TOFU、跳板链、known_hosts 与 session 生命周期均保持不变。
- xterm 只对应真实 PTY，避免伪终端读写状态。
- 无需新增 wire protocol 或可切换的 `PtyHost`。
- 连接页可以使用普通 Vue 组件表达加载、确认和错误状态。

### 3.2 不采用：预先注册可切换 PTY

该方案会先在 Go 端注册虚拟 session，再把其读写后端从本地提示通道切换到 SSH
session。它能让提示表现为终端文本，但会引入新的并发读写、resize、关闭、输入历史和
远程接管边界；用户并不要求连接阶段必须是终端字符交互，因此没有必要承担这些复杂度。

### 3.3 不采用：前端假 xterm

用 xterm 模拟加载和 TOFU，成功后再接入真实 session，会把普通 UI 状态伪装成 PTY
输出，并需要处理切换时的缓冲区、焦点与尺寸。普通 Vue 状态页更清晰、可访问性也更好。

## 4. 数据模型

### 4.1 Pane 只持有安全引用

`Pane` 增加可选的临时连接引用：

```ts
interface PendingSSHPane {
  attemptId: string;
  label: string;
}

interface Pane {
  sessionId: string | null;
  remote: boolean;
  pendingSSH?: PendingSSHPane;
  // existing fields unchanged
}
```

`label` 只用于 tab/pane 标题，例如 saved-host alias 或 `user@host`。`Pane` 不保存
host credential、完整 `SSHConnectReq`、accepted host key 或错误对象。

`paneKey` 在连接阶段使用 `pendingSSH.attemptId`，成功替换为 session id 后允许
`TerminalView` 作为新子树挂载。

### 4.2 连接任务只存在内存

新增前端连接任务控制器（composable 或独立 lib），以 attempt id 保存：

```ts
type SSHConnectionPhase = "connecting" | "confirm-host-key" | "error";

interface SSHConnectionViewState {
  attemptId: string;
  label: string;
  endpoint: string;
  phase: SSHConnectionPhase;
  startedAt: number;
  prompt?: HostKeyPrompt;
  error?: string;
}
```

控制器另行持有不可持久化的执行闭包：

- saved-host：host id 与调用 `newSshSessionByID` 的闭包；
- ad-hoc：完整 `SSHConnectReq` 与调用 `newSshSession` 的闭包。

视图只读取 `SSHConnectionViewState`。任何序列化 tab、构建 recovery snapshot 或日志记录
的代码都不得接触执行闭包及其 credential。

## 5. 交互与数据流

### 5.1 Saved-host

1. `SshHostsPanel` 的双击、context-menu Connect 等入口不再自己等待 RPC。
2. 面板 emit 一个只含 host id、label、endpoint 的连接请求。
3. `App.vue` 关闭面板，创建 attempt 和单 pane tab，立即 `gotoTab`。
4. `SshConnectionPlaceholder` 显示“正在连接”、endpoint 与递增等待时长。
5. 控制器调用 `newSshSessionByID(hostID, ACCEPT_NO_HOST_KEY)`。
6. 成功时，App 先按现有 `openSshTab` 逻辑 seed `pendingLocalIds` / `localList`，然后在
   原 pane 写入 `{ sessionId, remote: false }` 并删除 attempt。

### 5.2 Ad-hoc

1. `NewSshDialog` 仍负责收集和校验 host、port、user、password/private key。
2. 用户点击 Connect 后，dialog emit 完整 request，不再自己调用 `newSshSession`。
3. `App.vue` 创建 attempt 与标签页；request 仅进入内存任务执行闭包。
4. 成功后的 pane 替换与 saved-host 相同。

错误后“返回修改”会恢复 ad-hoc dialog 的内存 draft。draft 只在当前进程内存在；用户关闭
attempt tab 或取消 dialog 后立即丢弃。

### 5.3 TOFU

RPC rejection 继续通过 `parseHostKeyPrompt` 结构化解析：

- 解析成功：phase 变为 `confirm-host-key`，连接页展示 host、fingerprint、hop name/index。
- Accept：把 prompt 的 `host` 与 `fingerprint` 原样作为下一次调用的 accepted pair。
- Cancel：终止该 attempt；不再发起 RPC。
- 下一次 rejection 若是另一 hop，仍在同一连接页替换 prompt。
- 指纹缺 host、host-key mismatch 或其它普通错误一律进入 error，不提供 Accept。

禁止从表单 host、saved-host endpoint 或 alias 重建 accepted pair。

### 5.4 错误与重试

普通错误在标签页展示原始安全错误文案，并提供：

- Retry：清空当前错误，以空 accepted pair 重新开始整条连接。
- Edit host：saved-host 打开对应主机编辑抽屉。
- Back to form：ad-hoc 恢复本次内存 draft 供修改。
- Close：关闭 attempt tab 并清理任务。

重试不会复用上一次 accepted pair。只有用户当前正在确认的 prompt 可以生成下一次单次
accepted pair。

### 5.5 关闭与迟到结果

Wails Promise 本身没有可靠的逐调用取消能力，关闭连接页不能假设已经中断底层 dial。
控制器为每次调用记录 generation，并在每个 await 后重新检查 attempt 是否仍存在且
generation 匹配：

- rejection 迟到：丢弃，不重新创建 UI；
- success 迟到：立即调用 `closeSession(sessionID)`，不得写入 local list 或创建 pane；
- Retry 后旧 generation 成功：同样立即关闭旧 session；
- App unmount：所有 task 标记 canceled，之后的 success 都走清理。

该规则保证用户关闭 tab 后最多仍等待底层拨号超时，不会留下可见或后台运行的孤儿 SSH
session。

## 6. 组件职责

### `SshConnectionPlaceholder.vue`

- 只渲染安全 view state。
- 使用 lucide 图标、状态标题、原因、endpoint、等待时间和操作按钮。
- `role="status"` / `aria-busy` 表达 connecting，确认按钮可键盘聚焦。
- 视觉语言复用 `RemoteConnectionPlaceholder.vue`，但不复用其 relay-specific reason。

### `PaneGrid.vue`

渲染优先级：

1. `pane.pendingSSH` → `SshConnectionPlaceholder`；
2. 已有 local/remote session → `TerminalView` 或 remote placeholder；
3. empty pane。

连接阶段不显示 terminal theme、viewer、remote badge 或 session id 控件。

### `App.vue`

- 连接任务与 tab/pane 生命周期的唯一编排点。
- 立即打开临时 tab。
- 接收 saved-host/ad-hoc 请求。
- 成功时原位替换 pane并 seed local session metadata。
- 关闭 pane/tab 时取消 attempt；处理迟到 session。

### `SshHostsPanel.vue` / `NewSshDialog.vue`

- 保留 CRUD/表单职责。
- 移除终端连接路径中的 busy wait、TOFU 和普通连接错误 UI。
- 改为 emit 连接意图。
- 隧道与 SFTP 的 TOFU 状态不受影响。

## 7. 恢复、分屏与标题

- Pending SSH tab 是瞬时 UI，不作为可恢复 SSH session 写盘。
- recovery snapshot 看见 `sessionId == null` 时最多保存为空 pane；不得保存 `pendingSSH`
  或 task 内容。实现时优先显式剥离该字段，避免未来 snapshot 改成整对象序列化后泄漏。
- pending tab 标题使用安全 label，而不是显示“空”。
- 本次连接从 SSH 管理入口启动为新的 single tab；不新增“在当前分屏连接”能力。
- 成功替换 pane 后，现有 saved-host alias、appearance、输入历史与恢复逻辑全部由真实
  `SessionInfo` 接管。

## 8. 安全不变量

1. Accept 只回送用户当前看到的精确 host/fingerprint pair。
2. host-key mismatch 仍 fail closed，不显示绕过按钮。
3. credential 不进入 `Pane`、`Tab`、view state、recovery snapshot、console 或 desktop log。
4. 连接错误渲染不得附带 request dump。
5. 成功 session 只有在 attempt 仍存活时才能进入 pane；否则立即关闭。
6. 不改变 `known_hosts` 的存储位置、权限或写入时机。

## 9. 测试策略

实施按 TDD 进行，至少覆盖：

### 纯状态控制器

- start 后立即产生 connecting view state，而无需等待 RPC。
- TOFU rejection 进入 confirm，Accept 原样回送 pair。
- jump-chain 下一 hop 替换同一 attempt 的 prompt。
- ordinary error 进入 error，Retry 从空 accepted pair 开始。
- canceled / stale generation 的成功结果调用 closeSession，且不触发成功回调。
- credential 只存在执行请求中，不出现在 view state。

### 组件

- placeholder 的 connecting、confirm、error 三种状态和按钮事件。
- PaneGrid 在 pending 时不挂载 TerminalView；成功写入 session id 后才挂载。
- pending pane 不显示 session-only controls。

### SSH 入口与 App 编排

- saved-host 双击立即 emit 连接意图，不在面板显示 TOFU。
- ad-hoc submit emit request，不在 dialog 内等待连接结果。
- App 收到连接意图后先开 tab，再等待 RPC。
- 成功后替换原 pane，不新增第二个 tab。
- 关闭 pending tab 后的迟到成功 session 被关闭。
- TOFU 与错误都留在标签页内，不重新打开顶层弹窗。

### 回归

- 端口转发与 SFTP 仍使用原有 TOFU 流程。
- saved-host 成功连接仍更新 `last_used_at`。
- SSH 成功后的 terminal appearance、resize、输入历史和 recovery metadata 不变。

## 10. 文档同步

实现完成时同步更新：

- `docs/spec/architecture.md`：SSH 手动连接的临时 pane → session 数据流；
- `docs/spec/conventions.md`：TOFU 展示位置、精确 pair 与 pending credential 不持久化约束；
- 必要的组件样式规范与中英文 i18n key。

不更新 `docs/spec/protocol.md`，因为 wire protocol 没有变化。

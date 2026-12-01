# 路线图

> 维护日期：2026-12-02。这里只跟踪未完成 gate 与后续方向；当前行为以
> [工程规范](./spec/architecture.md)、代码和测试为准，已上线能力查 git log / merged PR。
> 旧版逐项清单已移到 [历史路线图](./roadmap-history.md)，其中的完成标记不再作为现状依据。

## P0：质量门禁

- PR / release：Linux amd64 全量 Go 测试、共享 desktop/frontend 测试、web 单元与合约测试、mobile wrapper 测试；保持 vet、gofmt、嵌入资源漂移检查和平台构建。
- 每日 / 手动：Peer、configsync、Rendezvous race 检查；自动发现 internal fuzz target，逐个执行 30 秒。默认分支合入 workflow 后才启用每日调度，北京时间 03:17，GitHub 排队可能延迟。
- AI 恢复：三种 AI 的 generation 切换、取消后迟到回调、三种 pane 的 snapshot→restore、旧列表保护、未知 SID 与 pin 迁移都进入 PR 回归。
- #391：文件内 Ctrl+F 与目录刷新已有实现，补真实组件交互测试；原生键盘体验仍需手工验收，不凭单测自动关闭 issue。

验证命令与边界见 [测试约定](./spec/conventions.md#ci-门禁)；人工验收见
[发布 smoke 清单](./testing/release-smoke.md)。CI 配置落地不等于所有平台实机验收完成。

## P1：发布与连接可靠性

- [ ] 官方 Rendezvous 部署及同一黑盒 contract 验收；DNS / 部署权限是外部前置条件，self-host/local 通过不能替代官方服务验收。
- [ ] P2P 默认开启前完成打包桌面双机、真实 NAT、WebKit/iOS、LAN-only、后台恢复、跨机信任恢复与 battery/data gate；当前 opt-in 策略保持不变。
- [ ] Apple Developer codesign / notarization 与 Windows Authenticode：配置凭据后，验证下载的 release asset；更新链的 Ed25519/SHA256 验证不能替代 OS 签名。
- [ ] TerminalView 后续拆分按实际耦合点逐步进行，每一步通过 iOS smoke；不再按历史文件行数或旧 slice 数量认定完成。
- [ ] Relay 与 Peer trust principal 的自动切换需独立授权设计及跨边界回归；当前保留显式分离。

Peer / Rendezvous 现状见 [architecture.md](./spec/architecture.md)，历史分阶段背景见
[Accountless P2P 计划](./superpowers/plans/2026-09-22-accountless-p2p.md)。
profile 和远程建 shell 已退休；零会话主机可发现不代表可以远程创建新 shell。

## P2：能力迭代

- [ ] Preview：HMR/WebSocket/SSE 兼容矩阵、长连接压测、重连恢复与连接/流量可见性；服务发现仍需显式确认，SSH 目标 Preview 需独立威胁模型。
- [ ] SFTP：围绕现有顶层双 pane、local↔remote / remote↔remote 流式传输补跨平台体验验收；不再把单文件下载误列为缺失能力。
- [ ] 继续补齐尚未纳入 action registry 的快捷键。
- [ ] 注意力调度：running 排序、挂件形态扩展、剩余 hook 事件；按具体场景逐项立项。
- [ ] Linux rpm / AppImage，按实际分发需求排期。

## 鉴权后续

- [ ] session refresh / proactive renewal，先明确 TTL、吊销与单次凭据语义。
- [ ] 移动端利用 `session_expires_at` 做到期预处理，避免接管时才发现失效。
- [ ] `/login.html?next=...` redirect 的 CSRF / open-redirect 专项审计。
- [ ] 桌面 `LocalAdminPassword` 迁移 OS Keychain，包含迁移失败与兼容回退测试。

鉴权边界见 [auth.md](./spec/auth.md)。不增加 OPAQUE 密码找回或恢复后门。

## 暂缓与不恢复的方向

协作分享、presence、审计、持久化终端历史及命令回放暂缓，需先定义权限、E2EE 与保留期。
提示符 click-to-move 等 shell 明确支持 `cl=line` 后再评估。
profile、远程建 shell、通用 outbound webhook 已删除，不是待补齐功能；通知沿用现役 Web Push / 飞书路径。

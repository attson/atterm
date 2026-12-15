# 架构规范

> **Audience**: 理解 atterm 系统整体结构的工程师
> **Last updated**: 2026-11-30
> **Status**: stable
> **See also**: [auth.md](./auth.md) · [protocol.md](./protocol.md) · [feishu.md](./feishu.md) · [conventions.md](./conventions.md) · [component-style.md](./component-style.md) · [site.md](./site.md)

本文只描述当前稳定结构，不维护版本流水账。实现时间查 `git log`；历史取舍查
`docs/superpowers/specs/`，阶段性实施范围查 `docs/tasks/` 与
`docs/superpowers/plans/`。

## 一句话总览

atterm 是 **本地桌面终端**（Wails app）+ **可选中央 relay**（独立 server）+ **可选无账户 Rendezvous**（独立 stateless server）+ **任意 web/桌面客户端**。本地体验永远独立、可用；远程能力是叠加的，按需启动。Relay 承载账户路径，Rendezvous 只承载 Peer Space 的短期发现和加密信令。

## 组件全图

```
┌─────────────── 桌面 app（AT Term，单进程）──────────────┐
│                                                                │
│  ┌─ 前端 webview（Vue3 + xterm.js）─┐                          │
│  │  TabBar · TerminalView · 设置 · │                          │
│  │  cast 面板（远程发现）           │                          │
│  └─────────────────┬─────────────────┘                          │
│                    │ WS  ws://127.0.0.1:<rand>                  │
│                    ▼                                            │
│  ┌── 本地 mini relay（internal/relay.Server）─────┐             │
│  │  /agent /uplink /client /api/sessions          │             │
│  │  + AdoptSession(PtyHost) 同进程注册            │             │
│  └────────────────┬───────────────────────────────┘             │
│                   │ in-process channels                         │
│                   ▼                                             │
│  ┌── ptyhost.Host 集合 ─────────────┐                          │
│  │  本地 PTY 子进程（bash/zsh/...）  │                          │
│  └──────────────────────────────────┘                          │
│                                                                 │
│  ┌── desktop/uplink.go（可选）──────┐                          │
│  │  control conn → ws://relay/uplink│                          │
│  │  ANNOUNCE 元数据（30s 心跳 + 事件）│                         │
│  │  STREAM_REQ → SubscribeLocal     │                          │
│  │  STREAM_STOP → UnsubscribeLocal  │                          │
│  └──────────────────────────────────┘                          │
└─────────────────────────────────────────────────────────────────┘
                                │
                                │ WSS
                                ▼
┌──────────────── atterm-relay（独立 Go 服务）──────────────────┐
│                                                                │
│  /agent — 直接连 relay 的 session 来源（保留给未来 wrapper）  │
│  /uplink — 桌面 app 控制连，收 ANNOUNCE 维护 mirror sessions  │
│  /client — web/桌面 客户端 attach（ATTACH/IN/RESIZE/收 OUT）  │
│  /api/sessions / /api/version — JSON API                      │
│  /api/pair/{create,consume} — QR 配对：一次性 5min token       │
│  /healthz (public) + /admin/health (HTML/JSON) — 健康检查      │
│  CSP/security headers + IP/token rate/connection limits        │
│                                                                │
│  SessionRegistry：                                             │
│   - local sessions（来自 /agent，字节流持续）                   │
│   - mirror sessions（来自 /uplink，subscribe→上传，0 sub→停）  │
└────────────────────────────────────────────────────────────────┘
                                ▲
                                │ ws/http
                                │
       浏览器、其他桌面 app（attach 后浏览/操作任意会话）
```

## 组件职责矩阵

| 组件 | 路径 | 职责 | 不做 |
|------|------|------|------|
| `proto` | `internal/proto/` | 帧协议常量 + 编解码 | 任何业务逻辑 |
| `ringbuf` | `internal/ringbuf/` | 字节预算环形缓冲 | 不知道帧类型 |
| `session` | `internal/session/` | session 数据模型、legacy/compressed 订阅 fan-out、scrollback、lifecycle 钩子；AI 会话的 `task_state` 由客户端 hook 驱动（`hookDriven` 闩锁关闭静默启发式，OSC 133 D 解锁） | 不开 WS 不读 PTY |
| `terminalcodec` | `internal/terminalcodec/` | 终端输出 codec header 与压缩/解压；供 relay、uplink 和 direct route 共用 | 不负责订阅协商、E2EE 或 seq |
| `relay` | `internal/relay/` | HTTP/WS 服务，处理 agent/uplink/client/sessions/pair/health 端点 | 不写 PTY；共享持久化统一委托 `userstore` |
| `rendezvous` | `internal/rendezvous/` + `cmd/atterm-rendezvous/` | 无账户 WSS presence、opaque topic discovery、120 秒加密信令 mailbox、无敏感 label 的 health/metrics | 不保存 membership/config，不解析 SDP/ICE，不转发 terminal frame，不提供 TURN |
| `rendezvousclient` / `rendezvouscontract` | `internal/rendezvousclient/` + `internal/rendezvouscontract/` | 解析官方/自建 origin 与 STUN/TURN 本地配置；用同一黑盒契约验收部署 | 不参与 Peer 配置复制，不依赖服务端内部状态 |
| `userstore` | `internal/userstore/` | SQLite/Postgres 双后端持久化：users / invitations / sessions / pairing_tokens / webpush subscriptions / `relay_config`（运行时配置）/ `relay_realm_state`（realm identity）/ `relay_instances`（多实例心跳）；历史 `webhooks` 表已由 migration 删除 | 不知道 HTTP / 不依赖 relay |
| 多实例 | `internal/relay/node_home.go` + `config_refresh.go` + `internal/userstore/relay_instances.go` | 多实例心跳缓存（`relay_instances` 表）、`resolveHomeInstanceURL` 路由、`relay_config.version` 轮询（~10s TTL）向其它实例传播 admin 配置变更 | 不直连其它实例（gossip）；一切共享状态经 DB |
| `ptyhost` | `internal/ptyhost/` | 纯 PTY 包装，无本地 TTY 副作用 | 不知道 relay 协议 |
| `hostid` | `internal/hostid/` | 机器持久 UUID | 不知道 session |
| `desktop/relay_host.go` | desktop | 启 mini relay，spawn PTY，AdoptSession | 不连远程 |
| `desktop/uplink.go` | desktop | 远程 relay 客户端（lazy 协议） | 不直接拥有 PTY |
| `prefssync` / `configsync` | `internal/prefssync/` + `internal/configsync/` | 账号 Relay 的 per-key LWW 偏好同步，以及 Peer Space 的签名配置复制/materialize | 不同步设备本地网络、凭据或运行态 |
| `desktop/remote_fs.go` | desktop | 远程文件浏览器桥接：本机文件系统 CRUD + 回收站 + watch，响应 `FS_REQUEST`/发 `FS_EVENT`，受 `remote_permission=full` 门控；Relay 经 `internal/relay/fs_router.go` 按 requester 路由，Peer route 按 attempt 生命周期隔离 | 不做前端 UI、不越权访问未授权 session 的 host |
| `desktop/file_transfer*.go` | desktop | 顶层 SFTP 工作区的 endpoint-neutral 传输引擎、local/SFTP adapter 与最多 2 并发的任务管理器；远端到远端字节仅在本进程以 256 KiB buffer 中转 | 不经过 WebView、uplink、Relay 或 terminal FS frame；不持久化 SSH credential |
| `desktop/updater.go` | desktop | GitHub Releases 自动更新 state machine（check / download / 调用 platform install helper） | 不动 PTY、不动 relay |
| `desktop/scripts/install-{darwin,linux,windows}` | desktop | 平台 install helper，等父 PID 退出后替换 binary 并重启 | 不发网络请求 |
| `desktop/diagnostics.go` | desktop | 收集 app/OS/relay 状态摘要 + 脱敏，写到用户选择的文件 | 不读 PTY 字节、不导出 token 明文 |
| `desktop/app.go` | desktop | Wails bindings（Session / Relay / Update / Pairing / Diagnostics / Templates / SSH / Plugins）与启动编排 | 不实现 wire 协议 |
| `desktop/widget_*` | desktop | 以同一已签名二进制的 `--widget` 子进程运行桌面挂件；主进程经 stdin/stdout NDJSON 推送解封后的投影与接收意图 | 子进程不连接 relay，不持有 token 或 `account_key` |
| `web/` | web | Vue 3 + TypeScript + Naive UI 浏览器/PWA client；除 login/signup/setup/firstrun 几个独立小页面外，主入口 `index.html` 现在通过 `main-web.ts` → `desktop/frontend/src/main.web.ts` 挂载**桌面同一份** `App.vue`（见「前端架构细节」节），不再是独立的 `web/src/main/` 会话列表页；`settings.html` 已删除（设置并入 `App.vue` 的 `SettingsDialog.vue`），admin 面板由主 App.vue 内嵌为 AdminPanel 视图（TabBar 按钮切换），不再是独立的 `admin.html` MPA entry；终端辅助键、右键菜单、置顶/多选、选择图片/文件粘贴都复用桌面组件，通过同源 API/WS 直连 relay | 不从 CDN 加载 script/style；localStorage 只保存 `session_token`（以及 web 专属的 pin/模板/aux-key 等 `platform/web.ts` 桥接的本地偏好） |
| `internal/feishu` | internal | 飞书 client SDK：Cardkit v2 anchor card 渲染 + IM 消息 API + Router.InjectKeystrokesBySession（stroke dispatch 到本地 pty） | 不知道 hook payload 结构（那是 `desktop/feishu` 层）|
| `desktop/feishu` | desktop | hook payload 解析、AskUserQuestion form 挂拆 lifecycle、stroke plan 构造、local 模式 LongConn subscriber | 不直接持有 pty；stroke 通过 `Router.InjectKeystrokesBySession` 送 |

飞书子系统的模式分流（local vs relay）、anchor card 生命周期、AskUserQuestion 表单式远程回答的完整规范见 [feishu.md](./feishu.md)。

## User accounts and identity

所有客户端通过邮箱 + 密码登录 relay。登录成功后 relay 颁发 `session_token`（明文仅在响应 body 返回一次，DB 存 sha256 哈希），客户端在后续 HTTP / WS 请求中携带。`requireSession` 中间件统一在 mux 层拦截。

完整模型（含 bootstrap、pairing、状态机、错误码、客户端实现要点）见 [auth.md](./auth.md)。

## 三种核心数据流

### 流 1：本地新建会话

```
前端点 + → app.NewSession(req)
       → relayHost.NewSession(req)
       → ptyhost.Open(bash)
       → relay.Server.AdoptSession(id, info, pty)
              ├─ session.New(id, info) 注册到 registry
              ├─ goroutine A：read PTY → session.PushOut(seq, data)
              └─ goroutine B：select session.Inbound() → 写 PTY
       → 前端 hash → ATTACH WS → 收 scrollback + 实时 OUT
```

### 流 2：用户在浏览器 attach 桌面 app 的会话（lazy 路径）

```
桌面 app 启动时 uplink.Run 已建立控制连接
桌面 NewSession 后 → notifyChange → uplink 发新 ANNOUNCE → relay 建 mirror session

浏览器打开 http://relay/#token=… → ATTACH(sid)
       ↓
relay client_conn → mirror.Subscribe()  ← 触发 lifecycle.onFirstSubscribe
       ↓
uplink_conn 通过控制连发 STREAM_REQUEST(sid)
       ↓
桌面 uplink 收 STREAM_REQUEST → SubscribeLocal(sid) 在本地 mini relay 订阅
       ↓
本地 PTY 输出 → 本地 session.PushOut → fan-out 给 local subscriber + uplink subscriber
                                                              ↓
                                              uplink forwarder → WS → 远程 relay
                                                              ↓
                                              uplink_conn → mirror session.PushOut
                                                              ↓
                                                          fan-out → 浏览器
```

浏览器输入：`IN frame → relay client_conn → mirror.SendInbound → mirror.Inbound() chan → uplink_conn writer → WS → 桌面 uplink → host.SendLocalInbound → 本地 session.SendInbound → 本地 PTY 写入`。

最后一个浏览器 detach 时：`removeSubscriber → lifecycle.onLastUnsubscribe → uplink_conn 发 STREAM_STOP → 桌面 uplink 取消 forwarder`。

“后台暂停远程订阅”为设备设置，默认关闭。关闭时远程终端在切换终端标签页或隐藏浏览器
页面后继续保持连接；开启后，共享 `TerminalView.vue` 通过 `useTerminalSubscriptionActive`
同时观察 tab active 和 `document.hidden`，只在终端标签页激活且页面可见时正常订阅。
转入后台就取消待执行的激活动画并请求 `suspend()`；连接中的文件/图片传输、文件请求和
分块读取事务结束后才执行暂停，重新激活会取消待执行的暂停，显式 detach 仍立即清理。
切回后保留 xterm 缓存画面，按已接收 seq 和现有历史缓存续传，并重新确认 driver，不
抢占其他客户端的控制权。可见分屏都保持订阅；本地终端沿用既有标签页生命周期，不受
该开关影响。会话列表继续更新侧栏，源端 PTY/任务继续运行；只有对应输出格式的最后一个
远程观看者离开，才会停止该格式的上传流。浏览器/操作系统强制冻结页面或网络断开仍由
现有重连路径处理，传输保活只推迟应用主动请求的暂停。

### 流 3：本机两个桌面 app 互相 attach

两个 app 都连同一 relay。各自 ANNOUNCE。一方点 cast 面板选另一方的 session：

```
app2 前端 → 拉 remote relay /api/sessions → 看到 app1 的 mirror session
       → 点击卡片 openRemote(sid) → 加 tab → TerminalView 用 remoteEndpoint attach
       → ATTACH 帧到 remote relay → 同流 2 后半段
```

注意：app1 的 host_id 和 app2 相同（同机器），但 session_id 独立，去重按 session_id（详见 protocol.md §去重）。

### 流 4：Driver / Viewer 角色协商

同一 session 允许多端同时 attach（本机 desktop + 浏览器 + 另一台 desktop）。为避免多端写冲突，attach 默认进入 **viewer** —— relay 直接 drop 来自非 driver 的 `IN` / `RESIZE` 帧；某一端发 `CLAIM_DRIVER` 升 driver 后，relay 广播 META（`driver_client_id` + `driver_client_name`）让其他端落回 viewer。

```
client                       relay
─────────────────────────────────────────────
ATTACH(sid, client_id)  ───►
                        ◄── META(driver_client_id=X, name=...)
  isMe = (meta.driver_client_id === this.clientID)
  → 设置 / 隐藏 viewer overlay

用户在 viewer 模式按 Space：
  CLAIM_DRIVER(client_id) ───►
                        ◄── META(driver_client_id=this.clientID)
  onDriverChange(isMe=true) → 升 driver
  原 driver 收到同一帧 → 降 viewer
```

关键不变量：

- **Viewer 锁尺寸**：viewer 不发 RESIZE，`onMeta { cols, rows }` 直接 `term.resize(cols, rows)` 跟 PTY 走；FitAddon 只在 driver 模式跑（见 `desktop/frontend/src/components/TerminalView.vue::safeFit` / `applyViewerSize`）。
- **远端 pane 默认 viewer**：`TerminalView.isDriver = ref(props.isLocalSession ?? true)` —— 本机永远 driver，远端起始 viewer，等第一帧 META 校正。乐观默认 driver 会让 "看着能输入但 relay 在丢 IN 帧" 的状态难发现（PR #240）。
- **恢复 attach 不复用旧 client_id**：新建 SessionConnection 时用新的 `crypto.randomUUID()`，relay 视为新加入的 viewer；同一连接对象的内部重连保留 client_id，但不会在 `onopen` 立即重申旧 driver。它先等待权威 META：若已有其他 driver 就保持 viewer，只有 META 明确显示 driver 为空且断线前本端确为 driver 时，才补发一次 `CLAIM_DRIVER` 无感恢复。**uplink-proxy sub 不会自动 promote 自身**（见 `internal/relay/uplink_conn.go` 与 `desktop/frontend/src/lib/connection.ts::openWS`），避免桌面 mirror sub 或刚返回的后台 Tab 误抢真用户的 driver。

帧格式与字节级语义见 [protocol.md](./protocol.md) §Driver / Viewer 模型。前端实现在 `desktop/frontend/src/components/TerminalView.vue`（`isDriver` ref + `onDriverChange` handler + Space 拦截调 `claimDriver()`）——web 现在挂载的就是这同一个组件（见「前端架构细节」节），不再有独立的 `web/src/main/` 实现。

### 流 5：远程 Web Preview（阶段 1–4）

远程 session 的当前 driver 可手工输入 owner desktop 上的 loopback HTTP
端口，并在同一个 `TerminalView` 内切到 Preview。控制与数据刻意分流：

```text
控制：SessionConnection SERVICE_OPEN(sealed port)
       → relay /client（driver + full gate）
       → mirror.Inbound → /uplink
       → desktop serviceHost（full gate + open sealed port）

数据：原生 client loopback listener
       ⇄ /service-client ⇄ relay keyless pair ⇄ /service-host
       ⇄ owner <loopback>:<port>（localhost / IPv4 / IPv6）

Peer 控制：PeerSessionConnection SERVICE_OPEN(peer_fields)
           ⇄ encrypted FRAME record ⇄ owner peerHostAttempt

Peer 数据：原生 client loopback listener
           ⇄ encrypted SERVICE record (Direct Pion / Quick Tunnel WSS)
           ⇄ owner <loopback>:<port>
```

relay 为两条 service WS 发一次性 ticket，只看 multiplex header/额度并转发
AES-GCM 密文。两端以 `HKDF(account_key, "atterm-service-v1" || service_id)`
派生方向独立的临时 key；`account_key` 不交给 Wails/Swift 代理。wire 不接受
任意 host：sealed 字段只允许 `localhost`、`127.0.0.1`、`::1`，owner 在拨号前
再次校验，因此该能力不能被改造成 relay 侧或 owner 侧 SSRF。

Preview 的本地端还提供一个 HTTP gateway：一个入口服务和多个附加服务 lease
（例如 `/` → 3000、`/api` → 8080、`/ws` → 9001）汇聚到同一个本地 URL。
gateway 使用普通 HTTP reverse proxy，保留 WebSocket upgrade、SSE flush 和
上传请求；iframe 与“在系统浏览器打开”使用同一个 URL。多个映射复用既有的
单端口 `SERVICE_OPEN` lease，不改变 relay wire。端口、路径前缀和 loopback
地址选择按 session 保存在客户端 `localStorage`；它们是本地偏好，不上传 relay。

service hub 不调用 `Subscribe`，数据 WS 也不经过 session mirror，所以打开
Preview 不会改变 0→1/N→0 subscriber lifecycle，更不会让静默 PTY 开始 lazy
上传。阶段 1 只在 Wails desktop 与 Capacitor iOS 暴露原生 bridge；纯 Web/PWA
不显示入口。完整 wire、限额与生命周期见
[Remote Web Preview 阶段 1 design](../superpowers/specs/2026-08-29-remote-web-preview-phase1-design.md)。

Peer Preview 复用同一套 gateway/iframe UX，但不复用 Relay service hub、ticket 或
`account_key`。`SERVICE_OPEN` 仍是控制帧，TCP 字节改走独立 `RecordService` logical channel；
Direct 与 Quick Tunnel 共用相同 message codec。owner 对每次 open/收发重验 route lease、active
membership、session scope、双方 `full` permission 和 current driver。route replacement、pane
detach、权限降级或 driver 转移立即关闭 service。renderer 只持有 Go 进程内 opaque attempt id，
看不到 endpoint、membership token、Peer key 或 Relay credential。

### 流 6：手动 SSH 标签页建连

saved-host 卡片、右键 Connect 与 ad-hoc SSH 表单提交只产生连接 intent，不在来源
modal 内等待 `NewSshSessionByID` / `NewSshSession`。`App.vue` 收到 intent 后立即创建
单 pane tab；pane 只保存安全的 `{ attemptId, label }`，`PaneGrid` 用
`SshConnectionPlaceholder` 展示 connecting、TOFU 与普通错误。pending pane 是纯前端
瞬时状态，没有真实 `session_id`，不进入 relay/uplink，也不能被其它客户端 attach；
recovery 最多把它视为空 pane，绝不保存 attempt 或执行任务。

完整数据流为：

```text
saved/ad-hoc intent
  → App 创建 credential-free pending pane 并立即 gotoTab
  → 进程内 attempt task 调用既有 Wails SSH binding
  → unknown host key：同一 pane 展示并原样回送精确 (host, fingerprint)
  → 成功：seed pendingLocalIds/localList
  → 同一 pane 原位替换为 { sessionId, remote:false }
  → 此时才挂载 TerminalView/xterm
```

ad-hoc 的 password/private key/passphrase 只存在 attempt controller 的私有内存 task；
不会进入 pane/tab、可响应 view state、recovery、日志或 URL（返回编辑时可经 App 的临时
内存 draft 回填当前挂载表单，关闭表单即清除）。`targetHopName` 单独保留后端使用的目标
hop identity，不能拿展示 label 判断 ProxyJump prompt 属于目标还是中间跳板。关闭 pending
pane/tab、重试换 generation 或 App unmount 都会使旧调用失效；失效调用若迟到成功，必须
立即 `CloseSession(session_id)`，失败时做有上限的重试，并在 `LIST_RESP` 确认残留后继续
清理；不得写入 `localList` 或重新创建 UI。saved-host terminal 的 TOFU 从主机面板移到该
标签页流程；端口转发与 SFTP 继续使用各自原有 TOFU 队列/弹窗。

### 流 7：桌面顶层 SFTP 工作区

SFTP 是 desktop-only 的固定顶层 view，不属于终端 `Tab[]`，不参与终端编号、关闭或
拖拽排序。`App.vue` 用单一 `mainView = terminal | sftp | admin` 切换主区域；SFTP
首次打开后保持 mounted，返回终端时只用 `v-show` 隐藏，因此左右来源、路径和传输队列
不会丢失。入口必须同时满足 `caps.wailsBindings && caps.pluginHost`，Web/Capacitor
不显示该页签。

左右 pane 各自选择 local 或任意 saved SSH host，因此支持 local↔remote 以及
remote A↔remote B。浏览/预览复用 `FileSystemBridge` 和 5 MiB 上限的 editor 路径；
大文件复制走 `desktop/file_transfer*.go` 的独立流式路径：manifest 不跟随 symlink，
实际内容由 Go `io.CopyBuffer` 使用固定 256 KiB buffer 读取 source endpoint 并写入
destination endpoint。remote A→remote B 的字节不会进入 Vue state、WebView、Relay
frame 或第三台机器。

目标先写同目录 `.atterm-transfer-<uuid>.partial`，成功后原子 rename；失败和取消会
best-effort 清理 partial。冲突默认 `skip`，`replace` / `rename` 必须由用户显式选择。
unknown host key 只把弹窗展示的精确 `(host, fingerprint)` pair 回送一次，jump chain
逐 hop 重试。传输事件名为 `sftp:transfer-progress`；前端必须先订阅再调用
`ListFileTransfers`，并按 job id 合并，避免初始化窗口丢进度。该整条路径是本机 Wails
binding surface，`.github/scripts/check-plugin-fs-isolation.sh` 禁止 uplink/relay 引用。

## 会话生命周期

```
创建：NewSession → ptyhost.Open → AdoptSession → registry.Add → 通知 uplink
活跃：PTY 输出 → session.PushOut → fan-out（含 ringbuf 持久化）
关闭：
  本地原因（用户关 tab）：CloseSession → ptyhost.Close → PTY EOF → AdoptSession
                            读循环收 EOF → broadcast CLOSE → registry.Remove
  PTY 自然退出（exit）：同上
  uplink 断线：远程 mirror session 被 uplink_conn cleanup 移除（远程 attacher 收 CLOSE）
  app 退出：relayHost.Stop → 清所有 PTY + cancel uplink ctx
```

session 保留期：**仅 PTY 进程活动期间**。退出即丢弃 ringbuf。**不持久化到磁盘**（个人自托管定位）。

## 会话标识

每个 session 有三个标识：

| 字段 | 来源 | 用途 |
|------|------|------|
| `session_id` (UUIDv4) | `uuid.New()` 创建时生成 | 唯一身份；attach、去重、路由 |
| `host_id` | `~/.config/atterm/host_id` 或 `ATTERM_HOST_ID` | 机器粒度的归属（人类视角） |
| `host` / `user` | `os.Hostname()` / `user.Current()` | 人类可读展示 |

**关键约束**：
- 多实例同机：`host_id` 相同，`session_id` 独立 → 去重必须按 `session_id`
- session 在迁移/重启间不持久（PTY 退出即销毁）

**会话置顶跨重启迁移**：本机 pane 重启后 recovery 会拿到新 `session_id`；`desktop/frontend/src/composables/useRecoverySnapshot.ts::buildSnapshot` 现在对纯 local pane 也写 `session_id`（仅供 pin 迁移读，不触发 remote-rebind 分支），`App.vue::executeRestore` spawn 新 sid 后调 `useSessionPins.rename(oldSid, newSid)` 承接置顶状态。**sidebar-viewer on local host**（`p.remote===true` 但 `info.host_id===本机`）是第三种 pane 状态，其 `session_id` 属于另一实例的 relay，故意不参与该迁移——完整三态判定表见 [pinned-session-recovery-design.md](../superpowers/specs/2026-07-23-pinned-session-recovery-design.md) §4.1。

**同一 PTY 内 AI 恢复凭据 latest-generation-wins**：OSC 133 `C` 每报告一次顶层 `claude` / `codex` / `aider` 启动，desktop 就建立新的 resolver generation——包括 Claude→Codex、Codex→Claude 以及同 kind 新会话。新 generation 同步取消旧 resolver，并先通过 `recovery:ai-sid` 的空 `ai_session_id` 清掉旧恢复凭据；只有当前 generation 精确解析出的 SID 才能重新写入 recovery snapshot，旧 resolver 的迟到回调必须按 generation 丢弃。新 SID 抓不到时宁可恢复普通 shell，也不能回退到上一段 AI 对话。恢复注入产生的首次同 kind OSC 只确认已建立的恢复 generation，不重复清凭据/启动 resolver；该豁免只消费一次。

**Codex hook 按已确认 conversation 绑定反查，绝不信任 daemon 环境**：Codex managed app-server 是用户级共享 daemon；它启动的 hook 子进程继承的是 daemon 首次启动时某一个 PTY 的环境，因此 `ATTERM_SESSION_ID` 在多会话下不具备路由语义。`atterm-hook --agent codex` 不读取或发送该值；localhost HookServer 从每条 Codex payload 的内层 `session_id` 取得原生 conversation id，并只在当前 resolver generation 中找到唯一精确绑定时路由状态与 `SessionStart`。task state 最终写入时必须在 session 状态锁内再次校验同一 conversation 仍属于该 generation，关闭反查成功后 pane 切换 generation 的 TOCTOU 窗口。零匹配、多重匹配或最终校验失效都 fail closed，不得任选 pane，也不得覆盖恢复身份。恢复 pane 的初始精确 SID 与进程/rollout resolver 的精确结果可建立绑定；`SessionStart` 只能幂等确认既有绑定。Claude Code 仍由各 PTY 独立执行 hook，可继续使用 `ATTERM_SESSION_ID`。

**AGY 自动恢复还必须验证 conversation workspace**：recovery snapshot 携带的 AGY SID 在建立 generation binding 和注入 `agy --resume <sid>` 前，desktop 必须只读查询 AGY `conversation_summaries.db`，确认该 SID 的任一 `workspace_uris` 与 pane 保存的 cwd 精确匹配。SID/记录不存在、workspace 不匹配、metadata 缺失、损坏或不可读都清空本 generation 的恢复凭据并保留普通 shell，不自动换目录，也不把错误 SID 写回下一次快照。该校验只约束自动恢复；用户在终端里手动执行显式 `agy --resume <sid>` 仍由 process presence lock 确认实际归属。这样即使旧版本曾把同一 AGY conversation 错绑到多个 cwd，重启也不会继续放大污染。

**rollout/process resolver 是 Codex 绑定与内容流来源**：rollout 只记录 cwd，不记录 atterm `session_id`；多个 pane 同时在一个目录运行时，单靠“哪个 jsonl 刚创建/更新”会让多个 resolver 认领同一会话。Linux desktop 因此从 PTY shell PID 沿 `/proc` 子进程树查找实际打开的 `rollout-*.jsonl`，只在唯一匹配时写入 SID，并只把 rollout 最近用户消息用作旧版 Codex 的标题兜底。Codex managed app-server 可能在命令启动数分钟后、首次提交 prompt 时才物化 rollout，因此 resolver 跟随当前 generation 生命周期，不使用固定 30 秒超时；daemon fallback 只接受 `session_meta.payload.timestamp` 落在本 generation 启动窗口、cwd 匹配、未被认领且经过稳定窗口后仍唯一的 user rollout。旧 rollout 单纯 mtime/内容前进永远不是归属证据；缺逻辑启动时间、多候选，或该 generation 曾与同 cwd resolver 并发时都保持未解析。显式 `codex resume <sid>` 需先验证唯一 SID rollout 与 cwd，再直接建立 generation binding，不依赖后续文件变更；交互式 resume 选择器没有精确 SID 时不猜测。desktop 进程还必须在 generation 生命周期内维护唯一的 `cwd + Codex SID` 活跃认领：恢复已有 SID、显式 resume 和 process/rollout resolver 成功解析的 SID 都要同步认领，重复认领 fail closed，generation 取消或 PTY 关闭才释放。新版 Codex 通过 OSC 发布的生成式会话标题优先，rollout tracker 不得与它反复覆盖同一个 `Title` 字段。没有剩余唯一候选就保持未解析，遵守“抓不到优于抓错”。

## 当前能力边界

- **本地终端**：Wails 桌面壳、多 tab 与 1/2/4 pane、PTY 初始 winsize、滚动历史、
  工作区恢复、主题、链接/图片交互和手动验签更新均已进入稳定路径。
- **远程终端**：账户 Relay 的 lazy mirror、driver/viewer、断线续传、回放进度、
  legacy/compressed 双输出流、远程文件、按需输入历史和 Web Preview 已实现。
- **跨端前端**：桌面、Web 主入口和 Capacitor iOS 都挂载共享 `App.vue` / `TerminalView.vue`；
  平台差异收敛到 `platform/{wails,web,capacitor}.ts` 与少量 capability gate。
  终端首次加载在中央显示连接、历史回放（有总量时显示真实进度）、xterm 渲染状态；
  桌面 loopback WS proxy 先完成上游 DNS/TLS/鉴权，再打开本地 WebSocket，避免把网络等待显示成历史回放。
  恢复的远程 pane 在连接端点尚未就绪时显示连接状态、已等待时长和设置入口，
  根据已知配置区分初始化、暂停、未配置、需要登录及通道不可用，不再显示通用空面板。
  relay 空缓存的回放结束后，远程会话继续显示等待主机输出，直到首批内容写入 xterm。
  后续重连保留已有画面并显示角落状态。空格和按钮接管共用等待反馈，收到 driver META
  确认后结束；等待期间禁止重复请求，15 秒无确认则提示并恢复重试入口。
- **账户与安全**：OPAQUE、`account_key` E2EE、QR pairing、Web Push、Admin、SQLite/Postgres
  和多实例 realm/home routing 已实现。通用 outbound webhook 已退休，不得作为现役能力引用。
- **AI/SSH 工作台**：任务状态与摘要、AI 会话恢复、Quick/Snippet、输入历史、飞书、
  桌面挂件，以及 SSH 主机/密钥/转发/SFTP/导入链路已实现。
- **Peer 路径**：Peer Space、Quick Tunnel、Rendezvous、Pion direct route 与配置复制已实现，
  但官方 Rendezvous 部署、默认开启和真实 NAT/WebKit/iOS gate 仍以 `docs/roadmap.md` 为准。
- **未完成边界**：macOS notarization/Windows 代码签名、正式的单 session 分享授权、
  owner approve/revoke 控制权、审计日志和持久化命令级回放不属于当前稳定契约。

## 桌面端架构细节

```
desktop/main.go            创建 *App，wails.Run；OnStartup→app.startup，OnShutdown→app.shutdown
                           macOS-only: 自定义 NSMenu（保留 App + Edit role，不要 Window
                           submenu，让 ⌘W 留给前端）
                           var Version / UpdateVerifyPublicKey (ldflags 注入)
desktop/app.go             App 持有 *relayHost、*uplink、*configStore、*Updater
                           bindings 按 session/relay/update/pairing/diagnostics/
                           templates/SSH/plugin/pin 分组；
                           CloseSession sync 注销（cleanup() 同步调，notifyChange 立即
                           推 ANNOUNCE，不等 pty.Wait）；
                           CreatePairingToken 用当前 RelayURL + session token 调
                           `/api/pair/create`，前端拿到 token 渲染 QR；
                           Get/SetQuickTemplates 与 Get/SetSnippets 读写本机配置，
                           并通过 per-key prefs sync 推送可同步偏好；
                           GetDiagnostics / ExportDiagnostics 走 desktop/diagnostics.go
                           组装脱敏 payload + 平台 save dialog；
                           Get/SetPinnedSessionIds 读写 config.go::PinnedSessionIDs；
                           setStartupFatalError(msg, logPath) / GetStartupError() —
                           relay host 启动或日志初始化失败时不再 log.Fatalf 崩进程，
                           改记 startupFatal *StartupError{Fatal,Message,LogPath}
                           字段，webview 照常起来，前端 boot 末尾拉取展示可复制的
                           失败信息（红线 #19 + #35）
desktop/relay_host.go      启动 relay.NewServer + net.Listen("tcp","127.0.0.1:0")
                           NewSession 起 ptyhost、AdoptSession 到本地 server
                           watchCwd goroutine 每秒 readlink /proc/<pid>/cwd
                           Subscribe/UnsubscribeLocal/SendLocalInbound 给 uplink 用
desktop/uplink.go          连远程 /uplink，发 ANNOUNCE
                           收 STREAM_REQ → SubscribeLocal + 启 forwarder goroutine
                           收 STREAM_STOP → cancel forwarder
                           IN/RESIZE → host.SendLocalInbound
                           所有 conn.Write 通过单一 out channel + writer goroutine 串行化
desktop/relay_security.go  校验远程 relay URL；默认只允许非 loopback 使用 wss://，
                           用户在 Settings 打开 insecure mode 后才允许远程 ws://
desktop/updater.go         自动更新 state machine
                           Start(ctx)：boot 后 2s 跑首次 Check，之后 24h ticker
                           Check(force)：拉 api.github.com/repos/<repo>/releases/latest
                                          1h 缓存（force=true 旁路）；semver.Compare；
                                          prerelease 跳过；按 GOOS/GOARCH 选 asset +
                                          SHA256SUMS/SHA256SUMS.sig
                           Download(ctx)：流式下载到 ${UserCacheDir}/atterm/updates/
                                          <ver>-<asset>.partial → 校验 size →
                                          Ed25519 验签 SHA256SUMS → 校验 asset hash →
                                          atomic rename
                           InstallAndQuit()：取出 go:embed 的 install helper 到 cache，
                                              spawn detached（bash on POSIX，
                                              powershell on Windows），传 PID 让它等待
                                              我们退出，然后 wailsruntime.Quit
                           dev/empty Version 时整个 path 短路
desktop/scripts/           install-darwin.sh / install-linux.sh / install-windows.ps1
                           等 PID 退出（最多 30s, 0.5s 轮询）→ 解压到 tmp →
                           原子替换 → 平台特异收尾（macOS `xattr -dr quarantine`，
                           Linux `chmod +x`，Windows 重试 Move-Item 应对 file-lock 滞后）
                           → 重启新副本 → 清理临时文件。Windows 由原桌面用户
                           helper 等待提权 worker 完成替换后再重启；提权 worker
                           绝不启动 app，避免切换 `%APPDATA%` / Credential Manager
desktop/config.go          ~/.config/atterm/config.json 持久化，atomic write-temp-rename
                           读取/JSON 解析失败时经 StartupError 中止启动并拒绝写回，
                           只有文件不存在按合法首次启动处理
                           包含 RelayURL/RelayToken/AllowInsecureRelay +
                           AutoCheckUpdates *bool（nil = default true）+
                           LastCheckAt + SkipVersion（v0 reserved）
```

## Relay 启动安全

`cmd/atterm-relay` 是生产入口，默认 fail-closed：

- 用户账号和身份信息存储在 `internal/userstore`（SQLite 或 Postgres 双后端，由 `ATTERM_RELAY_DB_DRIVER=sqlite|postgres` 选择，DSN 走 `ATTERM_RELAY_DB_DSN`；SQLite 默认路径由 `--config-dir` 或 `ATTERM_RELAY_CONFIG_DIR` 指定）；密码走 OPAQUE，relay 永不接收明文密码（见 auth.md §12）；
- 监听 HTTP（`--addr :8080`，给反代后端 / loopback 开发）与 HTTPS（`--https-addr`，浏览器直连）。OPAQUE 用浏览器 WebCrypto，只在安全上下文（HTTPS/localhost）可用，故浏览器必须经 HTTPS 访问。**无自签回退**：开 `--https-addr` 必须提供真证书 `ATTERM_TLS_CERT/KEY`（缺失即 fatal，见 `buildTLSConfig`），否则在 `:8080` 前面挂 TLS 终止反代（Cloudflare/Caddy/nginx）（红线 #27）；
- 公网监听时必须设置 `ATTERM_BOOTSTRAP_ADMIN_EMAIL`（relay 启动打印一次性 claim token，操作员用它完成 OPAQUE 注册即获得 admin；**无 `ATTERM_BOOTSTRAP_ADMIN_PASSWORD`**），除非显式 `--dev-insecure`；
- 公网监听未设置 `--origins` / `ATTERM_ORIGINS` 时拒绝启动，除非显式 `--dev-insecure`；
- 默认返回 CSP/security headers，`web/` 项目代码只允许同源 script 和同源 stylesheet；CSP 额外允许 inline style 供 xterm.js 运行时布局样式，并预留 Cloudflare Web Analytics beacon 源（不允许应用代码引入 CDN 依赖）；Vue/xterm/Naive UI 等依赖由 Vite 打包为同源 assets，并由 PWA service worker 预缓存；
- 对 HTTP 请求和 WS upgrade 先按远端 IP 限流，鉴权成功后再按远端 IP + token hash 限流，并限制同一 key 的活跃 WS 连接数；
- 支持 owner 发布的 `remote_permission`（view/control/full），relay 和 desktop uplink 双重强制执行；
- runtime 配置持久化在 DB `relay_config` 表（`internal/userstore/relay_config.go`，singleton row），`/admin/api/*` 可运行时读写并热生效，无需重启（见下「运行时配置」）；`/admin/` API 需 admin 用户；
- `--dev-insecure` 只用于开发/可信内网，会打印明文传输/弱鉴权警告。

### 运行时配置（DB `relay_config` + 管理后台）

`relay.json` 已完全下线：`docker-compose.yml` 明确注释「no longer written or read」，仓库内 `internal/`、`cmd/` 下已无非测试引用。启动所需 env 已收窄到「核心」（bootstrap email、origins、DB 后端选择）；飞书、限流、Origin 白名单、直连信令、VAPID subject、详细日志等都下沉到 `internal/relay/admin_config.go` 的 `AdminConfig`，由 `/admin/api/config` 与 `/admin/api/feishu` 读写并热应用：

- **热生效（不重启）**：origins / debug 走 `Server` 上的 `atomic.Pointer`，直连信令走 `atomic.Bool`（关闭后只拒绝新的 `/direct-signal` upgrade）；限流走 `applyRuntimeLimits`（`ATTERM_RATE_LIMIT_PER_MINUTE` / `ATTERM_MAX_CONNECTIONS_PER_KEY` 例外，仍是 per-instance 进程内 map，改后需重启该实例）；飞书走 `Server.ApplyFeishuConfig`（运行时建/拆 secret cipher + handler，路由常注册后按原子 handler 门控，因为 `http.ServeMux` 不支持注销路由）。
- **范围化 DEBUG**：`debug` 是总开关，`debug_scopes` 决定生成哪些记录，可选 RFC3339 `debug_until` 到期后自动停止。`*` 只包含普通范围，永远不包含高敏感的 `payload`；后者必须显式选择。旧 `debug_payload` 字段只作为旧实例/旧客户端迁移入口保留。
- **客户端诊断同构**：桌面 Settings → Logging 将 `debug_enabled` / `debug_scopes` / `debug_until` 写入本机 `config.json` 并热应用。`state-sync` 记录 ANNOUNCE 发送或抑制原因，relay 同名 scope 记录 reconcile 与 LIST_RESP 的触发原因、会话数和 wire bytes；两端均不在该 scope 记录 title/cwd/command。
- **唯一因架构限制需重启**：VAPID subject（`webpush.Open` 启动时一次性消费）。
- **DB 在无 secret cipher 下也能打开**：字段加密 cipher 只在启用飞书时挂载（`userstore.SetSecretCipher`），所以 `ATTERM_FEISHU_ENCRYPT_KEY` 不再是启动必填——没配飞书的 relay 不会因缺密钥崩溃。
- **env→config 播种**：上述每个 env 在首次启动时若 `relay_config` 对应字段为空则写入一次（DB 值优先），之后管理后台是唯一可信源。
- 飞书主加密密钥有意持久化在 DB `relay_config.feishu_secret_key` 以保护 `users.db` 里的飞书凭据；admin GET 只回显末 4 位、绝不返回明文、绝不写日志；换 key 会让旧飞书绑定无法解密，故 PUT 默认拒绝轮换、需 `force:true`。详见 AGENTS.md 红线 #26。
- **多实例传播**：`internal/relay/config_refresh.go` 轮询 `relay_config.version`（默认 ~10s TTL），任一实例的 admin 改动会在这个窗口内同步到所有实例。

鉴权详情见协议规范 §鉴权（统一为 Bearer session token，admin 由 `users.is_admin` 决定）。

`internal/relay.NewServer(relay.Config{})` 作为库仍保留”不鉴权”语义（当 Resolver 和
Store 均为 nil 时），供本地 mini relay 或测试使用；不要把它等同于 `cmd/atterm-relay`
的生产默认行为。

## Rendezvous 启动安全

`cmd/atterm-rendezvous` 与 Relay 是两个独立进程和信任边界。它没有用户数据库，也不读取
Relay 配置：

- 直接公网监听必须提供 `ATTERM_RENDEZVOUS_TLS_CERT`、
  `ATTERM_RENDEZVOUS_TLS_KEY` 和 `ATTERM_RENDEZVOUS_ORIGINS`，TLS 最低版本为 1.3；
- TLS 终止反代使用 `--behind-tls-proxy`，此模式强制 `--addr` 为 loopback，防止明文后端被
  意外暴露；
- `--dev-insecure` 是唯一允许无证书、无 Origin allowlist 的模式；
- Origin 按完整 `scheme://host[:port]` 精确匹配，不信任 query/header 中的 token；无 Origin
  的原生客户端仍需完成设备 challenge；
- IP 只取 TCP remote address，不默认信任 `X-Forwarded-For`。反代部署需在反代层另做公网
  per-IP 限流，服务自身的 per-IP limit 此时是后端保护而非最终用户限流；
- shutdown 主动中止所有 WebSocket，且不落盘 presence、mailbox 或近期去重记录。

本机开发：

```bash
go run ./cmd/atterm-rendezvous --addr 127.0.0.1:8081 --dev-insecure
```

wire 契约、默认限额和隐私边界见 [protocol.md](./protocol.md) §Rendezvous v1。
官方/自建部署步骤与统一 contract runner 见
[部署 Rendezvous](../../site/docs/guide/deploy-rendezvous.md)。

## Rendezvous 发现与配置同步规划

`internal/peerdiscovery` 是 Rendezvous 与 Peer trust 之间的纯本地边界。它用当前 sync epoch key
派生 epoch 级 opaque topic 和 15 分钟轮换 presence，且只对当前 active memberships 的
current/previous/next slot 做反解。`internal/rendezvousclient` 每次 WebSocket 注册使用新的临时
P-256 challenge identity，因此服务看到的 registration public key 不是 durable Peer identity。

Rendezvous snapshot/online/offline 只能进入内存 reachability directory。Desktop 在
`desktop/peer_rendezvous_discovery.go` 规划拨号前重新读取 signed membership/revocation state 和
当前 epoch key，再把可达 peer 与 `peerstore.ConfigSyncPeers` 的 durable acknowledgement vector
连接起来。小 Space（active members <= 8）对全部可达 peer 做 anti-entropy；大 Space 每轮默认
最多 4 个，按本地 operation lag、last exchange 和 slot 轮换排序。由此 A/B/C 等小拓扑不需要
指定中心节点，大拓扑也不会让每个前台客户端同时拨所有成员。

discovery planner 本身只产出 config-sync target，不创建 terminal subscriber。Desktop 每 3 秒
把 target 映射成 config-only Pion attempt；该 attempt 使用保留的虚拟 session id 绑定握手
transcript，只接受配置记录，不查 terminal registry、不调用 `Session.Subscribe`，target 离线或
fanout 轮换时关闭。其下层 `internal/rendezvousclient/route.go` 在单条 presence WebSocket 上复用
多个 attempt，把 `open/authorized/offer/answer/ICE/error` 放入按 Peer pair 派生的
XChaCha20-Poly1305 信封，再接入 Stage 1 的 Pion transport。Rendezvous 只能看到 opaque
topic/presence/message id 和 ciphertext；membership token 只进入 DataChannel 内的第二次身份握手。

同一条加密 route 还承载分页的 `catalog_request/catalog_response`。Manual LAN 使用保留的 control
session transcript 承载同义的 `CATALOG_REQUEST/CATALOG_RESPONSE` record。host 在每次目录请求时重新按
active membership、撤销、双方 session scope、双方 permission ceiling 和 owner
`remote_permission` 过滤本机会话；目录查询不创建 Pion attempt 或 terminal subscriber。
Desktop 每 3 秒向当前可解析的 host presence 拉取目录，同时并行查询本地配置中的 Manual LAN
routes，把成功结果缓存为
`session_id -> Peer route`，并以 session id 为权威和 Relay 会话合并到侧栏；同一 session 同时存在
时 Relay 条目覆盖 Peer 条目。用户点开 Peer-only 条目后，renderer 只把 session id、replay cursor
和 client instance id 交给 Go，Go 从缓存取 route、从 Peer store 重读 identity/membership/scope，
再经 Pion attach。该 pane 不打开 Relay `/client` WebSocket，也不提供 Relay fallback。图片/文件粘贴复用现有 `PASTE_IMAGE` / `PASTE_FILE` frame，只在 Peer route ready、
当前 pane 是 driver 且双方 membership/session scope 与 owner policy 的 effective permission 都为
`full` 时开放；owner host 在入 session 队列前重新验证 active membership、当前 route lease、driver、
payload JSON/MIME 与 10 MiB binary 上限。

Peer 文件浏览复用 `FS_REQUEST` / `FS_RESPONSE` / `FS_EVENT` 和同一份 File Explorer UI，但 payload
不叠加 Relay `account_key`：单段 plaintext FS JSON 由 Peer record layer 整体加密。每条 authenticated
attempt 持有独立 `remoteFS`、4-request worker budget 和 watch 生命周期；host 对每个请求重验 exact
active membership、双方 session scope、owner 当前 `full` policy 与 route lease，覆盖 renderer 的
`client_id`，并在发送 response/event 前再次重验。普通 CRUD/watch 不要求 driver，`open_external`
要求当前 subscriber 是 driver；read/write 保留 5 MiB hard cap。route replacement/close 会取消 worker
输出并关闭 watcher，旧 generation 的迟到 response/event 不进入新 route。Peer record 已端到端加密，
所以允许读取 `.env*`；通用 policy 仍恒拒 `.ssh` / `.gnupg` / `.aws`。

Peer Web Preview 复用 `SERVICE_OPEN` / `SERVICE_OPENED` / `SERVICE_CLOSE` 控制帧，但 request 的
`peer_fields` 已由 Peer record E2EE 保护，禁止携带 Relay host ticket/sealed account envelope。
成功后本机 gateway 通过 opaque native attempt id 注册 service；TCP open/data/close 使用独立
`RecordService`，不会进入 terminal frame、FS/config callback 或 PTY subscriber。Direct Pion 与
Quick Tunnel WSS 使用同一 codec，WSS 的 service queue 位于 terminal 与 config 优先级之间。
每 route 4 个 service、每 service 16 条连接、每端双向累计 512 MiB；owner 每条消息都重验 current
route/full/driver，降权、driver 丢失、detach 和 route replacement 均关闭 service state。

Session Profiles 与桌面/mobile/Peer 的 Profile 创建入口已移除。混合版本部署中，Relay
保留已退休 `SESSION_CREATE` / `SESSION_CREATED`（`0x3b/0x3c`）路由；authenticated Peer
保留旧 terminal anchor / control-only route 的最小拒绝 responder（record kinds `0x10/0x11`）。
当前 host 在原有授权边界内对有效旧请求立即返回关联 `request_id` 的 `feature_removed`，
永不解析 Profile 或 fork。新客户端只发现和 attach 已有远程会话，不发起该旧请求。

旧 `profiles_encrypted` 偏好值仅为旧 batch 兼容由 Relay 接受和存储，当前客户端不读写；
AAD `0xF1` 与旧 collections `profiles` / `profile_config` / `profile_env` 永久保留为退休标识，
不进入当前 app-config 投影或执行路径。完整兼容契约见 [protocol.md](./protocol.md#retired-remote-session-create-session_create-0x3b--session_created-0x3c)。

同一 native Peer transport API 接受 `direct`、`lan` 和 `quick_tunnel` route kind，但 renderer 不提供 URL、
membership token 或任何 Relay/account credential。首次加入成功后，Go 只在内存保留已验签 bundle
中的 Quick Tunnel URL、签发 Peer 和到期时间；Manual LAN host/port 则按 issuer
`SHA256:<peer_id>` 指纹写入本地配置，用户可编辑或删除。使用任一路径前都会再次确认该 Peer 仍在
当前 deny-wins active membership 集合中，并要求目标 session 已由 Rendezvous 或 Manual LAN 的
authenticated catalog 发现。WSS 路径复用相同的
membership handshake、加密 terminal/config records 和 subscriber 生命周期。默认 route 仍是
direct；Rendezvous 可用时对应 Pion，否则 Manual LAN catalog entry 解析为 LAN WSS。已有成员可在 Settings 手动导入无 ticket 的 signed
reconnect bundle；Desktop 要求 bundle 属于当前 genesis、issuer 的精确 membership token 仍在
deny-wins active set 中，再原子替换仅存在 Go 内存的 Quick Tunnel route，并新增或替换本地持久化
的 Manual LAN route。新 bundle 不含 Quick Tunnel 时会删除该 issuer 的旧 Quick Tunnel route，
但不会隐式删除用户保存的 Manual LAN endpoint。当前 Rendezvous catalog 已提供可选 v2 能力探测：
`catalog_request_routes/catalog_response_routes` 在 pairwise encrypted catalog 第一页携带最新 signed
member reconnect bundle；旧 host 忽略探测，client 在 750 ms 后回退 v1 并缓存该能力结果。Desktop
先按现有 session scope/permission 验证目录，再独立验证 bundle 的 current genesis、精确 active
issuer membership 与目标 Peer ID，成功后原子替换或删除该 issuer 的内存 route。v1 fallback 不改
已有 route，Quick Tunnel URL/token 不落盘，任何 endpoint 都不进入 renderer、日志或诊断。Peer terminal 重连失败且目标 session
仍在已认证目录中时，renderer 只能查询 `direct/lan/quick_tunnel` 可用性布尔值。对 ICE、Rendezvous
可达性、timeout 或已建立 route 断开等可恢复故障，client 最多等待该本地查询 1 秒；若 Go 重新
确认 signed Quick Tunnel hint 或本地已验证 Manual LAN route 有效，就携带同一 client instance 与
last committed OUT seq 自动 handover 到对应 WSS route。认证、协议、backpressure 错误不允许换路降级。切到 Quick Tunnel 后至少稳定 30 秒才会
重新查询 Direct；失败以 30 秒到 5 分钟指数冷却。Direct 候选沿用相同 identity/cursor，host 通过
replacing subscriber 原子迁移 lease，client 在 `DIRECT_READY` 前冻结写入并对双路 OUT 按 seq 去重；
候选失败时关闭旧路并按 cursor 重连 Quick Tunnel，避免把输入异步排入已被 host 撤权的 transport。
用户仍可显式选择 Quick Tunnel。host 侧为 Quick Tunnel WSS 与
Rendezvous Pion 共用 authenticated Peer route
lease，按 `(remote_peer_id, session_id, client_instance_id)` 原子迁移 terminal subscriber 和 driver；
新 route 完成授权重验与 replay catch-up 后才接管，旧 route 随即失去 terminal/config 写权限，
且迟到 close 不会释放新 lease。不同客户端实例仍可独立订阅同一 session。Relay-account 与 Peer
principal 之间的自动选路仍属于后续工作。

Desktop 的 `peer_rendezvous_lifecycle.go` 在已有 Peer Space 且本机启用 Rendezvous 时维护 host
registration：单次注册最多等待 10 秒，失败以 500 ms 到 8 s 退避，连接断开和 15 分钟
presence 轮换都会重建。运行状态只向 renderer 投影 mode、service origin、状态、最近注册时间、
注册耗时、opaque presence 数量和稳定错误码；topic、presence id、Peer id 与信令 payload 不进入
Settings 或诊断导出。
`peer_rendezvous_route.go` 只把 active membership 解析出的 presence 交给 route adapter，并与
Quick Tunnel 共用 `peerHostRuntime`，所以 session scope、effective permission、周期撤销检查、
单 terminal subscriber 和 `peerConfigChannel` 的规则完全相同。成员撤销会先更新 governance/
epoch，再重建 registration，使旧 topic/presence 与既有 attempt 一起失效。

用户可为这条 Pion route 单独配置外部 TURN。Rendezvous 仍只传递 pairwise-encrypted signaling，
不提供也不代理 TURN；Desktop 把 STUN 与带密码的 TURN 分成独立 `ICEServer` 注入 Pion。TURN 地址和
用户名只保存在本机配置，密码进入系统钥匙串，三者都不参与 Relay prefs、Peer config replication
或配置导出。ICE 最终选中 `relay` candidate 时 UI 明示 `TURN relay`，但 membership handshake、
permission 和 encrypted record layer 不变；TURN 只能观察端点 IP、时序与密文流量。

Manual LAN listener 是独立、显式启用的本地能力：IPv4/hostname advertised host 绑定
`tcp4 0.0.0.0:<port>`，显式 IPv6 host 绑定 `tcp6 [::]:<port>`，并在 signed bundle 中发布用户填写的
host；IPv6 literal 使用 bracketed URL，link-local 地址保留接口 zone。停止 Quick Tunnel 不影响它。保存的 host/port 只提供 reachability，设备
指纹必须精确绑定当前 active membership，随后仍执行四步 membership handshake 和 encrypted record
layer。LAN control route 可做配置 anti-entropy 与 filtered catalog，但不会创建 PTY subscriber、driver、
文件 worker 或 Preview service。只启用 Manual LAN 时，邀请核销、目录、同步和终端 attach 均不访问
Relay、Rendezvous、STUN、Cloudflare 或其它公网服务。

Desktop 还提供本机持久化的 `peer_lan_only` 路由策略。启用时先成功停止已运行的 Quick
Tunnel，随后提交策略，并关闭现有 Peer client 与 Rendezvous lifecycle；之后 Quick Tunnel
启动、Rendezvous 注册/重连、Direct Pion 与缓存 Quick Tunnel route 都在 Go 边界 fail closed。
Manual LAN listener、mDNS、已验证手动地址、邀请核销、catalog 与 config anti-entropy 继续工作。
关闭策略会用原有配置恢复 Rendezvous，策略切换不会删除 Rendezvous/STUN/TURN/Quick Tunnel
设置。该策略只约束 Peer reachability；Relay 账户路径独立，若用户希望整个应用不连接账户
Relay，必须另行暂停 Relay。它也不宣称阻止更新、飞书或其它非 Peer HTTP 流量。

同一 listener 可由用户额外开启 mDNS/DNS-SD 自动发现。Desktop 以 `_atterm-peer._tcp` 发布当前
sync epoch 派生的短期 opaque tag 和 IPv4 A 或 IPv6 AAAA listener metadata；link-local IPv6 responder
只绑定 configured zone 对应接口，浏览端保留接收接口 zone。不发布 `peer_id`、Space ID、设备指纹、
membership、凭证或 endpoint token；浏览结果只在进程内存中存在。客户端只把能映射到当前 active
membership 的 tag 转为候选地址，未知/旧 epoch tag 直接忽略，且本机已保存的 Manual LAN route 优先。
mDNS 是不可信 reachability hint，不改变四步 membership handshake、identity 校验、授权重验或 encrypted
record layer；伪造 responder 最多把连接导向错误 endpoint，握手必须 fail closed。mDNS 发布或浏览失败
不关闭 LAN listener，也不影响手动地址、Quick Tunnel、Rendezvous、Relay 或本地 terminal。

Rendezvous 生命周期是附加能力：启动或重连失败不阻塞桌面启动，本地 terminal、Relay、Manual LAN 与 Quick
Tunnel 不读取它的状态。成员 reconnect bundle 可发布 Quick Tunnel、Rendezvous、Manual LAN 的任意
可用组合；首次 invitation redemption 需要 Quick Tunnel 或 Manual LAN，不能只靠 Rendezvous。自动规划会为可达成员建立
config-only Pion 通道，Settings 的手动同步则在所有已完成 membership handshake 的 terminal 或
config-only channel 上重新发送 inventory；无认证通道时明确失败。两条路径都不创建 terminal
subscriber 或隐藏的中心上传路径。成员目录中的“最近直连交换”来自各设备持久化的
`ConfigSyncPeers.LastExchangeAt`，不是 Rendezvous 提供的在线/last-seen 权威状态。

无账户 Peer 路径的流量统计保存在每台桌面设备本地的 `peer-traffic.json`，不依赖 Relay
账户或中心采集。计量点位于 membership handshake 之后的 encrypted record layer：Pion
DataChannel、Quick Tunnel WSS 和 Manual LAN WSS 只在 record 成功发送，或 AEAD 验证并确认
为 data record 后，累计密文 record 的方向、字节数和条数。握手、Rendezvous/ICE 信令、失败
写入以及底层 IP/SCTP/WebSocket 开销不计入，因此该指标用于比较 atterm Peer 有效传输量，
不是网络账单值。v2 数据按 UTC 绝对 15 分钟桶和 `direct` / `quick_tunnel` / `lan` / `gateway` 路由类别聚合，
保留 180 天；v1 UTC 日行只作为历史兼容保留，不参与账号时区重切日。存储不写入 Peer ID、session ID、IP、endpoint、membership 或凭证。共享 host WSS
handler 同时服务 Quick Tunnel 与 Manual LAN，无法可靠区分来源时使用 `gateway`，不伪造路由
精度。Desktop 的 `GetPeerTraffic(from,to)` 提供最多 90 个 UTC 日的只读查询并在返回前原子落盘；
应用正常关闭时也会尽力 flush，失败不阻塞本地终端或关闭流程。`GetPeerTrafficInTimeZone` 只从 v2 绝对桶按账号时区聚合。

## Relay 多实例架构

跨机 HA / 就近节点路由通过 realm identity + instance registry 实现：

- **realm identity**：`internal/userstore/realm.go` 的 `relay_realm_state`（singleton
  row）持有整个集群共享的 `realm_id`，首次启动生成、永不变，直接影响 E2EE
  `account_key` 派生——同一物理集群的所有实例必须共享同一 realm，`realm_id` 只从 DB
  读、不接受 env 覆盖。
- **instance heartbeat**：每个实例通过 `ATTERM_RELAY_INSTANCE_PUBLIC_URL` 声明自己的
  外部可达 URL，定期心跳写入 `internal/userstore/relay_instances.go` 的
  `relay_instances` 表；活跃实例列表直接从该表读（`ListActiveInstances`），由
  `internal/relay/node_home.go` 消费做路由。
- **home_instance 路由**：`internal/relay/node_home.go::resolveHomeInstanceURL` 按用户
  的 `home_instance_url` 偏好字段返回登录后应连的实例（未设置则任选一个活跃实例）。
  登录响应（`internal/relay/opaque_auth.go`）在 `AUTH_INFO` 之外额外下发 `realm_id` +
  `home_instance_url` 两个字段（走 HTTP 登录响应而非帧协议，详见 auth.md §登录）；
  客户端拿到 `home_instance_url` 后自行发起 reconnect。`PUT /api/me/home` 可改用户偏好，
  `GET /api/nodes` 返回活跃实例列表供节点切换 UI 使用。
- **配置传播**：多实例场景下所有实例指向同一外部 Postgres，`relay_config` 变更靠上文
  §运行时配置 的版本轮询扩散；除 realm/config 外没有实例间直连或 gossip。

改这部分代码时请同步更新本节与 AGENTS.md 红线 #33、auth.md §登录响应字段。

## 远程权限与 admin 配置

远程权限由拥有 PTY 的 desktop app 决定。Settings 中的默认权限会写入
`desktop/config.go`，`desktop/uplink.go` 在 `ANNOUNCE` 的每个 `SessionInfo`
里发布 `remote_permission`。远端 relay 计算 principal scope 与 owner 权限的交集：
session token 始终是 write scope；但不能超过 owner 发布的 view/control/full。

relay admin 配置（`AdminConfig` / DB `relay_config`）覆盖运维场景：rate limit、连接数、Origin 白名单、直连信令、范围化 DEBUG（含自动过期），以及飞书集成（开关 + 加密密钥 + base URL）。改动经 `/admin/api/config` 与 `/admin/api/feishu` 热生效（见上「运行时配置」）。用户账号管理（邀请、用户列表、提权）通过 `/admin/api/*` 端点操作，凭证为 admin user 的 session token（`user.is_admin=true`）。前端对应 `desktop/frontend/src/components/admin/{Config,FeishuConfig,Users,Invitations}.vue`：admin 面板由主 `App.vue` 内嵌为 `AdminPanel.vue` 主区域视图，经 TabBar admin 按钮切换渲染，不再是独立的 `web/src/admin/` MPA entry / `admin.html`。

## 前端架构细节

```
desktop/frontend/src/
├── main.ts                Wails 入口；通过 bootstrapApp 挂载共享 App.vue
├── main.web.ts            Browser 入口；注入 web Platform 后挂载同一 App.vue
├── main.capacitor.ts      Capacitor 入口；注入 native Platform/prefs sync 后挂载同一 App.vue
├── App.vue                双源轮询：local + remote /api/sessions；
                           tabs 模型：每 tab 持 layout (single/vertical/horizontal/grid2x2)
                           + panes[]；boot 时挂 measure probe（FitAddon proposeDimensions）
                           预测 PTY cols/rows，避免开局 SIGWINCH；⚙ 按钮 dot badge
                           跟着 update state.available || ready；mainView 在 terminal /
                           desktop-only SFTP / admin 三个顶层视图间互斥切换
├── components/
│   ├── TabBar.vue         tab 编号 + layout icon + active pane session 标题
│   ├── TerminalView.vue   xterm.js + FitAddon；多实例 v-show 切换；
│                          rAF 兜底 fit 处理 layout 时序竞态；focused prop 描边；
│                          expectedCols/Rows = SessionInfo.cols/rows，相同时跳过
│                          初始 RESIZE（远端 attach 不打扰）；browser/web 下额外
│                          渲染 aux key row（Enter/Esc/Tab/Ctrl-C/Ctrl-D/方向键）
│                          与图片/文件 hidden input，发送 PASTE_IMAGE/PASTE_FILE
│                          时要求 attached + driver + remote_permission=full；
│                          remote 输出协商压缩流并在解密后解码；可选后台暂停
│                          通过 subscription-active + transfer drain 控制 suspend；
│                          pane 内按需打开本 session 的输入历史
│   ├── PaneGrid.vue       CSS Grid 渲染 1/2/4 cell；远程 pane 右上角 cast badge
│                          + close-pane × 同行 flex 布局；close 按钮 mousedown
│                          不冒泡，避免先激活其它 pane 再关错目标；saved-host SSH
│                          按 SessionInfo 建连快照逐字段合并主题/字体/字号，theme
│                          只作用于 terminal pane，不改变 App chrome
│   ├── SettingsDialog.vue relay 配置 + Updates 区（current / latest / 进度 /
│                          autocheck toggle / release notes / 三个按钮）
│   ├── SettingsTemplates.vue Quick / Snippet 两类命令的编辑、转换和同步状态
│   ├── ConfirmInstallDialog.vue force install & restart 确认弹窗，列出会被
│                                 终止的本地 session 数 + 远端 detach 数
│   ├── RemoteSessionsDialog.vue cast 面板：以 tab 形式打开远端 session
│   ├── SessionInputHistoryPanel.vue 当前 pane 输入历史；本地直接读，远端走
│   │                                  request/response + E2EE，支持图文复制
│   ├── AdminPanel.vue     主 App 内嵌管理视图；桌面宽导航 + 窄屏横向 tabs
│   ├── sftp/              固定顶层双 pane 工作区、来源选择、冲突确认与任务队列；
│   │                      pane 独立选择 local / saved SSH host
│   ├── TaskSidebar.vue    会话侧栏容器：header 内联 `<input type="search">`
│                          （`Cmd/Ctrl+Shift+F` focus，`Esc` 清空）+ `defineExpose({
│                          focusSearch })`；`.title` ellipsis 应对窄侧栏
│   ├── TaskGroupedList.vue 虚拟 📌 pinned 分组渲染 + 折叠组（既有
│                          `useCollapsedGroups` 模式）+ `matchesSession`
│                          搜索过滤（含完成折叠一并过滤）+ 空态提示
│                          `[data-test="search-empty"]`；相对活动时间由各行
│                          `LastOutputIndicator` 按分钟/小时/天文案边界调度，
│                          不用列表级秒钟驱动全部行重算
│   └── SessionRowMenu.vue 右键会话行菜单：fixed-positioned popover，
│                          Esc/focusout/空白点自关，viewport 溢出翻转
├── composables/
│   ├── useTerminalShortcuts.ts document 级 capture-phase keydown router
│   │                          匹配 e.code（KeyN/KeyW/KeyT/Bracket{Left,Right}）
│   │                          避开 macOS Option-letter dead key 的 e.key 陷阱
│   ├── useSessionPins.ts  module-level `pinnedIds: Ref<Set<string>>` 共享状态
│   │                      + `pin/unpin/toggle/rename/flushNow`（300ms debounce
│   │                      持久化到 `desktop/config.go::PinnedSessionIDs`）
│   ├── useCollapsedGroups.ts 侧栏分组折叠状态（`useSessionPins` 沿用同一
│   │                          module-level ref 共享模式）
│   ├── useTerminalSubscriptionActive.ts remote pane 的 active/visibility
│   │                                    订阅策略；传输 drain 后才暂停
│   └── useRecoverySnapshot.ts snapshot 写盘 + `buildSnapshot` 携带
│                              pin 迁移用的 `session_id`（见「会话标识」节）
├── lib/
│   ├── types.ts           LayoutKind/Pane/Tab/SplitDir/FocusDir
│   ├── layout.ts          transitionLayout / closePane / focusNeighbor 纯函数
│                          （27 单测，TDD）
│   ├── proto.ts           帧编解码（与 web/src/shared/ws/protocol.ts 保持协议常量同步）
│   ├── connection.ts      SessionConnection：WS attach + 重连 + 续传 +
│                          sendResize 队列（WS 还在 CONNECTING 时缓存，ws.onopen
│                          跟在 ATTACH 帧后 flush）+ compressed stream 协商 +
│                          输入历史与文件传输 request 路由
│   ├── terminalCompression.ts 解密后的 codec header 校验与流式解压
│   ├── transferActivity.ts 文件/图片/FS transaction 活跃计数和 drain
│   ├── sessionMatch.ts    `matchesSession(session, q)` 纯函数：title/cwd/
│                          current_command case-insensitive substring；`q`
│                          由调用方预先 trim + lowercase
│   ├── shortcutBindings.ts `sidebar.focus-search`（默认 `Mod+KeyF`）等
│                           快捷键 action 绑定表
│   └── api/               按领域封装 Wails bindings；generated import 只留在
│                          platform/wails.ts 与 API 边界
├── platform/              Wails / Capacitor / browser adapter；App 只依赖
│                          `usePlatform()`，不要在其它目录直接 import wailsjs
├── plugins/               右侧插件槽：fileExplorer（本地/远程双源切换 +
│                          编辑 + CRUD + 回收站，受 `remote_permission=full`
│                          门控远程侧）/ deskWidget（主进程投影到独立挂件）/
│                          translate
└── i18n/                  desktop 前端中英 messages + useI18n()
```

File Explorer 的数据源边界统一由 `FileSystemBridge` 表达。本机桥通过可选能力
`revealInOS?(path)` 声明路径属于当前桌面 OS，可在系统文件管理器中定位；remote-session
与 SFTP bridge 不实现该能力，因此文件树和编辑器只按能力是否存在展示入口，不按
`identity` 猜测来源。终端的同类入口还必须同时满足本机会话、desktop `pluginHost` 可用
以及命中非 HTTP 的可解析路径，远程路径不得提交给本机文件管理器。

saved-host SSH 的 alias 与 `terminal_appearance` 随 `ssh_hosts_encrypted` 同步，但连接
建立后会深拷贝进该 session 的 metadata。relay 账号路径把两者放进
`SessionInfo.sealed`；Peer 目录路径放进 pairwise-encrypted catalog。两条路径都只发布
建连快照，因此 host 编辑不会让已打开 pane 的名称或外观突变。

`web/` 前端同样是 Vue 3 + TypeScript，Vite 多入口构建，但**主页面不再是独立实现**：`index.html`
挂载的是桌面同一份 `App.vue`（tabs/panes/侧栏/设置全部复用，见上一节），只有登录前后的少数独立
小页面还是各自的 MPA entry：

```
web/src/
├── main-web.ts            index.html 入口：仅 `import
│                          '../../desktop/frontend/src/main.web.ts'`
│                          （相对路径 import 而非 <script src>，因为 Vite/浏览器
│                          都会把 index.html script 标签的 "../.." 路径钳制在
│                          server root；同源模块 import 则会被 Vite 解析走
│                          `/@fs/` 机制，见 main-web.ts 顶部注释）
├── login/ signup/ setup/  auth 与移动 relay bootstrap（独立小页面，非 App.vue）
├── firstrun/              首次运行引导页
└── shared/                api clients、ws protocol、i18n、Naive theme、
                           `sync/prefsSync.ts`（web 侧 `PrefsSyncEngine`，见下）
```

`web/src/main/`、`web/src/settings/`、`web/src/admin/` 不再承载主体验；不要在这些路径复活第二套会话列表、设置页或管理后台。需要补 web-only 行为时，优先在 `desktop/frontend/src/platform/web.ts` 实现 `Platform` bridge，或在共享组件里用 `platform.caps` 做能力分支。

`desktop/frontend/src/main.web.ts` + `desktop/frontend/src/platform/web.ts` 是浏览器桥接层：
`platform/web.ts` 用 `localStorage` + 同源 `apiFetch` 实现 `Platform` 接口，让同一份
`App.vue` 无需 Wails runtime 也能运行。Capacitor 同样通过 `main.capacitor.ts` +
`platform/capacitor.ts` 挂载共享 App；平台特异的登录、安全存储、二维码、Web Preview、
剪贴板和文件选择都留在 adapter/capability 边界。共享组件不得直接 import `wailsjs/*`。

**pin 跨端同步**：`useSessionPins` 的 pin 变更（web 侧存 `localStorage`
key `atterm.pinned_session_ids.value`）触发 `platform/web.ts::sessions.setPins` →
`@webshared/sync/prefsSync.ts::notifyLocalChange('pinned_session_ids')` 标记该 key
dirty；`PrefsSyncEngine`（`web/src/shared/sync/prefsSync.ts`，逻辑镜像
`desktop/frontend/src/lib/prefsSync.ts`）按 per-key `updated_at` 做 LWW pull/push，
经 `PUT/GET /api/me/preferences` 与 relay 上的 `internal/prefssync` 交换；其它客户端
（桌面 `desktop/prefssync_adapter.go`、移动端）下一次 pull tick 拿到新值后触发
`prefs:changed` 事件，侧栏据此重新分组。

## 移动端架构（Capacitor）

```
mobile/                                   Capacitor 壳（capacitor.config.json + Xcode 工程）
├── package.json                          Capacitor plugin 依赖（cap sync 扫这里！）
├── capacitor.config.json                 appId / webDir = www
├── scripts/sync-web.mjs                  build desktop/frontend:capacitor + 复制到 www
└── ios/App/                              Xcode 工程
    ├── App/MainViewController.swift      CAPBridgeViewController 子类，
    │                                     capacitorDidLoad() 里
    │                                     bridge?.registerPluginInstance(...)
    ├── App/Plugins/AttermSecureStorage/  Keychain
    ├── App/Plugins/AttermQRScanner/      QR pairing
    ├── App/Plugins/AttermServicePreview/ 本机 preview bridge
    │                                     三者均需 CAPBridgedPlugin conformance
    ├── App/Info.plist                    NSCameraUsageDescription /
    │                                     NSPhotoLibraryUsageDescription /
    │                                     NSPhotoLibraryAddUsageDescription
    ├── App/capacitor.config.json         cap sync 生成的 packageClassList
    └── CapApp-SPM/Package.swift          cap sync 生成的 SPM 依赖列表

desktop/frontend/src/
├── main.capacitor.ts                     Capacitor 入口；启动调
│                                          Keyboard.setAccessoryBarVisible(false)，
│                                          安装 Capacitor prefs sync，挂载共享 App.vue
├── platform/capacitor.ts                 relay auth、Keychain、QR、文件/图片、
│                                          preview 与本地偏好的 Platform adapter
├── components/SettingsAccount.vue        登录、退出、扫码配对
├── components/SettingsPairingConsume.vue pairing token 消费与 auth-restored 事件
├── components/SettingsSSHHostsMobile.vue SSH 设置的窄屏入口
└── components/TerminalView.vue           桌面/Web/iOS 共用 xterm、AUX、模板、IME、
                                           ResizeObserver、viewer 尺寸与 paste gate
```

Capacitor 不维护第二套 `MobileApp` / `MobileTerminal` / `MobileSettings`。窄屏布局由
共享 `App.vue`、`SettingsDialog.vue`、`PaneGrid.vue` 和 `TerminalView.vue` 的响应式样式
负责；移动端差异必须通过 `platform.caps` 或 native adapter 表达，不能复制业务组件。

**Plugin 注册三件套（红线 #15）**：

1. **TS 端 import**：装到 `desktop/frontend/package.json`，import 解析。
2. **Native 端注册**：**同时**装到 `mobile/package.json`，`cap sync` 才扫得到，
   写进 `mobile/ios/App/App/capacitor.config.json` 的 `packageClassList` 与
   `mobile/ios/App/CapApp-SPM/Package.swift` 的 dependencies。
3. **自定义 plugin 还要**：Swift 类 conform `CAPBridgedPlugin`（设
   `identifier` / `jsName` / `pluginMethods`），并在 `MainViewController.capacitorDidLoad()`
   里 `bridge?.registerPluginInstance(...)`。

`mobile/package.json` 的 `ios:open` script 已自动串 `npm install + cap sync`。

**事件总线（同进程 pub/sub，`platform.events`）**：

- `quickTemplates:changed`：共享 `SettingsTemplates` 保存 Quick/Snippet 或导入完成后发出，
  所有已挂载 `TerminalView` 重新加载模板栏。
- `mobile:shortcutsChanged`：保留给 Capacitor aux-key 兼容路径；共享 `TerminalView` 同时订阅
  两个事件，避免设置页往返时 active session 未变化而快捷栏不刷新。
- `prefs:changed` / `prefs:remote-changed`：账号偏好 pull 或远端通知后刷新 pin、模板、
  Snippet、语言等可同步投影；设备本地 capability 和凭据不参与同步。

## Demo 站点（site/）

`site/` 是发布到 GitHub Pages（<https://attson.github.io/atterm/>）的 VitePress 站点：既是面向用户的文档站（`docs/guide/*`），也在首页嵌入**真实**的 `desktop/frontend/src/App.vue` 作为交互 demo。demo 复用桌面前端 + `web/src/shared` 源码（Vite alias 接入，**零侵入**），所有后端由 mock 层实现（Platform / WebSocket 帧 / 文件系统三处拦截），访客无需本地 relay 即可体验会话切换、终端回放、交互输入、文件浏览。demo 是生产系统之外的展示层，与 relay/desktop 运行态完全隔离。完整设计见 [site.md](./site.md)。

## 跨进程时序细节

本地 `/client-sessions` 仍推送完整 `LIST_RESP` 快照，但纯 OUT 活动在 registry
边界跨 session 全局合并：首个活动立即通知，同一 1 秒窗口保留一次 trailing 通知；
新增/删除、任务状态、命令、标题、cwd、unread 等语义变化不等待该窗口。前端收到
完整快照后按 `session_id` 比较完整 `SessionInfo`，内容未变的行复用原对象，只有真实
变化的行替换对象。该本地列表路径不依赖 uplink 状态。

ANNOUNCE 全量快照：每次发都覆盖 relay 的 mirror manifest，无 diff 协议。心跳 30s + 事件驱动；仅 `LastOutputAt` 变化的本地列表刷新合并到下一次 30s 心跳，避免 3s UI freshness 通知升级成全量远程 manifest。relay 端连接断开时清空该 host 全部 mirror sessions（registry.Remove → broadcast CLOSE 给当前 attachers）。mirror 的 task state 以 host 的 ANNOUNCE/META 为权威，不在 relay 上重复运行 silence heuristic。

OUT 帧 `seq` u64：从 1 开始单调递增，不在 reattach/reconnect 时重置。客户端 ATTACH(since_seq=N) 时 relay 从 ringbuf 取 `seq > N` 的帧补发；如果 ringbuf 已驱逐 N，relay 发 `OUT(seq=0, "\x1b[2J\x1b[H")` 表示截断后重放当前所有 history。

写入 WebSocket 必须串行：`nhooyr.io/websocket` 的 Write 不允许并发。每个连接持有一个 `out chan proto.Frame`，单 writer goroutine drain 之；ANNOUNCE/STREAM_REQUEST/STREAM_STOP/OUT/META 等所有帧都要走这个 channel。

uplink 注册表清理：relay 端 `internal/relay/uplink_conn.go` 的 writer goroutine 跑 25s ping。Ping 失败 → writer return → `defer cancelConn()` 触发 reader 上下文取消 → reader 解阻塞 → handleUplink 的 deferred `cleanup()` 删掉该连接对应的全部 mirror sessions。35s 内孤儿不再泄漏（替代 OS-level TCP keepalive 的分钟级超时）。

## 自动更新

```
boot →
  Updater.Start(ctx)（受 cfg.AutoCheckUpdatesOrDefault() 门控）
    ├─ 2s 后 Check(force=false)
    └─ 24h ticker

用户在 Settings → Updates 点 "Check now" →
  CheckUpdate() → Check(force=true)（绕过 1h 缓存）

发现新版（state.Available=true）→
  ⚙ badge dot 亮（App.vue 5s poll GetUpdateState 维持）
  Settings 显示 "<version> available · [Download]"

用户点 Download →
  StartDownload() → fetch asset → ${UserCacheDir}/atterm/updates/<ver>-<asset>.partial
  → size 校验 → 验证 SHA256SUMS.sig → 校验 asset SHA256 → atomic rename
  → state.Ready=true → 按钮变 "Force install & restart"

用户点 Force install & restart →
  ConfirmInstallDialog（列出受影响 session 数）
  确认 → InstallUpdate()
    ├─ Updater.InstallAndQuit()：写 helper 到 cache，spawn detached
    │     bash <helper> <pid> <archive> <bundle/binary>
    └─ 200ms 后 wailsruntime.Quit(ctx)

helper 在子进程跑：
    while kill -0 $pid; do sleep 0.5; done   # 等我们退出
    解压 archive → 替换原位 → 平台特异收尾 → 启动新副本 → 清理
```

Windows helper 分成原用户父进程与提权 worker：父进程用
`Start-Process -Verb RunAs -Wait -PassThru` 等待 worker；worker 只等待旧进程、
解压、替换和清理。worker 成功后由父进程启动新副本，因此继续读取发起更新用户的
`%APPDATA%\atterm` 和 Windows Credential Manager。禁止从提权 worker 启动 AT Term，
否则 UAC 使用不同管理员账号时会表现为 Relay 登录、SSH hosts 和本地设置全部丢失。

更新前后不迁移或重写 `config.json`。文件不存在才按首次启动使用默认值；读取失败或
JSON 损坏时，`configStore` 记录 load error，启动通过 `StartupError` 呈现，并拒绝所有
后续写入，避免空配置覆盖仍可人工恢复的原文件。

为定位升级边界的配置覆盖，桌面进程在 INFO `config` 日志中记录启动时读到的顶层 JSON
字段名，并为每次 `configStore.Set` 记录直接调用来源、快照/当前/下一 revision、是否为
陈旧快照、发生变化的顶层字段名及写盘结果。诊断只记录字段名和错误类型，不记录 URL、
token、密码、account key 或其他配置值；`stale=true` 当前只用于取证，不拒绝、合并或
回滚写入。

release CI：

```
push tag v* →
  build jobs 使用 prod environment secret
    ATTERM_UPDATE_VERIFY_PUBLIC_KEY → ldflags 注入 main.UpdateVerifyPublicKey
  release job 下载所有 artifacts
    ATTERM_UPDATE_SIGNING_PRIVATE_KEY → .github/scripts/sign-release-checksums.go
    → 生成 SHA256SUMS + SHA256SUMS.sig
    → softprops/action-gh-release 上传 artifacts + 校验文件
```

公钥可以公开；私钥只放 GitHub prod environment secret，不进仓库。

dev/empty Version 的整个路径短路（不查 GitHub、UI 显示 "development build"）。
跨实例 attach 的远程 session 在 fit 后的 cols/rows 与 SessionInfo 一致时跳过初始
RESIZE，避免对端 zsh 的 `PROMPT_EOL_MARK` 噪声。

## 流量时间序列

Relay 的分钟／小时／日统计、实时刷新、保留期及个人／管理 API 口径见 [traffic.md](./traffic.md)。

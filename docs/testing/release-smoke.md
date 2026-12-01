# 发布前人工 smoke

自动测试范围与运行命令见 [conventions.md](../spec/conventions.md#ci-门禁)。
此清单是验收模板，未勾选表示未执行或无证据，不能由 CI 通过推断真机通过。

## 记录

每次执行记录 commit / 安装包 SHA256、设备与 OS、relay / Peer 拓扑、执行者和时间，
以及各项通过、失败或不适用的原因。附件只放脱敏日志，不放密码、token 或 account_key。

## AI 恢复与路由

- [ ] 同一 cwd 启动两个 Claude / Codex / agy 会话，记录各自真实 conversation SID；标题相同时分别恢复到原对话。
- [ ] 同 pane 切换 AI、同 AI 新开对话后退出重启；最后一代 SID 生效，旧代迟到 hook 不修改新任务。
- [ ] SID 尚未捕获时退出重启，得到普通 shell，不自动选同 cwd 的其它对话。
- [ ] 本机 pane、真正远端 pane、侧栏查看本机另一实例各恢复一次；只有本机重建 pane 迁移 pin，远端保持原 SID，侧栏查看不迁走另一实例的 pin。
- [ ] 多 tab 并行恢复后，各 pane 不被早到的旧 LIST_RESP 清空；远端初始为 viewer，获得 driver 后再输入。

对应自动回归：`desktop/relay_host_recovery_matrix_test.go`（真实 mini-relay/PTY、9 种切换）、
`desktop/frontend/src/composables/recoveryLifecycle.test.ts`（真实 composables、12 个组合）。
自动回归替换了文件/进程 SID resolver，不能证明真实 AI CLI 版本的文件格式或权限弹窗行为。

## 文件浏览器（issue #391）

- [ ] 在文本文件中按 Ctrl+F（macOS 按 Cmd+F），出现文件内搜索，命中并跳转，不唤起终端搜索；终端获得焦点后快捷键仍打开终端搜索。
- [ ] 外部创建 / 删除文件后点击目录刷新，当前目录更新；本地与远端各一次。
- [ ] 展开子目录、编辑未保存文件后刷新，确认目录显示和编辑内容符合预期。

自动证据：`CodeEditor.test.ts` 挂载 CodeMirror + 全局快捷键路由，真实触发 Ctrl+F 并选择命中；
`FileExplorer.remote.test.ts` 点击工具栏刷新，验证远端目录替换且不访问本地 FS。
尚未执行上述原生手测前保留 issue 的人工验收状态。

## iOS / WebKit

- [ ] 冷启动、登录与扫码配对成功；退出重开后 Keychain 凭据可读，无 `PLUGIN_NOT_AVAILABLE`。
- [ ] 首次 attach 终端铺满可用区域，横竖屏和键盘开合后重新 fit；viewer 保持 PTY 的尺寸。
- [ ] 中文拼音候选不双发，九宫格标点、数字、空格不丢；中英文和 emoji 正常显示。
- [ ] driver / viewer / view-control-full 权限切换正确，view 不可输入，full 才可传文件。
- [ ] 打字、图片/文件粘贴及分块读取过程中切后台再返回，传输完整，seq 续传且不抢 driver。
- [ ] 大历史 attach 有回放进度，恢复后可继续输入；断网重连与远端任务继续运行。
- [ ] Quick Tunnel / LAN-only / 真实 NAT 下各测接管、拒绝 fallback、后台恢复及信任恢复；记录 battery/data，未测不默认开启。
- [ ] 语音权限首次请求、拒绝后恢复、系统朗读与静音遵守设备本地设置。

CI 不构建 iOS。必须使用打包 app 与真机覆盖 native plugin、Keychain、IME、后台限制；
模拟器或桌面 jsdom 结果不能代替上述项目。

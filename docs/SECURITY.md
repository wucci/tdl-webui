# 安全与隐私说明

`tdl-webui` 会接触 Telegram 登录会话、聊天清单、媒体文件和剪贴板内容。**请把它当作纯本机工具使用。**

## 1. 会话库等同于账号钥匙

- tdl 的 Bolt 存储（默认位于 `~/.tdl/data/default`，以及本项目运行时生成的 `storages/` 副本）包含完整的登录授权信息。拿到这些文件的人可以直接接管你的 Telegram 会话。
- 本项目会把主会话库复制三份到 `storages/{query,dl,serve}`，用于绕过 Bolt 单进程独占锁。这些副本与主库**同等敏感**。
- 绝对不要分享、上传或提交以下目录/文件：
  - `~/.tdl/`
  - `webui/storages/`
  - `webui/data/`（含导出的聊天媒体 JSON、子集清单、代理设置和自动跟进配置）
- 仓库的 `.gitignore` 已默认排除上述目录，但推送前仍应自行运行 `git status` 和 `git diff --cached` 确认。

## 2. 服务无身份认证，只监听回环地址

- `server.js` 固定监听 `127.0.0.1`（默认端口 `8787`），没有登录密码、Token 或 CSRF 防护。
- **不要**通过端口转发、内网穿透、反向代理或修改监听地址把它暴露到局域网或公网。任何能访问该端口的人都能触发下载、读取导出清单、修改代理设置，并在本地文件记录范围内读取文件内容。
- 浏览器只需访问 `http://127.0.0.1:8787`。不要在不信任的网络环境中使用公共电脑运行它。

## 3. 网页登录的工作方式

- 网页登录通过 Git for Windows 自带的 `winpty.exe` 驱动 `tdl login -T code`，创建独立 Telegram 会话。
- 之所以不默认复用 Telegram Desktop 的 `tdata` 授权密钥，是因为桌面客户端与 tdl 同时共用同一 `auth_key` 时可能发生更新序列冲突（实测出现桌面端 `CLIENT_RESPONSE_PARSE_FAILED`）。验证码登录相当于新增一台设备，互不影响。
- 手机号、验证码和两步验证密码通过本地 HTTP POST 传给本机服务，再写入 tdl 进程的标准输入。验证码与密码在事件回显中会被掩码替换。
- 也可以选择「用系统终端登录」（或本机未安装 winpty 时）：服务端会在 `data/` 下生成一次性启动脚本 `terminal-login.cmd` 并打开独立 Windows 命令行窗口运行 `tdl login -T code`（命令中带上当前代理与 `--storage` 路径）。手机号/验证码直接由你在该控制台输入，**不经过本服务 HTTP 接口**。登录成功后窗口脚本写出完成标记 `terminal-login.done`，服务端据此同步会话副本。这些临时文件都在已被 `.gitignore` 忽略的 `data/` 内。
- 调试环境变量 `TDL_LOGIN_CMD` 会用任意自定义命令替换 `tdl` 登录进程，**仅在本地开发测试时设置**，日常运行请不要配置它。

## 4. 代理与日志隐私

- 代理配置保存在本地 `data/settings.json`，默认值为空（直连）。
- 界面占位符中的 `socks5://127.0.0.1:1080` 只是格式示例，不代表项目预置了任何代理。
- 如果代理 URL 中包含用户名或密码，后端推送给前端的登录事件与终端日志会通过 `maskProxy()` 隐藏凭据；但 `data/settings.json` 本身以明文保存代理配置，请确保该目录权限仅限本人可读写。

## 5. 剪贴板监听

- 开启「剪贴板捕获」时，后端会常驻运行 `clipwatch.ps1` 每 700ms 读取一次剪贴板文本。
- 脚本只把文本通过标准输出以 Base64 传给本机后端，用于匹配 `https://t.me/...` 链接；不会主动联网上传剪贴板内容。
- 剪贴板匹配到的 t.me 链接会自动进入下载队列。处理密码、私钥等敏感剪贴板内容时，建议先关闭「剪贴板捕获」开关。

## 6. `start.bat` 的进程清理

`start.bat` 默认执行 `taskkill /IM tdl.exe /F` 来清理可能锁死会话库的残留 tdl 进程（不会结束 `Telegram.exe`）。这也会结束你手动启动的其他 tdl 任务。如不需要，请设置环境变量：

```bat
set SKIP_TDL_CLEANUP=1
start.bat
```

## 7. 发现安全问题

请优先使用 GitHub 仓库的 **Security → Report a vulnerability（Private vulnerability reporting）** 私下报告，不要在公开 Issue 中粘贴会话文件、Token、手机号、代理凭据或真实聊天导出内容。

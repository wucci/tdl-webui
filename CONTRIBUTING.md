# 贡献指南

感谢参与改进！这是一个零第三方运行时依赖的 Node.js 项目，提交前请遵循以下规则。

## 开发与自检

```bash
node --check server.js
node --check public/app.js
```

或：

```bash
npm run check
```

## 隐私红线（最重要）

任何提交都**不得**包含以下真实数据：

- Telegram 会话库、`storages/`、`~/.tdl/` 中的文件或副本；
- `data/` 下由真实账号生成的聊天导出 JSON、`library.json`、`settings.json`、`sync.json` 或日志；
- 真实手机号、Telegram 用户 ID、群/频道 ID、私聊或群名称、账号用户名；
- 本机用户目录（如 `%USERPROFILE%` 展开后的具体路径）、个人代理端口或内网地址、Token/Cookie/密钥；
- 带个人信息的 Git 提交邮箱（建议配置 GitHub `users.noreply.github.com` 匿名邮箱）。

如需添加测试夹具，请使用**纯合成数据**（例如虚构的 `chatId: "10001"`、标题 `Demo Channel`、文件大小和日期固定值）。

### 关于内置二进制

仓库根目录有意跟踪了官方原版 `tdl.exe`（方便克隆即用）。升级该文件时，必须下载上游 Release 官方压缩包、核对官方 `tdl_checksums.txt` 中的 SHA-256 后再解压替换，并同步更新 `THIRD_PARTY_NOTICES.md` 中的版本、哈希与源码链接。绝不要把本地运行过、周围带有 `storages/` 或 `~/.tdl` 会话数据的目录直接打包进仓库。`node.exe` 不入库，仅在发布 Release 免安装 ZIP 时注入官方发行版。

## 代码风格

- 保持零第三方 npm 依赖（当前直接使用 Node 内置 `http`/`fs`/`child_process` 等模块）。
- Windows 批处理文件（`*.bat`）内只写 ASCII 字符，避免 GBK/UTF-8 编码歧义导致命令解析失败。
- 后端改动需保留对 tdl 导出字段大小写（`visible_name` / `Name` / `name` 等）的兼容，以及对媒体 Range 请求的兼容处理。

## 提交说明

请用清晰的短句描述「改了什么、为什么改」，不要把本机绝对路径或调试日志直接贴进 commit message。

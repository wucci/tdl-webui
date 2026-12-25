# 配置说明

**不需要设置任何环境变量就能直接运行。** `tdl.exe` 已内置在仓库根目录（以及 Release 免安装包内），默认会自动找到；代理、下载目录、跟进参数都可以启动后在网页里改并保存。

本项目没有第三方 npm 依赖，也**不会自动读取 `.env` 文件**（`.env.example` 只是方便你复制到终端命令里的模板，不是配置文件加载机制）。

## 0. 日常怎么改配置（推荐用网页）

| 要改什么 | 推荐入口 | 本地保存位置 | 实际生效优先级（从高到低） |
| --- | --- | --- | --- |
| `tdl` 可执行文件路径 | 一般不用改（自动找内置 `tdl.exe`）；也可用 `TDL_PATH` | 无 | `TDL_PATH`（文件须存在）> 项目目录 `./tdl.exe` > 上级目录 `../tdl.exe` > 系统 `PATH` |
| 代理地址 | 左下角「登录 tdl」→ 填代理 → 「保存」 | `data/settings.json` | **网页保存的 `data/settings.json`** > 首次启动时的 `TDL_PROXY` > 空（直连）。注意：保存过代理后，重启时环境变量 `TDL_PROXY` 不会覆盖已保存的文件值，除非你在网页里改回或删掉 `data/settings.json` |
| 手动下载保存目录、线程、间隔 | 右栏右上角 ⚙「参数设置」 | 浏览器 `localStorage`（并随下载请求传给后端） | 网页填写的目录 > `TDL_DOWNLOAD_DIR` > 项目目录 `downloads/` |
| 自动跟进目标、间隔、模式与目录 | 顶栏「自动跟进」旁 ⚙ | `data/sync.json` | 网页保存的配置 > 默认值 |
| Web UI 端口、内部串流端口、主会话库目录、winpty 路径 | 环境变量（网页无对应表单项） | 无 | 环境变量 > 默认值 |

> 为什么网页保存的设置优先级高：代理等设置是用户在界面上显式保存的选择，落盘在 `data/settings.json`；服务启动时先读环境变量作为初始值，随后用 `data/settings.json` 覆盖。这样重启服务后，网页里改过的设置不会丢失。

## 1. 环境变量（全部可选）

仅在需要临时覆盖默认值、且不修改网页持久化配置时，才在启动 `node server.js` 前设置环境变量。

### Windows PowerShell

```powershell
$env:TDL_PATH = "D:\tools\tdl\tdl.exe"
$env:TDL_PROXY = "socks5://127.0.0.1:1080"   # 仅为格式示例，端口换成你自己的；不需要代理请留空 ""
$env:PORT = "8787"
node server.js
```

### Windows CMD

```bat
set TDL_PATH=D:\tools\tdl\tdl.exe
set TDL_PROXY=
node server.js
```

### Linux / macOS（实验性，详见下方平台限制）

```bash
TDL_PATH=/path/to/tdl TDL_PROXY="" PORT=8787 node server.js
```

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | Web UI 服务端口，固定只监听 `127.0.0.1` |
| `TDL_SERVE_PORT` | `8081` | 内部调用 `tdl dl --serve --port <port>` 的媒体流端口 |
| `TDL_PATH` | 自动探测 | tdl 可执行文件路径。未设置时依次尝试：项目目录下的 `tdl`/`tdl.exe` → 上级目录的 `tdl`/`tdl.exe` → 系统 `PATH` 中的 `tdl`/`tdl.exe` |
| `TDL_PROXY` | `""`（空，直连） | 传给所有 tdl 调用的 `--proxy` 参数；支持 `socks5://`、`socks5h://`、`http://`、`https://`。格式示例：`socks5://127.0.0.1:1080` |
| `TDL_MAIN_STORE` | `~/.tdl/data` | 主会话库存放目录（其下应有 `default` 文件），用于复制隔离会话副本 |
| `TDL_DOWNLOAD_DIR` | `./downloads` | 默认下载保存目录；网页「参数设置」里填写的目录优先级更高 |
| `TDL_WINPTY` | 自动探测 Git 安装目录 | `winpty.exe` 完整路径（仅“网页弹窗内登录”需要；未安装时用「用系统终端登录」，无需设置此项） |
| `SKIP_TDL_CLEANUP` | 未设置 | 设为 `1` 时，`start.bat` 不执行 `taskkill /IM tdl.exe /F` |
| `TDL_LOGIN_CMD` | 未设置 | 高级测试用 JSON 数组命令，替换网页登录启动的程序。不要在日常使用中设置 |

## 2. 网页界面内的配置与本地持久化

以下文件均在**本地运行时自动生成**，已被 `.gitignore` 忽略，绝不应提交到 Git：

| 文件 / 位置 | 内容 | 隐私级别 |
| --- | --- | --- |
| `data/settings.json` | 网页里保存的代理地址 | 敏感（如含代理账密则明文保存） |
| `data/sync.json` | 自动跟进的目标会话 ID、标题、间隔、模式、目录 | 含个人会话信息 |
| `data/export-*.json` | tdl 导出的消息/媒体清单（含文件名、消息文本片段、chat ID 等） | **高敏感** |
| `data/subset-*.json` | 单条/批量下载任务使用的子集清单 | **高敏感** |
| `data/library.json` | 已下载文件的本机绝对路径、大小、时间索引 | 含本机目录结构 |
| `data/run.log` | 本地运行日志（如有） | 可能含路径或会话信息 |
| `storages/query`、`storages/dl`、`storages/serve` | 主会话库的 3 份 Bolt 副本及 `.synced` 指纹 | **极高敏感（等于账号钥匙）** |
| 浏览器 `localStorage` | `tdl.dir`、`tdl.threads`、`tdl.limit`、`tdl.delay` | 本机保存路径与下载参数 |

## 3. 代理格式规则

- 允许协议：`socks5`、`socks5h`、`http`、`https`（大小写不敏感）。
- 必须带主机名和端口，例如 `socks5://127.0.0.1:1080`（**1080 仅为通用示例端口**，请改成你代理软件实际监听的端口）。
- 留空字符串 `""` 表示直连，不使用 `--proxy`。
- 「测试」按钮现在执行真实协议握手（SOCKS5 方法协商 / HTTP CONNECT 到 Telegram DC `149.154.167.51:443`），可识别协议前缀填反（`http://` vs `socks5://`）、407 认证失败以及代理上游无法连通 Telegram 的情况。测试只与代理做握手并请求 CONNECT 到 Telegram DC 的 IP:443，不会发送你的手机号、Telegram 验证码或 2FA 密码（如果代理 URL 里填了用户名密码，会仅用于向代理本身做认证）。
- 修改代理后：
  - 立即写入 `data/settings.json`；
  - 对后续会话列表查询、导出、下载和网页登录生效；
  - 如果正在运行 `tdl --serve` 预览进程，服务会自动停止它，下次预览时按新代理重启。

## 4. 平台限制说明

当前版本按 **Windows 桌面环境**设计与实测：

- 网页弹窗内登录依赖 Git for Windows 自带的 `winpty.exe`；**未安装 Git for Windows 时**，可直接使用登录弹窗中的「用系统终端登录」，它会调用原生 Windows 命令行窗口完成 `tdl login -T code` 并自动同步会话。
- 剪贴板捕获依赖 Windows PowerShell `Get-Clipboard`。
- 「在文件夹中显示」调用 `explorer.exe`。
- `start.bat` 为 Windows 批处理脚本。

在 Linux/macOS 上直接运行 `node server.js` 后，媒体清单浏览、普通下载（命令行手动登录 tdl 后）理论上可用，但网页登录、剪贴板捕获、资源管理器定位和 `start.bat` 均不可用。

# 配置说明

本项目没有第三方 npm 依赖，也不会自动加载 `.env` 文件。配置优先级为：**网页界面持久化设置 / 环境变量 > 内置默认值**（视具体项目而定，详见下表）。

## 1. 环境变量

在启动 `node server.js` 前设置环境变量。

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
| `TDL_WINPTY` | 自动探测 Git 安装目录 | `winpty.exe` 完整路径。网页验证码登录依赖它提供伪终端 |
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

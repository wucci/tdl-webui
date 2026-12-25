# tdl-webui

[English](README.en.md)

围绕 [iyear/tdl](https://github.com/iyear/tdl)（Telegram Downloader）构建的**本地网页操作台**：用三栏聊天式界面浏览会话、预览图片/视频、挑选或批量下载媒体，并提供自动增量跟进、剪贴板链接捕获和本地已下载库。

> **独立项目声明**：本项目是非官方的第三方 Web UI 封装，通过子进程调用 `tdl`，与 Telegram 官方及 `iyear/tdl` 作者均无隶属关系。仓库根目录内置**官方未修改的 `tdl.exe`**（v0.20.4，SHA-256 已核验），GitHub Releases 另提供同时内置 `node.exe` 的 Windows 免安装完整包。

## ✨ 功能特性

- **三栏媒体浏览**：左侧会话列表（支持筛选），中间媒体气泡流（图片、视频、音频、文件及相册分组还原），右侧下载队列 / 已下载库。
- **范围灵活**：支持载入最近 200 / 500 / 2000 条或全部媒体清单；切换会话时自动取消上一次未完成的慢导出，避免队列被堵死。
- **大屏预览台**：图片滚轮缩放（25%–800%）、锚点拖动平移、双击 1:1 / 适应、键盘左右切换；视频大屏播放；`Range` 请求兼容代理层（处理后缀 `bytes=-N` 及 tdl 闭区间响应不完整的问题）。
- **精细下载控制与断点续传**：单条「存这份」只下载选中的消息；多选、一键全选视频；自定义目录、线程、并发与间隔；失败/停止任务支持一键「重试 / 续传」（自动跳过已下文件）。
- **下载与预览自愈**：不使用 `--takeout`（避开部分新会话的 `TAKEOUT_INIT_DELAY` 及上游互斥锁卡死问题）；按真实字节进展检测卡死（90s 自动重连一次，避免进度条 0B 空转误判为活跃）；会话副本缺少 `access_hash` 缓存导致 peer 解析失败时自动预热会话缓存并重试。
- **自动增量跟进**：定时回看指定会话，首次只建立基线，之后把新出现的媒体标为 `NEW` 提示或按体积上限自动下载——适合应对「限时自动删除」的群/频道。
- **剪贴板链接捕获**：监听剪贴板中的 `https://t.me/...` 消息链接并自动去重入队下载（也可手动提交链接）。
- **网页内登录 + 系统终端登录**：支持网页弹窗内 `-T code` 登录或一键弹出原生 Windows 命令行登录（无需 Git/winpty）；登录后后台自动预热 `dl` / `serve` 副本会话缓存。
- **真实代理握手测试**：不只测 TCP 端口，而是实际做 SOCKS5 方法协商 / HTTP CONNECT 并经代理连接 Telegram DC，能识别 `http://` 与 `socks5://` 前缀填反、407 认证等问题；日志与事件流自动掩码代理账密。
- **多语言界面（12 种）**：简体中文、繁體中文、English、日本語、한국어、Español、Français、Deutsch、Português、Русский、العربية（RTL）、हिन्दी。默认跟随系统语言，可在「登录 tdl / 代理设置」弹层顶部随时切换，立即生效并记住（服务端返回的提示与错误也随界面语言本地化）。新增语言只需在 `public/i18n/` 放一份同键 JSON 并登记到 `public/i18n.js` 与 `server.js` 的 `I18N_LANGS`。
- **零第三方 npm 依赖**：后端只用 Node 原生 `http` / `fs` / `child_process` 等内置模块，前端为原生 HTML/CSS/JS，无需 `npm install`。

## ⚠️ 使用边界与合规提示

1. **仅限备份你有权保存的内容**：请遵守著作权法律、群组规则与 Telegram 服务条款。对于开启了「限制保存内容」的聊天，使用者需自行确认自己对相关内容的保存与使用权限。
2. **服务器已删除的文件无法找回**：定时删除到期后服务器端文件即销毁。本项目只能在文件仍在服务器上时尽快下载到本地，不能恢复已删除内容。
3. **仅在本机使用**：服务固定绑定 `127.0.0.1` 且**无身份认证**，切勿用内网穿透或反向代理暴露到公网/局域网。
4. **会话文件等于账号钥匙**：`~/.tdl/` 与运行期生成的 `storages/`、`data/` 含有登录会话和真实聊天清单，绝不要分享或提交到 Git（仓库 `.gitignore` 已默认忽略）。
5. **电报风控风险**：过短的轮询间隔或过高的并发可能触发 Telegram 限制（Flood Wait）。建议保持任务间隔 ≥ 1s（大批量建议 ≥ 2s），跟进间隔 ≥ 60s。

详细安全说明见 [docs/SECURITY.md](docs/SECURITY.md)。

## 🏗️ 工作原理

```mermaid
flowchart LR
    B[浏览器<br/>http://127.0.0.1:8787] <-->|HTTP / JSON / Range| N[Node.js<br/>server.js]
    N -->|spawn 子进程| T[tdl 可执行文件<br/>chat ls / export / dl / login]
    N <-->|反代媒体流<br/>修正 Range| S[tdl dl --serve<br/>127.0.0.1:TDL_SERVE_PORT]
    T <-->|只读副本隔离 Bolt 锁| C[storages/query·dl·serve]
    M[(主会话库<br/>~/.tdl/data)] -->|按 size+mtime 指纹同步| C
    T --> TG[(Telegram 服务器)]
    P[clipwatch.ps1] -->|Base64 文本行| N
    N -->|写入本地下载目录| D[(本地媒体库)]
```

- **为什么复制 3 份会话库？** tdl 使用 BoltDB，同一存储文件只允许一个进程独占打开。`query`（查列表/导出）、`dl`（下载）与 `serve`（媒体串流）各用一份副本，避免互相报 `Current database is used by another process`。
- **为什么用 `-T code` 网页登录？** 直接把 Telegram Desktop 的 `tdata` 密钥复制给 tdl 时，两端同时在线可能因更新序列冲突导致桌面端报 `CLIENT_RESPONSE_PARSE_FAILED`。验证码登录相当于登录了一台新设备，和桌面版互不干扰。

## 🚀 快速开始（Windows）

### 方式 A：免安装完整包（推荐，Windows 裸机下载即用）

适合不想装 Node、也不想单独下载 tdl 的用户：

1. 打开本仓库的 **Releases** 页面（https://github.com/wucci/tdl-webui/releases ），下载 `tdl-webui-v0.2.0-win-x64.zip`。
2. 解压到任意目录（路径建议不要放在需要管理员权限的系统目录）。
3. 双击 **`start.bat`**，浏览器会自动打开 `http://127.0.0.1:8787`（如未自动打开，手动访问该地址即可）。

完整包已内置经官方 SHA-256 校验的 `node.exe`（Node.js v22.23.4）和 `tdl.exe`（tdl v0.20.4），**无需预装 Node.js、无需下载 tdl**。

### 方式 B：源码运行（`git clone` 或源码 ZIP）

Git 仓库根目录已内置官方原版 `tdl.exe`，因此只需本机有 **Node.js ≥ 18**（推荐 22 LTS）：

```bash
git clone https://github.com/wucci/tdl-webui.git
cd tdl-webui
node server.js
```

也可以直接双击 `start.bat`（它会优先用项目里的 `node.exe`，其次查找系统 Node）。

> **关于 `start.bat` 的进程清理**：它默认先执行 `taskkill /IM tdl.exe /F` 清理可能锁住会话库的残留进程（不会碰 `Telegram.exe`）。如你正运行其他重要 tdl 任务，请先执行 `set SKIP_TDL_CLEANUP=1` 再运行 `start.bat`。

### 网络与代理

- 你的网络必须能连接 Telegram 服务器（如在中国大陆等受限网络，请自行准备代理）。
- 启动后可在「登录 tdl」弹窗里填写代理并保存/测试（格式示例 `socks5://127.0.0.1:1080`，端口改成你自己的；留空表示直连）。代理设置会持久化在本地 `data/settings.json`。
- 也可以在启动前用环境变量指定（仅示例）：

```powershell
$env:TDL_PROXY = "socks5://127.0.0.1:1080"
$env:PORT = "8787"
node server.js
```

### 登录 Telegram 与日常使用

打开 `http://127.0.0.1:8787` → 点击左下角 **「登录 tdl」**。两种方式任选其一：

1. **网页弹窗内直接登录**：先在弹窗里设置/保存代理（可点「测试」检查连通性），点「开始登录」，在网页里填手机号、验证码与可选 2FA。此方式借助 `winpty`（安装了 Git for Windows 时自动找到）。
2. **用系统终端登录（无需 Git / winpty，任何 Windows 电脑都可用）**：点弹窗左下角 **「用系统终端登录」**，程序会弹出独立的 Windows 命令行窗口运行 `tdl login -T code`（自动带上你刚填写的代理），你在窗口里按提示输入手机号/验证码/2FA 即可。完成后**无需重启**，服务端检测到完成标记会自动同步会话并刷新左侧会话列表。

> 登录时如出现「是否登出桌面版会话」，请选 **No**。本工具使用 `-T code` 创建独立设备会话，不要对你的桌面客户端会话执行登出。

登录后日常使用：

   - 左侧点击会话即自动载入（默认最近 200 条，可切换右上角范围；点「载入消息」强制回源刷新）。
   - 点图片/视频卡片进入全屏预览台，点「存这份」只下载这一条；勾选多条后点底部「下载选中」。
   - 顶栏「自动跟进」配合 ⚙ 设置目标会话、检查间隔与 `notify`（只提示）/ `auto`（自动下载）模式。
   - 「已下载」分页自动记录下载目录中的文件，支持预览、清理失效索引、在资源管理器中定位。

## ⚙️ 配置一览

**所有环境变量都是可选的：不设任何环境变量也能直接启动**（`tdl.exe` 已内置在仓库根目录/完整包内，会自动识别）。日常改代理、下载目录等，直接在网页里修改并保存即可，无需重启前敲命令。

只有想临时改端口、换指定 tdl 路径或覆盖默认值时，才需要在启动 `node server.js` 前设置环境变量（项目**不会自动读取 `.env` 文件**，`.env.example` 仅作速查模板）。

| 环境变量（均可选） | 默认值 | 用途与优先级 |
| --- | --- | --- |
| `PORT` | `8787` | Web UI 端口（仅监听 `127.0.0.1`） |
| `TDL_SERVE_PORT` | `8081` | 内部媒体流服务端口 |
| `TDL_PATH` | 自动找到内置 `./tdl.exe` | 仅想指定其他位置的 tdl 时才需设置；优先级：`TDL_PATH`（须真实存在）> 项目目录 `./tdl.exe` > 上级目录 `../tdl.exe` > 系统 `PATH` |
| `TDL_PROXY` | `""`（直连） | 首次启动的初始代理。一旦在网页里保存过代理，`data/settings.json` 在重启后优先级更高 |
| `TDL_MAIN_STORE` | `~/.tdl/data` | 主会话库存目录 |
| `TDL_DOWNLOAD_DIR` | `./downloads` | 默认下载目录（网页里设置后会覆盖） |
| `TDL_WINPTY` | 自动查找 Git for Windows | 指定 `winpty.exe` 路径 |

完整配置、本地生成的数据文件说明见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

## 📁 目录结构（仓库内）

```text
.
├── server.js          # Node 原生 HTTP 服务、tdl 子进程调度、会话副本同步、Range 反代
├── tdl.exe            # 内置官方原版 tdl v0.20.4（SHA-256 已核验）
├── start.bat          # Windows 一键启动脚本（优先用本地 node.exe，回退系统 Node）
├── clipwatch.ps1      # Windows 剪贴板轮询脚本（输出 Base64 行给后端）
├── public/
│   ├── i18n.js        # 前端多语言运行时（跟随系统 / 手动切换 / RTL 支持）
│   └── i18n/          # 12 种语言包 JSON（zh-CN、zh-TW、en、ja、ko、es、fr、de、pt、ru、ar、hi）
├── scripts/
│   └── check-i18n.js  # 语言包键名与占位符一致性校验脚本
├── package.json       # 仅声明元数据与 check/start 脚本，无第三方依赖
├── LICENSE            # GNU AGPL v3（同时作为上游 tdl 的许可证文本）
├── LICENSES/
│   └── Nodejs-LICENSE.txt  # Node.js 许可证声明（用于 Release 免安装包中的 node.exe）
├── THIRD_PARTY_NOTICES.md  # 内置 tdl / Node 来源、版本、SHA-256 与源码链接
├── README.md          # 中文说明
├── README.en.md       # English README
└── docs/
    ├── CONFIGURATION.md  # 环境变量与持久化配置详解
    ├── API.md            # 本地 HTTP API 参考
    └── SECURITY.md       # 安全与隐私说明
```

运行后本地还会出现 `data/`、`storages/`、`downloads/` 等目录——这些都已被 `.gitignore` 忽略，**不要提交**。

## ❓ 常见问题排查

**Q1：网页登录提示「没找到 winpty」？**  
直接点击登录弹窗左下角的 **「用系统终端登录」** 即可，不需要安装 Git for Windows。只有网页弹窗内嵌登录才依赖 `winpty`（tdl 的交互输入在普通管道下会报 `Incorrect function`，弹窗内嵌模式因此借助伪终端）。

**Q2：提示 `Current database is used by another process` 或会话副本同步失败？**  
有其他 `tdl.exe` 进程占用了主库或副本库。关闭其他 tdl 命令行任务后重试，或重启本服务（`start.bat` 默认会清理残留 `tdl.exe`）。本服务只复制会话文件，不会结束 `Telegram.exe`。

**Q3：某个会话导出非常慢，点别的会话卡住？**  
导出通过串行队列执行，但项目实现了「新导出抢占取消旧导出」：切换会话时会杀掉前一个尚未完成的导出进程并忽略其结果。历史极多或受限的会话首次拉取 200 条也可能需要几十秒到几分钟，顶部会显示已等待秒数。

**Q4：部分私聊 / bot 图片预览失败，提示 `CHAT_ID_INVALID`？**  
这是上游 tdl 在个别缺少 peer/access hash 缓存的私聊对象上的已知限制（`tmessage.getChatInfo` 解析失败）。遇到这种情况通常**直接下载文件仍可用**，只有 `--serve` 在线预览受影响。可以尝试用该会话发起一次带该媒体的导出或换用官方客户端交互后再试。

**Q5：为什么默认不用 Telegram Desktop 的桌面会话导入？**  
复用桌面 `tdata` 的同一把授权密钥同时在线会造成会话更新冲突，甚至让桌面版客户端报错。网页登录默认使用 `tdl login -T code` 创建独立会话。如果误在命令行执行了 `-T desktop` 导入，建议改用 `login -T code` 重新登录一次。

**Q6：视频无法播放、一直转圈？**  
本项目已在代理层处理了 tdl 串流的闭区间 `Range` 不完整及后缀 `Range`（`bytes=-N`）问题。若仍无法播放，检查视频编码是否为浏览器支持的 H.264/AAC（MKV、特殊编码或超大文件本身可能受浏览器解码能力限制），以及代理是否稳定。

## 📚 更多文档

- [配置说明](docs/CONFIGURATION.md)
- [本地 HTTP API](docs/API.md)
- [安全与隐私](docs/SECURITY.md)
- [贡献指南与隐私红线](CONTRIBUTING.md)

## 📄 License

本项目采用 **GNU Affero General Public License v3.0 only**（见 [LICENSE](LICENSE)），与上游 [iyear/tdl](https://github.com/iyear/tdl) 的许可证保持一致。内置的 `tdl.exe` 与免安装包内的 `node.exe` 均为未经修改的官方二进制，其版本、SHA-256、对应源码链接和许可证说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。`tdl` 版权归其原作者所有，Node.js 版权归其贡献者所有。

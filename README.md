# tdl-webui

[English](README.en.md)

围绕 [iyear/tdl](https://github.com/iyear/tdl)（Telegram Downloader）构建的**本地网页操作台**：用三栏聊天式界面浏览会话、预览图片/视频、挑选或批量下载媒体，并提供自动增量跟进、剪贴板链接捕获和本地已下载库。

> **独立项目声明**：本项目是非官方的第三方 Web UI 封装，通过子进程调用 `tdl`，与 Telegram 官方及 `iyear/tdl` 作者均无隶属关系。仓库内**不包含** `tdl` 二进制文件。

## ✨ 功能特性

- **三栏媒体浏览**：左侧会话列表（支持筛选），中间媒体气泡流（图片、视频、音频、文件及相册分组还原），右侧下载队列 / 已下载库。
- **范围灵活**：支持载入最近 200 / 500 / 2000 条或全部媒体清单；切换会话时自动取消上一次未完成的慢导出，避免队列被堵死。
- **大屏预览台**：图片滚轮缩放（25%–800%）、锚点拖动平移、双击 1:1 / 适应、键盘左右切换；视频大屏播放；`Range` 请求兼容代理层（处理后缀 `bytes=-N` 及 tdl 闭区间响应不完整的问题）。
- **精细下载控制**：单条「存这份」只下载选中的消息（不整组连坐、不拖全量清单）；支持多选、一键全选视频；自定义保存目录、单文件线程数、并发任务数与任务间隔（防风控）。
- **自动增量跟进**：定时回看指定会话，首次只建立基线，之后把新出现的媒体标为 `NEW` 提示或按体积上限自动下载——适合应对「限时自动删除」的群/频道。
- **剪贴板链接捕获**：监听剪贴板中的 `https://t.me/...` 消息链接并自动去重入队下载（也可手动提交链接）。
- **网页内登录**：左下角直接完成 `tdl login -T code`（手机号 → 验证码 → 可选 2FA），创建**独立 Telegram 会话**，不复用桌面客户端授权密钥。
- **代理可视化配置**：网页里设置/测试代理（支持 `socks5`、`socks5h`、`http`、`https`，留空直连），日志和事件流自动掩码代理账密。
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

### 前置条件

| 依赖 | 要求 | 获取方式 |
| --- | --- | --- |
| Node.js | ≥ 18（推荐 22 LTS；已在 v22 下实测） | https://nodejs.org/ （或用便携版放到项目目录命名为 `node.exe`） |
| tdl | 已实测 `v0.20.4`（其他近期版本理论上兼容） | https://github.com/iyear/tdl/releases |
| Git for Windows | 提供网页登录所需的 `winpty.exe` | https://git-scm.com/download/win |
| 网络环境 | 能连接 Telegram DC 的网络或可用代理 | 如在中国大陆等受限网络，请自行配置代理并在网页中填写 |

### 安装步骤

1. **获取本项目代码**

   ```bash
   git clone https://github.com/wucci/tdl-webui.git
   cd tdl-webui
   ```

   或直接下载仓库 ZIP 并解压。

2. **放置 `tdl` 可执行文件**

   任选其一：
   - 把下载并解压出的 `tdl.exe` 放到**项目目录**内（与 `server.js` 同级），或放到**上级目录**；
   - 已把 `tdl` 加入系统 `PATH`；
   - 启动前设置环境变量 `TDL_PATH` 指向完整路径（见下文示例）。

   建议对照 Release 页提供的 `checksums.txt` 校验下载的压缩包 SHA-256。下载后先在终端运行 `tdl.exe version` 确认能正常执行。

3. **启动服务**

   - 双击 `start.bat`：自动寻找 `node`、打开浏览器访问 `http://127.0.0.1:8787`。
     - 默认会先清理残留 `tdl.exe` 进程以防会话库被锁；如想保留其他正在运行的 tdl 任务，请提前执行 `set SKIP_TDL_CLEANUP=1` 再运行 `start.bat`。
   - 或在命令行运行：

   ```powershell
   # 可选：显式指定 tdl 路径和代理（代理示例端口 1080 请替换为你自己的端口）
   $env:TDL_PATH = "D:\tools\tdl\tdl.exe"
   $env:TDL_PROXY = "socks5://127.0.0.1:1080"   # 不需要代理则不要设置或设为 ""
   node server.js
   ```

4. **网页登录 Telegram**

   打开 `http://127.0.0.1:8787` → 点击左下角 **「登录 tdl」**：
   - 如果需要代理，在弹窗里填写你的代理地址（格式示例 `socks5://127.0.0.1:1080`；留空为直连），可点「测试」检查 TCP 端口连通性，再点「保存」。
   - 点「开始登录」，依次输入带国家区号的手机号、Telegram App 内收到的验证码，以及（如开启过）两步验证密码。
   - 出现「登录成功」后，左侧会自动读取会话列表。
   - 如果也想用命令行预先登录主库，可在项目目录外执行 `tdl login -T code`（不要和网页登录同时进行），之后重启本服务同步会话副本。

5. **日常使用**

   - 左侧点击会话即自动载入（默认最近 200 条，可切换右上角范围；点「载入消息」强制回源刷新）。
   - 点图片/视频卡片进入全屏预览台，点「存这份」只下载这一条；勾选多条后点底部「下载选中」。
   - 顶栏「自动跟进」配合 ⚙ 设置目标会话、检查间隔与 `notify`（只提示）/ `auto`（自动下载）模式。
   - 「已下载」分页自动记录下载目录中的文件，支持预览、清理失效索引、在资源管理器中定位。

## ⚙️ 配置一览

所有环境变量都**不会**从 `.env` 文件自动读取；需要在启动前 export / `set` / `$env:` 设置。`.env.example` 仅作速查模板。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `8787` | Web UI 端口（仅监听 `127.0.0.1`） |
| `TDL_SERVE_PORT` | `8081` | 内部媒体流服务端口 |
| `TDL_PATH` | 自动查找同级/上级/PATH | `tdl` 可执行文件路径 |
| `TDL_PROXY` | `""`（直连） | 全局默认代理；网页保存的 `data/settings.json` 优先级更高 |
| `TDL_MAIN_STORE` | `~/.tdl/data` | 主会话库存目录 |
| `TDL_DOWNLOAD_DIR` | `./downloads` | 默认下载目录（网页里设置后会覆盖） |
| `TDL_WINPTY` | 自动查找 Git for Windows | 指定 `winpty.exe` 路径 |

完整配置、本地生成的数据文件说明见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

## 📁 目录结构（仓库内）

```text
.
├── server.js          # Node 原生 HTTP 服务、tdl 子进程调度、会话副本同步、Range 反代
├── start.bat          # Windows 一键启动脚本（纯 ASCII，避免编码问题）
├── clipwatch.ps1      # Windows 剪贴板轮询脚本（输出 Base64 行给后端）
├── package.json       # 仅声明元数据与 check/start 脚本，无第三方依赖
├── LICENSE            # GNU AGPL v3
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
安装 Git for Windows 到默认路径（`C:\Program Files\Git\usr\bin\winpty.exe`），或设置环境变量 `TDL_WINPTY` 指向你的 `winpty.exe`。网页登录使用 `-T code` 交互提示，普通管道会导致 tdl 报 `Incorrect function`，因此必须借助伪终端。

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

本项目采用 **GNU Affero General Public License v3.0 only**（见 [LICENSE](LICENSE)），与上游 [iyear/tdl](https://github.com/iyear/tdl) 的许可证保持一致。`tdl` 版权归其原作者所有。

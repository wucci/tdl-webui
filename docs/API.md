# 本地 HTTP API 说明

Web UI 与后端通过同源 JSON 接口通信。默认基地址：`http://127.0.0.1:8787`。

> **安全提示**：所有接口均无鉴权，仅限本机回环地址调用。不要把服务暴露到局域网或公网。

## 通用约定

- GET 请求无请求体；POST 请求体为 `application/json`。
- 成功时通常返回 `{ "ok": true, ... }`；业务失败多数也返回 HTTP 200，但 `{ "ok": false, "error": "原因" }`。
- 未预期异常返回 HTTP 500 `{ "ok": false, "error": "..." }`。

## 状态与静态资源

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/`、`/index.html` | 前端页面 |
| GET | `/static/<file>` | `public/` 下的静态文件（仅暴露该目录） |
| GET | `/api/status` | 查询 tdl 版本（执行 `tdl version`）、当前 `tdlPath`、串流进程状态与简要任务列表 |

## 登录与代理

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/login` | — | 获取网页登录状态快照（state、step、kind、事件列表、代理等） |
| POST | `/api/login/start` | `{ "proxy"?: string }` | 启动 `tdl login -T code`（经 `winpty`）。若传 `proxy` 会同时校验并保存代理设置 |
| POST | `/api/login/input` | `{ "value": string }` | 提交当前等待输入的手机号 / 验证码 / 2FA 密码 |
| POST | `/api/login/terminal` | `{ "proxy"?: string }` | 弹出独立 Windows 命令行窗口执行 `tdl login -T code`（不依赖 winpty）；完成标记出现后自动同步会话副本并刷新状态 |
| POST | `/api/login/cancel` | `{}` | 取消当前进行中的登录流程（同时会清理本工具启动的终端登录进程树） |
| POST | `/api/proxy` | `{ "proxy": string }` | 校验并保存代理；留空表示直连。变更时会重启内部串流进程并清空会话缓存 |
| POST | `/api/proxy/test` | `{ "proxy": string }` | 对代理做**真实握手测试**（超时 8 秒）：`socks5://` 做方法协商（可选用户名密码认证）+ CONNECT Telegram DC（`149.154.167.51:443`）；`http(s)://` 发送 `CONNECT` 并解析状态码。能识别协议前缀填反、407 认证需求及代理上游连通失败，返回 `{ ok, host, port, ms, note?, error? }` |

## 会话、导出与预览

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/chats` | `?force=1` 可选 | 执行 `tdl chat ls -o json` 返回归一化会话列表；无 `force=1` 时有 120 秒内存缓存 |
| POST | `/api/export` | `{ "chatId": string, "mode"?: "last"\|"all", "count"?: number, "fresh"?: boolean, "title"?: string }` | 执行 `tdl chat export` 并归一化为媒体卡片列表；切换到新导出时会中断上一个未完成的导出 |
| POST | `/api/serve` | `{ "src": string, "force"?: boolean }` | 为指定导出清单启动/复用 `tdl dl --serve` 并探测端口就绪 |
| GET | `/api/media` | `?peer=<id>&mid=<messageId>` | 反向代理内部 `/{peer}/{mid}` 媒体流，并兼容闭区间、开放区间与后缀 `Range` |

## 下载任务

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/download` | `{ "src": string, "ids": string[], "dir"?: string, "threads"?: number, "limit"?: number, "delay"?: string, "title"?: string }` | 从已导出清单中筛出 `ids` 生成子集 JSON，串行执行 `tdl dl` |
| GET | `/api/jobs` | — | 获取任务列表、百分比、速度（取解析速度与磁盘速度较大值）、`waitSec`（距上次真实数据进展秒数）、`err`、`doneCount`、耗时与末尾进度行 |
| POST | `/api/jobs/resume` | `{ "jobId": number }` | 重试或断点续传已停止/失败的任务（列表子集任务复用 `--skip-same --continue` 参数；链接类任务重新入队）。运行中或清单已丢失返回 `ok:false` |
| POST | `/api/jobs/stop` | `{ "jobId": number }` | 停止排队中或正在运行的任务 |

## 自动增量跟进

| 方法 | 路径 | 请求体 / 说明 |
| --- | --- | --- |
| GET | `/api/sync` | 当前跟进配置、运行状态、最近检查时间与待确认新增 ID |
| POST | `/api/sync/start` | `{ "chatId"?: string, "title"?: string, "interval"?: number, "mode"?: "notify"\|"auto", "maxSizeMB"?: number, "count"?: number, "dir"?: string }`。开启时**第一次只建立基线**，不会把已有消息当成新增下载 |
| POST | `/api/sync/stop` | `{}` 停止定时器，保留目标配置 |
| POST | `/api/sync/config` | 修改部分配置字段并持久化到 `data/sync.json` |
| GET | `/api/sync/latest` | 获取最近一次自动跟进导出的最新媒体列表（供前端「载入新内容」免重导使用） |
| POST | `/api/sync/ack` | `{}` 清空前端 NEW 标记列表 |

## 剪贴板捕获与已下载库

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/watch` | — | 剪贴板捕获开关、进程存活、队列长度与最近见过的 URL |
| POST | `/api/watch/toggle` | `{ "on"?: boolean, "dir"?: string }` | 开关捕获（开启时拉起 `clipwatch.ps1`）；若传 `dir` 同时更新捕获保存目录 |
| POST | `/api/watch/add` | `{ "url": string, "dir"?: string }` | 手动投递一个 `t.me` 消息链接进入下载队列（自动去重） |
| GET | `/api/library` | — | 返回本地文件索引；实时检查磁盘，已移动/删除的条目带 `missing: true` |
| GET | `/api/library/file` | `?path=<本机绝对路径>` | 流式播放已入库文件，支持 `Range`；路径必须在已入库索引集合中，否则返回 403 |
| POST | `/api/library/scan` | `{}` | 扫描当前捕获保存目录并补充入库记录（忽略 `.tmp`） |
| POST | `/api/library/remove` | `{ "path": string }` | 仅从索引中移除该路径（不删除磁盘文件） |
| POST | `/api/library/prune` | `{}` | 清理磁盘上已不存在的记录（不删除磁盘文件） |
| POST | `/api/library/reveal` | `{ "path": string }` | 调用 `explorer.exe /select` 在资源管理器中定位文件 |

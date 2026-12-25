# 第三方组件与许可证声明

本项目分发以下第三方未修改的官方二进制文件（以及 Release 免安装包内的运行时）。所有二进制均直接取自对应官方发行渠道，发布前已逐一核对官方公布的 SHA-256，未重新编译、未加壳、未做任何修改，也不包含任何个人会话或配置数据。

## 1. tdl（Telegram Downloader）

- **项目**：https://github.com/iyear/tdl
- **版本**：`v0.20.4`（2026-08-23 官方 Release）
- **发行页**：https://github.com/iyear/tdl/releases/tag/v0.20.4
- **对应源代码**：https://github.com/iyear/tdl/tree/v0.20.4 （源码归档：https://github.com/iyear/tdl/archive/refs/tags/v0.20.4.tar.gz ）
- **分发位置**：
  - Git 仓库根目录的 `tdl.exe`；
  - GitHub Release 免安装 ZIP 根目录的 `tdl.exe`。
- **官方 `tdl_Windows_64bit.zip` 的 SHA-256**：
  `3f219779c07a4be628c34491b9910c18a3b0a0ca0b0aa4f283bb83ab33b007c8`
- **`tdl.exe` 的 SHA-256**：
  `2c4057446d95fb0ebefe3ac6d81bf534b5b34363d01109c64aae1c3143cee56b`
- **许可证**：GNU Affero General Public License v3.0（AGPL-3.0）。完整许可证文本见本仓库根目录的 `LICENSE`（与上游 `tdl_Windows_64bit.zip` 内的 `LICENSE` 内容一致）。
- 根据 AGPL-3.0 要求，上述官方版本对应的完整源代码通过上方官方源码链接提供；接收者享有 AGPL-3.0 赋予的全部权利。`tdl` 版权归其作者及贡献者所有。

## 2. Node.js

- **项目**：https://nodejs.org/ ，源码仓库 https://github.com/nodejs/node
- **版本**：`v22.23.4`（Windows x64 官方发行包）
- **官方发行目录**：https://nodejs.org/dist/v22.23.4/
- **对应源代码**：https://github.com/nodejs/node/tree/v22.23.4 （源码归档：https://nodejs.org/dist/v22.23.4/node-v22.23.4.tar.gz ）
- **分发位置**：包含在 GitHub Release 免安装 ZIP 根目录中（Git 仓库源码本身不跟踪 `node.exe`，见 `.gitignore`）。
- **官方 `node-v22.23.4-win-x64.zip` 的 SHA-256**：
  `cbc74b5e0982c9dbb41525fd8fb5dcd32fbee237863f7829072f4639a1ce5f20`
- **免安装包内 `node.exe` 的 SHA-256**：
  `dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f`
- **许可证**：MIT（并附带其内置第三方组件各自的许可证声明），完整声明文本随官方发行包 `LICENSE` 原样保存在 [`LICENSES/Nodejs-LICENSE.txt`](LICENSES/Nodejs-LICENSE.txt)。

## 3. 关于 winpty（未随包分发）

Git 仓库与免安装 ZIP **均不打包** `winpty`。网页弹窗内登录若检测到本机已安装的 Git for Windows，会直接使用其自带的 `winpty.exe`（位于系统原有安装目录，不复制不分发）；未安装 Git for Windows 的用户使用内置的「用系统终端登录」功能（直接调用 Windows 自带 `cmd.exe`），不依赖任何第三方伪终端二进制。

## 本项目自身的许可证

除上述明确列出的第三方组件外，`tdl-webui` 自身的源代码以 **AGPL-3.0-only** 发布（见根目录 `LICENSE`）。

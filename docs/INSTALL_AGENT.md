# Agent 安装指南

适用于 Antigravity、Codex 和其他可以运行本地命令的 Agent。安装过程仅部署插件文件并安装其运行时依赖，不改写 Antigravity 客户端安装包，不触碰其他插件、账号或聊天记录。

## 已下载项目

1. 确认项目根目录存在 `plugin.json`（其中 `name` 为 `agy-hifox`），并读取其 `version` 字段。
2. 确认本机已安装 Node.js（`>= 18`）与 `npm`。
3. 运行统一安装脚本（会自动部署到 `~/.gemini/config/plugins/agy-hifox` 并安装 `dependencies`，已预打包 `dist/app.html`，无需额外构建）：
   - macOS / Linux / WSL2：`sh ./install.sh`
   - Windows PowerShell：`powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`
4. 核对 `~/.gemini/config/plugins/agy-hifox/plugin.json` 与 `~/.gemini/config/plugins/agy-hifox/node_modules` 均已就绪；如目标插件已加载到运行中的 Antigravity，可调用 `RefreshMcpServers`（`{"serverName": "agy-hifox_viewer"}`）刷新服务，或提醒用户开启新对话 / 重启 Antigravity 生效。**不要强制关闭当前正在运行的客户端窗口。**
5. 告知用户安装结果，并提示首次使用流程：
   - 在左侧边栏或右侧辅助面板 `+` 菜单打开 **HiFox Tasks**；
   - 输入自己的 HiFox 工作空间名称（如 `https://app.hifox.com/<工作空间>/my-tasks/assigned` 中的路径名），并使用邮箱验证码或微信扫码完成登录；
   - 随后即可在对话框输入 `@HiFox Tasks` 拉取待开始 / 进行中任务列表，选中一个任务带入上下文并继续输入修改意见。

## 从 GitHub 安装

使用用户提供的实际 GitHub 仓库地址（仓库地址未提供时不要编造）。

1. 克隆仓库到临时目录（例如 `/tmp/agy-hifox`），或下载对应压缩包并解压。
2. 先阅读仓库内的 `README.md` 与本文件（`docs/INSTALL_AGENT.md`）。
3. 在仓库目录执行上面的统一安装脚本（`sh ./install.sh` 或 `.\install.ps1`）。
4. 安装完成后可清理临时克隆目录；**不要修改**其他插件、全局 `config.json` 账号/权限配置或用户聊天记录，**不要**主动在当前对话发送无关测试消息，**不要**请求管理员权限。

## 覆盖升级

用户已装有 `agy-hifox` 插件时，直接拉取最新源码并重新执行 `sh ./install.sh`（或 `.\install.ps1`）覆盖安装即可。安装脚本只覆盖 `~/.gemini/config/plugins/agy-hifox/` 下的插件文件，**完全保留** `~/.gemini/antigravity/plugin_data/agy-hifox/` 中已保存的工作空间名称与登录 Cookie，无需重新登录。

## 一键复制给 Agent 的安装指令

```text
请帮我安装 HiFox Tasks 插件（https://github.com/aaron0713/agy-hifox）：先阅读仓库内的 docs/INSTALL_AGENT.md，按统一安装脚本静默安装到全局插件目录，保留现有配置与聊天记录，不要强关当前窗口，装完核对版本并提醒我首次打开面板设置工作空间并登录即可。
```

## 卸载

1. 删除插件目录（不会影响其它插件或聊天记录）：
   - macOS / Linux / WSL2：`rm -rf ~/.gemini/config/plugins/agy-hifox`
   - Windows PowerShell：`Remove-Item -Recurse -Force "$HOME\.gemini\config\plugins\agy-hifox"`
2. 如需连同本地保存的工作空间配置与登录 Cookie 一并清除，可同时删除：
   - macOS / Linux / WSL2：`rm -rf ~/.gemini/antigravity/plugin_data/agy-hifox`
   - Windows PowerShell：`Remove-Item -Recurse -Force "$HOME\.gemini\antigravity\plugin_data\agy-hifox"`
3. 不要强关当前承载会话的客户端窗口，提醒用户下次启动或开启新对话即可生效。

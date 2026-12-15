# HiFox Tasks (`agy-hifox`)

Antigravity 2.0 原生 HiFox 集成插件：支持在对话框中通过 `@HiFox Tasks` 拉取并选择**进行中 / 待开始**任务卡片带入对话上下文，同时提供侧边栏 / 辅助面板内嵌的 HiFox 任务看板与本机登录态持久化。

## 核心能力

- **对话内 `@HiFox Tasks` 选卡带入上下文**：在对话框输入 `@HiFox Tasks`（或直接带上任务号如 `@HiFox Tasks PROJ-123`），自动拉取指派给你的「进行中」和「待开始」任务列表供单选，选中后将完整任务描述、子任务与评论载入当前对话，方便直接开始开发并继续在对话框内输入修复意见。
- **内嵌 HiFox 任务看板**：支持从左侧边栏全页入口或右侧辅助面板 `+` 菜单直接打开 `https://app.hifox.com/<工作空间>/my-tasks/assigned`。
- 点击工具栏的 **Radar** 查看 [Gemini 雷达站](https://geminiradar.com/model-iq/)各模型和推理强度的排行。勾选题目可重算总分、API 等价费用和耗时，绿色行标出高分低价档位。每次打开都会拉取最新成绩，窗口开启期间每小时刷新，不缓存成绩。
- **自定义工作空间**：无任何硬编码组织名，首次使用输入你自己的 HiFox 工作空间名称即可（支持随时在顶部工具栏切换），配置保存在本机插件数据目录。
- **本机回环代理与持久化登录**：内置 `127.0.0.1` 回环代理，自动解决隔离 iframe 下的跨站 Cookie 与防盗链限制，登录凭据以 `0600` 权限仅保存在本地 `~/.gemini/antigravity/plugin_data/agy-hifox/`，不上传第三方服务器。

---

## 安装

> 环境要求：Antigravity 2.0+、Node.js `>= 18` 与 `npm`。

### 方式一：一句话发给 Agent 自动安装（推荐）

将仓库推送后，直接复制下方指令发送给 Antigravity（或其他支持终端的 Agent）即可全自动安装：

```text
请帮我安装 HiFox Tasks 插件（https://github.com/aaron0713/agy-hifox）：先阅读仓库内的 docs/INSTALL_AGENT.md，按统一安装脚本静默安装到全局插件目录，保留现有配置与聊天记录，不要强关当前窗口，装完核对版本并提醒我首次打开面板设置工作空间并登录即可。
```

详细执行规范见 [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md)。

### 方式二：手动命令行安装

克隆本仓库后，在仓库根目录执行：

```sh
git clone https://github.com/aaron0713/agy-hifox.git && cd agy-hifox
```

```sh
# macOS / Linux / WSL2
sh ./install.sh
```

```powershell
# Windows PowerShell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

---

## 首次使用

1. 安装完成后，开启新对话（或重启 Antigravity），从左侧边栏或右侧辅助面板 `+` 菜单打开 **HiFox Tasks**。
2. 在弹窗中输入你的 **HiFox 工作空间名称**（即 URL `https://app.hifox.com/<工作空间>/my-tasks/assigned` 中的路径名），或先点击「先登录 HiFox」。
3. 在面板内使用**邮箱验证码**或**微信扫码**登录一次（登录态会自动保存）。
4. 在「指派给我」看板里，点击待开始或进行中卡片的 **加入上下文**，即可在下一条对话消息中引用任务详情。也可以在对话框输入 **`@HiFox Tasks`**，从列表中选择任务。

---

## 升级与卸载

- **覆盖升级**：拉取最新代码后重新运行 `sh ./install.sh`（或 `.\install.ps1`），已保存的工作空间名称和登录 Cookie 会自动保留。
- **卸载**：删除 `~/.gemini/config/plugins/agy-hifox`（如需一并清理登录态与工作空间配置，再删除 `~/.gemini/antigravity/plugin_data/agy-hifox`）。

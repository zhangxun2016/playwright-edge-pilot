# Playwright Edge URL Pilot

在 **macOS** 上，让 Codex、Qoder 或 Claude Code 通过 Playwright MCP 在后台操作你已打开的 **Microsoft Edge** 标签页。每个助手会话有自己的操作目标，可以复用当前网页的登录状态。

这是基于 Playwright 的社区改版。仓库包含 Edge 扩展和配套 MCP 补丁，两端配合使用。当前版本为 **0.8.0**。

| 对助手说 | 会发生什么 |
| --- | --- |
| `接管1` | 连接窗口最左边的标签页，返回序号和标题。你可以接着要求助手读取或操作该页 |
| `抢占2` | 把另一个 Pilot 会话占用的第 2 页转给当前会话，其余页面保留在原会话 |
| `复制3` | 接管第 3 页，由助手把完整网址写入系统剪贴板并核验。需要助手能使用本机剪贴板 |
| `打开 https://example.com/` | 在当前窗口后台新建一页并接管。即使同址页面已经打开，也会新建 |
| `切换到已共享的「订单列表」` | 从本会话已共享的页面中按标题查找，重名时先确认 |

> [!IMPORTANT]
> **默认开启全自动授权。** 扩展需要网页、调试器、标签组、存储和本机通信权限。持有连接令牌的客户端可以操作已登录的网站。只连接可信助手。首次试用建议在扩展的「授权设置」中选择「自动记忆授权」，点击「保存并备份」，并用无敏感数据的页面测试。不要把令牌、含登录信息的网址或站点备份发到聊天、日志或仓库。

## 安装

准备 macOS、Microsoft Edge、Node.js 20 或更高版本、npm、`patch` 和支持本地 stdio MCP 服务的助手。当前版本使用 macOS 的窗口检测与本机备份机制。

### 1. 安装配套服务

用 Git 克隆仓库，或从 GitHub 的 **Code → Download ZIP** 下载并解压。使用 ZIP 时，直接进入包含 `setup.sh` 的目录，从第三条命令开始执行。

```sh
git clone https://github.com/zhangxun2016/playwright-edge-pilot.git
cd playwright-edge-pilot
sh setup.sh
npm test
printf '%s/launch.sh\n' "$PWD"
```

安装脚本按锁文件安装 `@playwright/mcp@0.0.88`，应用 [playwright-core 补丁](patches/playwright-core.patch)，并为当前 macOS 用户注册授权设置备份程序。记下最后一行打印的启动脚本绝对路径。单独执行 `npm ci` 会覆盖补丁，之后请重新运行 `sh setup.sh`。

### 2. 加载扩展

1. 在要使用的 Edge 个人资料中打开 `edge://extensions`，开启「开发人员模式」。
2. 选择「加载解压缩的扩展」，选中仓库内的 `extension` 文件夹。这个文件夹里应直接包含 `manifest.json`。
3. 核对扩展名 **Playwright Edge URL Pilot** 和 ID `fhdncmdehkeaofpchfpaecgmgbipajol`。点击扩展图标进入管理页，选择合适的授权模式。

### 3. 在本机保存连接令牌

先将整段命令粘贴到 macOS 终端运行。待终端提示后，点击扩展管理页 **Token** 旁的复制按钮，再回到终端按回车。命令会校验剪贴板内容，仅将令牌保存到当前用户的文件中。

```sh
(
  set -eu
  umask 077
  printf '请复制 Pilot 管理页的 Token，然后按回车。\n'
  read -r answer </dev/tty
  token=$(pbpaste | sed 's/^PLAYWRIGHT_MCP_EXTENSION_TOKEN=//')
  if [ "${#token}" -ne 43 ] || ! printf '%s' "$token" | grep -Eq '^[a-zA-Z0-9_-]{43}$'; then
    echo '令牌格式不对，未写入文件。' >&2
    exit 1
  fi
  mkdir -p "$HOME/.codex"
  file="$HOME/.codex/playwright-edge-pilot.token"
  tmp=$(mktemp "$file.XXXXXX")
  printf '%s' "$token" > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
  echo '令牌已保存。请清除剪贴板中的令牌。'
)
```

`launch.sh` 会读取这一文件，多个客户端可共用。使用其他凭据管理工具时，可在文件不存在的情况下向服务注入 `PLAYWRIGHT_MCP_EXTENSION_TOKEN` 环境变量。重新生成令牌后需更新本机配置并重启服务，已连接的客户端可在管理页点击 **Disconnect** 断开。

### 4. 配置助手

将示例中的 `/path/to/playwright-edge-pilot/launch.sh` 换成安装时打印的绝对路径。保留已有的其他 MCP 服务。

**Codex** 可在 `~/.codex/config.toml` 中加入以下配置。

```toml
[mcp_servers.playwright_edge_pilot]
command = "/bin/sh"
args = ["/path/to/playwright-edge-pilot/launch.sh"]
```

**Qoder、Claude Code 等支持 JSON 的客户端** 可将 `playwright_edge_pilot` 这一项合并到现有的 `mcpServers` 中。

```json
{
  "mcpServers": {
    "playwright_edge_pilot": {
      "command": "/bin/sh",
      "args": ["/path/to/playwright-edge-pilot/launch.sh"]
    }
  }
}
```

重启对应的 MCP 服务或助手。把[中文指令约定](assistant-instructions.md)加入助手的项目指令或直接贴入对话。**「接管1」「复制3」是给助手的自然语言约定**，由助手将其转换为 MCP 调用。

## 第一次试用

在 Edge 里打开 `https://example.com/`，记住它的实际序号。假设它是第 1 页，向助手发送以下指令。

> 使用 playwright_edge_pilot 接管第 1 页，只告诉我实际序号和标题。

自动记忆模式下，首次访问该站点需你在确认页点击 **Allow**。看到助手返回「第 1 页，Example Domain」后，可以继续说「读取这个页面的主标题」。结束时在扩展管理页点击 **Disconnect**，页面会保持打开。

**序号随分组变化。** 从左向右数，固定页也计入。同一会话会把当前窗口内未分组的普通页追加到组尾。例如原顺序为 A、B、C，依次「接管1」「接管3」后，可能变为 A、C、B。此时 C 是第 2 页，再说「接管3」会选中 B。固定页和已有个人分组保持原样。

**抢占仅转移一页。** 当另一个会话正在操作目标页时，普通接管会停止。明确说「抢占2」或「强制接管2」才会转移。原会话若失去当前操作页，需要重新选页。已经发出的操作可能已生效，执行写入前请先核对页面状态。

## MCP 工具

客户端使用标准输入和输出与 `launch.sh` 通信。接管和新建都可以作为第一次调用。

| 目的 | 工具 | 参数 |
| --- | --- | --- |
| 接管第 3 页 | `browser_takeover_tab` | `{"tabNumber":3}` |
| 明确要求转移第 3 页 | `browser_takeover_tab` | `{"tabNumber":3,"force":true}` |
| 后台新建并接管 | `browser_open_tab` | `{"url":"https://example.com/"}` |
| 首次连接按完整网址唯一匹配 | `browser_tabs` | `{"action":"list","targetUrl":"https://example.com/path"}` |
| 查看本会话共享页 | `browser_tabs` | `{"action":"list"}` |
| 切换到共享列表第一项 | `browser_tabs` | `{"action":"select","index":0}` |

- 窗口序号 `tabNumber` 从 **1** 开始，已共享列表的 `index` 从 **0** 开始。接管结果含标题、网址、当前序号及耗时。发生移位时，`requestedTabNumber` 表示原序号。
- `force` 默认值为 `false`，仅适用于按号接管。成功转移会返回原会话名称 `transferredFrom` 和编号 `transferredFromSessionId`。普通接管失败后请等待用户决定。
- 新建页面只接受完整的 HTTP 或 HTTPS 网址，禁止包含用户名、密码和主机通配符。按完整网址查找现有页时，路径、查询参数和片段都参与匹配。
- 目标被替换、关闭、跨站跳转或授权取消时，停止操作并核对当前页面。新建失败时，已创建的页面可能仍在窗口中。

## 授权、备份与断开

点击扩展图标，选择「授权设置」。**全自动授权**允许通过令牌验证的客户端直接接管目标网页。**自动记忆授权**会在首次访问某个站点时等待你点击 Allow 或 Allow and add tab，之后按协议、主机名和端口识别已授权站点。切换模式保留站点记忆。如需重新确认，可在「已记住的站点」里清除全部记忆并保存。

「保存并备份」会把模式和站点列表保存到 Edge 和本机。备份位于 `~/Library/Application Support/Playwright Edge URL Pilot/authorization.json`，同一 macOS 用户的多个 Edge 个人资料共用此文件。备份不含连接令牌。重装后可点击「从备份填入」，核对后再保存。

在管理页点击 **Disconnect** 或结束 MCP 连接，Pilot 会解散本次会话创建的标签组，保留页面及当时的顺序。其他会话保留各自的组。要移除扩展，可在断开后到 `edge://extensions` 操作，并从助手配置中移除相应服务。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到 Edge 窗口或扩展 | 确保有可见的普通 Edge 窗口，并在该个人资料中加载正确的 `extension` 目录。如果安装了多个副本，核对使用的个人资料与令牌 |
| 助手找不到 Node | 在终端运行 `command -v node`，将结果作为 MCP 服务环境变量 `PLAYWRIGHT_EDGE_PILOT_NODE` 的值 |
| 没有 `browser_takeover_tab` 或缺少 `force` | 检查 MCP 启动路径，确保扩展与服务均为 Pilot 0.8.0 或更高版本。完成当前操作后，重新加载扩展并重启服务 |
| 身份验证失败 | 从当前个人资料重新复制 Token，在本机更新令牌文件并重启 MCP。不要把令牌贴到问题报告中 |
| 设置已保存，备份不可用 | 在仓库目录执行 `node backup-host.mjs --install`，重新打开授权设置并保存 |
| 更新后提示补丁未安装 | 在仓库根目录重新运行 `sh setup.sh` 和 `npm test`。补丁依赖锁文件中的精确版本 |

## 测试和许可

`npm test` 使用本地模拟页面和独立的临时数据，覆盖授权、按号与网址接管、后台新建、分组、单页转移、断开恢复和备份。测试不需要真实浏览器令牌。实际连接可用 Example Domain 页面验证。

本项目改编自 [Microsoft Playwright](https://github.com/microsoft/playwright)，配合 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 使用。上游版权、修改说明和相关许可保留在 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与 [REACT-LICENSE](REACT-LICENSE) 中。

# Playwright Edge URL Pilot

让 AI 助手直接操作你在 Mac 上已经打开的 Microsoft Edge 页面。比如，你正在看第 1 页，想让助手整理第 3 页的表格，可以在助手对话框发出这样的请求。

> 接管3，把当前页的表格整理成「名称、数量、状态」三列。只读这一页，不翻页，不提交。

助手会在后台连接第 3 页，沿用你在 Edge 中的登录状态。你可以继续看第 1 页，也可以随时在扩展管理页断开连接。

**0.8.0 · macOS · Microsoft Edge · Codex / Qoder CLI / Claude Code**

[下载 ZIP](https://github.com/zhangxun2016/playwright-edge-pilot/archive/refs/heads/main.zip) · [实操示例](EXAMPLES.md) · [给助手的中文指令约定](assistant-instructions.md)

## 可以做什么

| 想做的事 | 直接对助手说 | 执行结果 |
| --- | --- | --- |
| 选中已有页 | `接管1` | 首次建立连接，返回实际序号和标题。再次接管同一页可直接复用 |
| 追加另一页 | `接管3` | 保留上一页的共享状态，操作目标改为第 3 页。普通页会自动加入本会话的彩色组 |
| 复制地址 | `复制2` | 助手把第 2 页的完整网址写入本机剪贴板并核验，保留查询参数和片段。需要助手能操作剪贴板 |
| 后台新开一页 | `打开 https://example.com/` | 在当前窗口新建一页并接管。即使同一网址已经打开，也会新建 |
| 按网址找到已有页 | `接管网址为 https://example.com/ 的现有页` | 首次连接时按完整网址查找，仅有一个匹配结果才接管 |
| 在共享页间切换 | `切换到已共享的「订单列表」` | 只在该会话已共享的页面中按标题匹配，重名时先确认 |
| 从另一会话接手 | `抢占2` 或 `强制接管2` | 仅把第 2 页转入本会话，其他页留在原会话。普通接管失败不会自动抢占 |
| 自己挑选页面 | `使用 Pilot，让我手动选择要共享的网页` | 使用未指定目标的连接，在确认页选标签页或标签组 |
| 结束共享 | 在管理页点击 **Disconnect** | 解除该会话的共享和自动分组，保留网页 |

**接管后可以继续下达任务。** 助手可以通过配套的 Playwright MCP 读取页面、点击、输入、筛选、截图，或对照两个已共享的页面。只说「接管3」时，助手只需返回序号和标题。具体任务、操作范围和停止位置由你指定。

**数字按当前窗口从左到右数，从 1 开始，包含固定页。** 分组可能改变顺序。比如 A、B、C 三页依次执行「接管1」「接管3」，顺序可能变成 A、C、B。这时助手会报告 C 从第 3 页移到第 2 页。再说「接管3」选中的是 B。

> [!IMPORTANT]
> 默认开启**全自动授权**。持有连接令牌的客户端可以控制已登录的网页。首次使用建议选择**自动记忆授权**，先在无敏感信息的网页上试用。只向可信助手开放访问权限，切勿把 Token、含凭据的网址或站点备份发到聊天、日志或仓库。

## 下载后怎样装好

**Edge 扩展**负责连接网页，**本机 MCP 服务**把助手发出的操作传给扩展。[中文指令约定](assistant-instructions.md)让助手知道「接管」「抢占」「复制」分别要做什么。扩展图标用于管理连接和授权，日常任务在助手对话框里发送。

当前版本面向 macOS 上的 Microsoft Edge，使用了 macOS 窗口检测和本机备份机制。Windows、Linux、Chrome 及手机浏览器暂未适配。请先安装 [Microsoft Edge](https://www.microsoft.com/edge/download)、[Node.js](https://nodejs.org/) 20 或更高版本，以及至少一个支持本地 MCP 服务的助手。

### 1. 下载整个仓库并打开终端

**使用 ZIP**。在 GitHub 点 **Code → Download ZIP**，解压后把整个文件夹放到准备长期保留的位置。打开 macOS「终端」，键入 `cd` 加一个空格，把解压后的文件夹拖入终端，按回车。运行 `ls`，应能看到 `setup.sh`、`launch.sh` 和 `extension`。

**使用 Git**。已经下载 ZIP 的读者可以跳过这两行。

```sh
git clone https://github.com/zhangxun2016/playwright-edge-pilot.git
cd playwright-edge-pilot
```

### 2. 安装并检查本机服务

保持终端位于刚才的目录。执行这三行，确认 Node 主版本至少为 20，npm 能打印版本号，`patch` 能打印所在路径。若 `patch` 缺失，可运行 `xcode-select --install` 安装 Apple 命令行工具。

```sh
node -v
npm -v
command -v patch
```

安装并运行测试。首次安装需要联网下载依赖。

```sh
sh setup.sh && npm test
printf '%s/launch.sh\n' "$PWD"
```

**成功标志**是测试结果显示 `fail 0`，最后一行打印以 `/launch.sh` 结尾的绝对路径。0.8.0 包含 82 项测试。保留这个终端窗口，稍后在同一目录配置助手。安装和测试都不需要你提供网页账号。

安装脚本会按锁文件安装 `@playwright/mcp@0.0.88`，应用 [playwright-core 补丁](patches/playwright-core.patch)，并为当前 macOS 用户注册授权设置备份程序。

### 3. 在 Edge 加载扩展

1. 在要使用的 Edge 个人资料中打开 `edge://extensions`，开启「开发人员模式」。
2. 选择「加载解压缩的扩展」，选中仓库内的 `extension` 文件夹。这个文件夹里应直接包含 `manifest.json`。
3. 核对扩展名 **Playwright Edge URL Pilot** 和 ID `fhdncmdehkeaofpchfpaecgmgbipajol`。点击扩展图标进入管理页，打开「授权设置」，首次使用建议勾选「自动记忆授权」并点击「保存并备份」。返回管理页可看到 **Token** 和 **Connected clients**。

### 4. 在本机保存连接令牌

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

### 5. 让助手连接 Pilot

**只需配置你使用的助手。** 保持终端位于包含 `launch.sh` 的目录，选择对应命令执行。命令中的 `"$PWD/launch.sh"` 会自动使用当前文件夹的完整路径，含空格的目录也可用。以下命令写入当前用户的配置，多个助手可分别注册同一份脚本。

**[Codex CLI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)**

```sh
codex mcp add playwright_edge_pilot -- /bin/sh "$PWD/launch.sh"
```

**[Qoder CLI](https://docs.qoder.com/cli/mcp-servers)**

```sh
qoder mcp add --scope user --transport stdio playwright_edge_pilot /bin/sh "$PWD/launch.sh"
```

如果本机命令名是 `qodercli`，把开头的 `qoder` 替换为 `qodercli`。

**[Claude Code](https://code.claude.com/docs/en/mcp)**

```sh
claude mcp add --scope user --transport stdio playwright_edge_pilot -- /bin/sh "$PWD/launch.sh"
```

<details>
<summary>没有安装命令行工具，或已有同名服务？展开查看手动配置</summary>

已通过命令成功添加的读者可以跳过。手动配置时，把 `/path/to/playwright-edge-pilot/launch.sh` 替换为安装时打印的绝对路径。已有同名配置时更新它，保留其他服务。

**Codex** 可在 `~/.codex/config.toml` 中加入以下配置。

```toml
[mcp_servers.playwright_edge_pilot]
command = "/bin/sh"
args = ["/path/to/playwright-edge-pilot/launch.sh"]
```

**Qoder CLI** 默认使用 `~/.qoder/settings.json`，**Claude Code** 的用户级 MCP 设置通常在 `~/.claude.json`。将 `playwright_edge_pilot` 这一项合并到现有的 `mcpServers` 中。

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

</details>

重启对应助手或重新加载 MCP 服务。在助手的 MCP 列表中确认有 `playwright_edge_pilot`，并能看到 `browser_takeover_tab` 和 `browser_open_tab`。由助手自动启动服务，平时无需自己在终端里运行 `launch.sh`。

### 6. 启用中文短指令并试一次

1. 打开下载目录中的 [assistant-instructions.md](assistant-instructions.md)，把全文粘贴到助手的新对话中。想让后续会话沿用，可将内容加入对应项目的指令文件，例如 Codex 的 `AGENTS.md`、Qoder 的 `QODER.md` 或 Claude Code 的 `CLAUDE.md`。保留原有项目指令。
2. 在 Edge 打开 [Example Domain](https://example.com/)，记住该页当前的序号。假设它是第 1 页，在**助手对话框**发送 `接管1`。如果它排在第 4 页，就发 `接管4`。
3. 在自动记忆模式下，第一次使用该网站需要你核对确认页里的网址并点击 **Allow**。在全自动模式下通常直接连接。

| 你接着做什么 | 怎样算成功 |
| --- | --- |
| 查看接管结果 | 助手返回实际序号和标题「Example Domain」，目标网页没有被重新打开 |
| 发送 `读出当前页面的主标题` | 助手能读到页面中的「Example Domain」 |
| 发送 `复制1`，数字换成实际序号 | 粘贴到空白文本中得到完整的 `https://example.com/` |
| 点击扩展图标，找到本次连接并点击 **Disconnect** | 该会话的共享结束，网页还在 |

如果助手不理解短指令，可先直接发送「请用 playwright_edge_pilot 的 browser_takeover_tab 接管第 1 页，只告诉我实际序号和标题」。完整指令能成功时，检查当前对话是否加载了中文指令约定。

## 日常使用

- **先选页，再操作**。已接管的当前页可连续操作。可以接着说「只读出可见表格里的订单号和状态」，也可以一次说完「接管2，按日期倒序，截取排序后的第一页」。
- **多页对照**。先分别接管两个页面。记下助手返回的新序号，再说「对比两个已共享页面中的商品名称和价格，只列出不同项」。
- **单页转移**。Codex 正在使用第 2 页时，Qoder 普通「接管2」会停止。若确实要交给 Qoder，在 Qoder 中说「抢占2」。核对原会话名、标题和新序号。原会话失去当前操作页时会暂停，重新选页即可继续。抢占不会撤回已经发出的点击或提交。
- **已有页和新建页**。「打开 https://example.com/」会新建后台页。「在第 2 页打开 https://example.com/」会改变已有页面，可能丢失未保存的表单内容。

[实操示例](EXAMPLES.md) 提供连续对话、页面变化和常见失败的处理方法。

## 授权、备份与断开

点击扩展图标，选择「授权设置」。**全自动授权**允许通过令牌验证的客户端直接接管目标网页。**自动记忆授权**会在首次访问某个站点时等待你点击 Allow 或 Allow and add tab，之后按协议、主机名和端口识别已授权站点。切换模式保留站点记忆。如需重新确认，可在「已记住的站点」里清除全部记忆并保存。

「保存并备份」会把模式和站点列表保存到 Edge 和本机。备份位于 `~/Library/Application Support/Playwright Edge URL Pilot/authorization.json`，同一 macOS 用户的多个 Edge 个人资料共用此文件。备份不含连接令牌。重装后可点击「从备份填入」，核对后再保存。

在管理页点击 **Disconnect** 或结束 MCP 连接，Pilot 会解散本次会话创建的标签组，保留页面及当时的顺序。其他会话保留各自的组。要移除扩展，可在断开后到 `edge://extensions` 操作，并从助手配置中移除相应服务。

## 如何更新

先结束进行中的任务，再断开 Pilot 连接。使用 Git 下载的用户可在仓库目录运行 `git pull --ff-only`。使用 ZIP 的用户可下载新版本并解压到固定位置，保留之前的文件夹直至新版本验证通过。

重新运行 `sh setup.sh && npm test`。在 `edge://extensions` 中重新加载扩展并重启助手。如果目录改变，请更新 MCP 中的启动脚本路径，并确保 Edge 加载的是新目录下的 `extension`。若令牌改变，重新保存 Token。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| `sh: setup.sh: No such file or directory` | 运行 `pwd` 和 `ls`，确保当前目录同时包含 `setup.sh` 和 `extension`，且 ZIP 已解压 |
| 只有扩展图标，找不到输入框 | 点击图标只会打开管理页。将操作指令发到已配置 Pilot 的 AI 助手对话框 |
| 接管后序号变了 | 同一会话的普通页会追加到组尾。按助手报告的新序号继续，固定页和已有个人分组保留原样 |
| 确认页一直等待 | 核对网址后由本人点击 Allow 或 Allow and add tab。若目标不对，取消并重新选择 |
| 找不到 Edge 窗口或扩展 | 确保有可见的普通 Edge 窗口，并在该个人资料中加载正确的 `extension` 目录。如果安装了多个副本，核对使用的个人资料与令牌 |
| 助手找不到 Node | 在终端运行 `command -v node`，将结果作为 MCP 服务环境变量 `PLAYWRIGHT_EDGE_PILOT_NODE` 的值 |
| 没有 `browser_takeover_tab` 或缺少 `force` | 检查 MCP 启动路径，确保扩展与服务均为 Pilot 0.8.0 或更高版本。完成当前操作后，重新加载扩展并重启服务 |
| 身份验证失败 | 从当前个人资料重新复制 Token，在本机更新令牌文件并重启 MCP。不要把令牌贴到问题报告中 |
| 设置已保存，备份不可用 | 在仓库目录执行 `node backup-host.mjs --install`，重新打开授权设置并保存 |
| 更新后提示补丁未安装 | 在仓库根目录重新运行 `sh setup.sh` 和 `npm test`。补丁依赖锁文件中的精确版本 |

## 开发者参考

<details>
<summary>查看 MCP 工具、参数和返回值</summary>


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

</details>

## 测试和许可

`npm test` 使用本地模拟页面和独立的临时数据，覆盖授权、按号与网址接管、后台新建、分组、单页转移、断开恢复和备份。测试不需要真实浏览器令牌。实际连接可用 Example Domain 页面验证。

本项目改编自 [Microsoft Playwright](https://github.com/microsoft/playwright)，配合 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 使用。上游版权、修改说明和相关许可保留在 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与 [REACT-LICENSE](REACT-LICENSE) 中。

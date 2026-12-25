# Playwright Edge URL Pilot

让 AI 助手直接操作你在 Mac 或 Windows 电脑上已经打开的 Microsoft Edge 页面。比如，你正在看第 1 页，想让助手整理第 3 页的表格，可以在助手对话框发出这样的请求。

> 接管3，把当前页的表格整理成「名称、数量、状态」三列。只读这一页，不翻页，不提交。

助手会在后台连接第 3 页，沿用你在 Edge 中的登录状态。你可以继续看第 1 页，也可以随时在扩展管理页断开连接。

**0.9.0 · Windows 10 / 11 和 macOS · Microsoft Edge · Codex / Qoder CLI / Claude Code**

[安装和配对](#安装和配对) · [实操示例](EXAMPLES.md) · [给助手的中文指令约定](assistant-instructions.md)

**[下载离线使用教程](https://github.com/zhangxun2016/playwright-edge-pilot/raw/refs/heads/main/docs/Playwright-Edge-Pilot-0.9.0.html)** · 保存后双击 HTML，即可查看安装步骤、复制中文指令和查找常见问题。可以单独转发这份教程。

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

## 安装和配对

**先完整解压 ZIP，保留整个文件夹。** 建议放到当前用户可写、不会随手清理的位置。带有 `offline` 文件夹的分享包已附三个锁定版本的 npm 依赖，可以离线安装 Pilot。只有源码时，首次安装需从 npm 下载依赖。

需要 [Microsoft Edge 正式版](https://www.microsoft.com/edge/download)、[Node.js](https://nodejs.org/) 20 或更新版本（含 npm，推荐 24）和一个支持本地 MCP 的助手。Windows 请在与 Edge 相同的 Windows 用户会话中运行，使用系统自带的 Windows PowerShell，暂不支持从 WSL 连接宿主机 Edge。

### 1. 运行安装和检查

| 系统 | 操作 |
| --- | --- |
| Windows 10 / 11 | 双击解压目录里的 **`Windows.cmd`**。看到「现在配对吗」时保留窗口，先完成第 2 步。 |
| macOS | 在终端输入 `cd` 和一个空格，把解压后的文件夹拖到终端，按回车。运行 `sh setup.sh --test`。 |

两端也可以在解压目录的终端运行 `node setup.cjs --test`。程序安装锁定的依赖、应用本目录的补丁、运行自动测试，然后为当前系统用户注册授权备份程序。看到 `fail 0` 和「Pilot 安装完成」后，记下输出的扩展路径及助手配置。测试无需浏览器令牌。

### 2. 在 Edge 加载扩展

1. 打开 `edge://extensions`，开启「开发人员模式」，点击「加载解压缩的扩展」。
2. 选择刚才打印的 **`extension`** 文件夹。里面应直接包含 `manifest.json`。
3. 核对名称 **Playwright Edge URL Pilot**、版本 **0.9.0** 和 ID `fhdncmdehkeaofpchfpaecgmgbipajol`。首次试用建议打开「授权设置」，勾选「自动记忆授权」并点击「保存并备份」。
4. 回到扩展管理页，点击 **Token** 旁的复制按钮。

### 3. 在本机配对

Windows 双击安装的用户回到刚才的窗口，按 **Y**。其他用户在解压目录运行 `node pair.cjs`。看到「请粘贴」提示后再粘贴并按回车，输入时不会显示令牌。完成后清除剪贴板里的令牌。

默认保留原配对。若更换个人资料或重新生成 Token，运行 `node pair.cjs --replace`，再粘贴新令牌并重启 MCP。令牌只保存在当前用户的 `.codex/playwright-edge-pilot.token` 文件中。没有该文件时，服务也接受由本机凭据管理工具注入的 `PLAYWRIGHT_MCP_EXTENSION_TOKEN`。

### 4. 让助手连接 Pilot

只需配置自己使用的助手。可以直接使用安装程序打印的配置。**Codex** 使用 TOML 片段，**Qoder CLI** 和 **Claude Code** 使用 JSON 中的 `playwright_edge_pilot` 项。已有同名配置时更新该项，保留其他服务。已用 `launch.sh` 的 Mac 用户可沿用原路径。

也可以从项目目录执行下列对应的命令。Windows 在资源管理器地址栏输入 `powershell` 后按回车，即可进入当前目录。使用命令行添加服务后无需再手动写配置。

**Windows PowerShell** 先运行这两行取得本机路径。

```powershell
$nodePath = (Get-Command node.exe).Source
$pilotPath = (Resolve-Path -LiteralPath '.\launch.cjs').Path
```

按所用助手选择下面一行执行。

```powershell
codex mcp add playwright_edge_pilot -- "$nodePath" "$pilotPath"
qoder mcp add --scope user --transport stdio playwright_edge_pilot "$nodePath" "$pilotPath"
claude mcp add --scope user --transport stdio playwright_edge_pilot -- "$nodePath" "$pilotPath"
```

**macOS 终端** 按所用助手选择下面一行执行。

```sh
codex mcp add playwright_edge_pilot -- /bin/sh "$PWD/launch.sh"
qoder mcp add --scope user --transport stdio playwright_edge_pilot /bin/sh "$PWD/launch.sh"
claude mcp add --scope user --transport stdio playwright_edge_pilot -- /bin/sh "$PWD/launch.sh"
```

如果本机命令名是 `qodercli`，请将 `qoder` 换成 `qodercli`。若 PowerShell 提示禁止运行某个助手的 `.ps1` 文件，可使用对应的 `.cmd` 命令或直接使用安装时打印的配置。

<details>
<summary>手动配置示例</summary>

以 Windows 为例，把示例路径替换成安装程序输出的具体路径。若路径有空格，应保留引号和双反斜杠。

Codex 用户配置在用户目录的 `.codex/config.toml`。

```toml
[mcp_servers.playwright_edge_pilot]
command = "C:\\Program Files\\nodejs\\node.exe"
args = ["D:\\Tools\\playwright-edge-pilot\\launch.cjs"]
```

Qoder CLI 的用户配置通常在用户目录的 `.qoder/settings.json`，Claude Code 的用户配置通常在 `.claude.json`。把服务合并到现有的 `mcpServers` 对象中。

```json
{
  "mcpServers": {
    "playwright_edge_pilot": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["D:\\Tools\\playwright-edge-pilot\\launch.cjs"]
    }
  }
}
```

</details>

重启助手或重新加载 MCP，确认 `playwright_edge_pilot` 提供 `browser_takeover_tab` 和 `browser_open_tab`。助手会自动启动服务。

### 5. 启用中文短指令并试一次

1. 打开解压目录中的 [assistant-instructions.md](assistant-instructions.md)，把全文粘贴到助手的新对话中。想让后续会话沿用，可将内容加入对应项目的指令文件，例如 Codex 的 `AGENTS.md`、Qoder 的 `QODER.md` 或 Claude Code 的 `CLAUDE.md`。保留原有项目指令。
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

「保存并备份」会把授权模式和站点列表保存到 Edge 和本机。同一系统用户的多个 Edge 个人资料共用备份。备份不含连接令牌。重装后可点击「从备份填入」，核对后再保存。

| 系统 | 备份位置 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Playwright Edge URL Pilot\authorization.json` |
| macOS | `~/Library/Application Support/Playwright Edge URL Pilot/authorization.json` |

Windows 安装程序按 [Microsoft Edge 本机消息传递说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) 向当前用户的 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.playwright_edge_pilot.backup` 注册本机备份程序。仅上述 Pilot 扩展 ID 可调用。若单位策略禁用了本机消息传递，仍可保存设置到当前扩展。

在管理页点击 **Disconnect** 或结束 MCP 连接，Pilot 会解散本次会话创建的标签组，保留页面及当时的顺序。其他会话保留各自的组。要移除扩展，可在断开后到 `edge://extensions` 操作，并从助手配置中移除相应服务。

## 如何更新

先结束进行中的任务并断开 Pilot 连接。解压新版本，保留旧目录直至验证通过。在新目录中运行 `node setup.cjs --test`。打开 `edge://extensions`，原路径未变时重新加载扩展，路径改变时选择新目录下的 `extension` 并更新 MCP 启动路径。若令牌改变，重新配对。最后重启助手。

转发时请使用原始分享包，每个人都要在自己电脑上配对。授权设置、站点记录、个人令牌和助手配置请留在本机。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| `sh: setup.sh: No such file or directory` | 确保 ZIP 已完整解压，当前目录同时包含 `setup.cjs` 和 `extension` |
| 只有扩展图标，找不到输入框 | 点击图标只会打开管理页。将操作指令发到已配置 Pilot 的 AI 助手对话框 |
| 接管后序号变了 | 同一会话的普通页会追加到组尾。按助手报告的新序号继续，固定页和已有个人分组保留原样 |
| 确认页一直等待 | 核对网址后由本人点击 Allow 或 Allow and add tab。若目标不对，取消并重新选择 |
| 找不到 Edge 窗口或扩展 | 确保有可见的普通 Edge 窗口，并在该个人资料中加载正确的 `extension` 目录。如果安装了多个副本，核对使用的个人资料与令牌 |
| 助手找不到 Node | 将安装程序输出的 Node 绝对路径设为服务启动命令，参数为 `launch.cjs` 的完整路径。使用 `launch.sh` 时可设置 `PLAYWRIGHT_EDGE_PILOT_NODE` |
| 没有 `browser_takeover_tab` 或缺少 `force` | 检查 MCP 启动路径，确保扩展与服务均为 Pilot 0.8.0 或更高版本。完成当前操作后，重新加载扩展并重启服务 |
| 身份验证失败 | 从当前个人资料重新复制 Token，在本机更新令牌文件并重启 MCP。不要把令牌贴到问题报告中 |
| 设置已保存，备份不可用 | 在仓库目录执行 `node backup-host.mjs --install`，重新打开授权设置并保存 |
| 更新后提示补丁未安装 | 在项目根目录重新运行 `node setup.cjs --test`。补丁依赖锁文件中的精确版本 |

## 开发者参考

<details>
<summary>查看 MCP 工具、参数和返回值</summary>


客户端通过标准输入和输出与 `node launch.cjs` 通信。接管和新建都可以作为第一次调用。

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

`npm test` 使用本地模拟页面和独立的临时数据，覆盖授权、按号与网址接管、后台新建、分组、单页转移、断开恢复和备份。测试不需要真实浏览器令牌。Windows 窗口检测和注册表写入在测试中使用模拟数据。首次在 Windows 上使用时，请另外验证「保存并备份」、重启后读取、按号接管和后台新建。

本项目改编自 [Microsoft Playwright](https://github.com/microsoft/playwright)，配合 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 使用。上游版权、修改说明和相关许可保留在 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与 [REACT-LICENSE](REACT-LICENSE) 中。

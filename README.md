# dsh-browser-mcp

给 DeepSeek Harness（DSH）用的**常驻浏览器 MCP 插件**：让模型通过一组 `mcp__browser__*` 工具，在真实的 Chrome / Edge 里打开网页、读取正文、点击填写、截图、搜索。

- 一个浏览器进程常驻，跨工具调用复用；每个 `session` 是独立的标签页/浏览器上下文（独立 Cookie）。
- Cookie / localStorage 自动保存到磁盘，DSH 退出、插件重载或下次启动后仍然有效（"登录一次，下次还在"）。
- 通过 DSH 自带的 `@deepseek-ai/dsh-mcp-client` 以 stdio 方式接入，无需额外第三方插件，也不需要下载 Playwright 浏览器（直接使用本机已装的 Chrome/Edge）。
- 服务在本机运行、无遥测；只会访问你指定打开的网站，依赖安装时由 npm 访问软件源。

> 当前版本：**1.2.0**（见 [CHANGELOG](#更新记录)）。

---

## 功能一览（23 个工具）

| 分类 | 工具 | 作用 |
| --- | --- | --- |
| 诊断 | `ping` | 服务是否存活、版本、浏览器路径、会话数 |
| 诊断 | `browser_status` | 浏览器是否已连接、各会话当前 URL / 页面数 |
| 诊断 | `browser_config` | 返回当前生效的完整配置 |
| 诊断 | `browser_sessions` | 列出常驻会话 |
| 导航与读取 | `browser_open` | 打开 http/https URL（可指定 `waitUntil`） |
| 导航与读取 | `browser_text` | 读取页面可见文字（innerText） |
| 导航与读取 | `browser_html` | 读取页面 HTML |
| 导航与读取 | `browser_snapshot` | 列出可交互元素（链接/按钮/输入框…）及文本、属性，方便挑选 CSS 选择器 |
| 导航与读取 | `browser_links` | 列出页面上的链接（文本 + href） |
| 导航与读取 | `browser_search` | 在 Bing / Baidu / Google / DuckDuckGo 中搜索并返回结果页文本 |
| 交互 | `browser_click` | 按 CSS 选择器点击（支持 `nth`） |
| 交互 | `browser_fill` | 填写输入框/文本域，可选 `submit` 回车提交 |
| 交互 | `browser_select` | 选择 `<select>` 的选项 |
| 交互 | `browser_press` | 按键（如 `Enter`、`Escape`、`Control+A`） |
| 交互 | `browser_scroll` | 垂直滚动若干像素 |
| 交互 | `browser_wait` | 等待固定毫秒数，或等待选择器到达某状态 |
| 交互 | `browser_evaluate` | 在页面上下文执行 JS 表达式并返回结果（可用 `allowEvaluate:false` 关闭） |
| 截图与历史 | `browser_screenshot` | 保存 PNG 截图（可选整页 `fullPage`）并返回绝对路径 |
| 截图与历史 | `browser_back` / `browser_forward` / `browser_reload` | 后退 / 前进 / 刷新 |
| 会话 | `browser_save_state` | 立即把当前会话的 Cookie/storage 写入磁盘 |
| 会话 | `browser_close` | 关闭会话（关闭前自动保存状态） |

所有工具都接受可选参数 `session`（省略时用配置里的 `defaultSession`，默认 `default`）。

**典型用法**（由模型自动调用）：

1. `browser_search(query="...")` 或 `browser_open(url="https://...")` 打开页面；
2. `browser_text` / `browser_links` / `browser_snapshot` 读内容；
3. 需要翻页或登录时用 `browser_click` / `browser_fill` / `browser_press`，再读新页面；
4. 需要留证时 `browser_screenshot`；
5. Cookie 会自动保存；也可以随时 `browser_save_state` 或 `browser_close`。

---

## 工作原理

```
DSH 桌面端
  └─ bundle/cordis-browser-mcp/cordis.patch.yml   （!!js 表达式在加载时计算路径，无硬编码）
       └─ @deepseek-ai/dsh-mcp-client  (serverName: browser)
            └─ 以 stdio 启动:  <DSH 可执行文件>  server/src/index.js   (ELECTRON_RUN_AS_NODE=1)
                 └─ server/src/index.js  —— MCP 协议，注册 23 个工具
                      └─ playwright-core  →  本机 Chrome / Edge（headless，默认）
                           └─ 每个 session 一个 BrowserContext + Page
```

- **路径全部在加载时计算**：`cordis.patch.yml` 用 `createRequire(baseUrl).resolve('@local/dsh-browser-mcp/icon')` 定位 bundle 目录，再向上三级得到插件根目录，因此仓库放在任何路径（包括中文和空格路径）都能用；`command` 用 DSH 自己的可执行文件 + `ELECTRON_RUN_AS_NODE=1`，不需要单独找 node。
- **一个浏览器进程**由所有会话共享；每个会话一个独立 context（独立 Cookie）。
- **状态自动持久化**：页面动作之后 800ms 防抖保存；`browser_close`、服务关闭、stdin 结束（DSH 退出 / 插件重载）时都会保存。写入是"临时文件 + 原子改名"，损坏的状态文件会被重命名为 `.corrupt-<时间戳>` 并忽略。
- **服务生命周期**：DSH 结束 MCP 连接时会关闭子进程的 stdin；服务监听 `stdin end/close`、`transport close`、`SIGINT/SIGTERM/SIGHUP`，在 DSH 升级到强杀之前完成保存并关闭浏览器（实测 `client.close()` 约 0.1s 返回，无残留 Chrome 进程）。

### 仓库结构

```
dsh-browser-mcp/
├─ bundle/cordis-browser-mcp/     # DSH 插件包（安装入口）
│  ├─ cordis.patch.yml            # 插入 browser-mcp 行（mcp-client 配置）
│  ├─ package.json                # @local/dsh-browser-mcp，声明 engines.dsh
│  ├─ locale/zh.json, en.json     # 插件市场显示文案
│  ├─ docs/, icon.svg, README.md
├─ server/                        # 真正的 MCP 服务（bundle 的兄弟目录）
│  ├─ src/index.js                # 工具注册、启动/关闭
│  ├─ src/browser.js              # BrowserManager：会话、请求守卫、持久化
│  ├─ src/net-guard.js            # URL / 私网 / DNS 校验（纯 Node 内置模块）
│  ├─ src/config.js               # 配置加载与默认值
│  ├─ config.json                 # 用户配置（默认值即安全默认）
│  ├─ scripts/selfcheck.mjs       # 冒烟：列工具、ping、status
│  ├─ scripts/smoke.mjs           # 真浏览器冒烟 + 重启后 Cookie 仍在的回归验证
│  ├─ scripts/check-js-expr.mjs   # 校验 patch 里的 !!js 表达式
│  ├─ test/*.test.js              # 单元测试 + 请求守卫集成测试
│  └─ package.json, package-lock.json
├─ README.md, LICENSE (MIT), .gitignore
```

> `bundle/` 只是注册入口，真正的服务在旁边的 `server/`，**两者必须保持相对位置**。只拷贝 `bundle/` 目录是不能工作的。

---

## 安装（换一台电脑 / 从 GitHub 获取后）

### 环境要求

- 一台装有 **Chrome 或 Edge** 的电脑（已内置 Windows / macOS / Linux 的常见安装路径探测；找不到时在配置里填 `executablePath`）。
- **Node.js ≥ 20**（用于在 `server/` 里安装依赖；不需要全局装 Playwright）。
- **DeepSeek Harness 0.3.x**（bundle 的 `engines.dsh` 为 `^0.3.0-rc.3`；本插件在 0.3.0-rc.3 上开发测试）。
- 包管理器：npm（随 Node.js 安装；仓库只维护一份 `package-lock.json`）。

### 步骤

1. **获取代码**：`git clone https://github.com/sdf143/dsh-browser-mcp.git`（或下载 ZIP 解压到任意目录，路径可以含中文和空格）。

2. **安装服务端依赖**（只需一次，需要联网）：

   ```bash
   cd dsh-browser-mcp/server
   npm ci
   ```

   `npm ci` 会严格按照 `package-lock.json` 安装，适合新电脑和可复现构建。若你主动修改了依赖，用 `npm install` 更新依赖并提交新的 lockfile。仓库**不包含** `node_modules`：依赖目录可能包含指向原机器的绝对路径，不能直接拷到别的电脑，每台机器都要自己装一次。

3. **在 DSH 中安装 bundle**：让 DSH 的助手调用插件管理工具，`target` 指向本仓库里 `bundle/cordis-browser-mcp` 的**绝对路径**：

   ```
   plugin_manager install_bundle  target=<仓库路径>/bundle/cordis-browser-mcp
   ```

   DSH 会把它以 `link:` 方式写入当前 profile 并启用。也可以在 DSH 的插件界面里选择"从本地目录安装"。

4. **验证**：调用 `mcp__browser__ping`，应返回 `"status": "ok"` 且 `"version": "1.2.0"`。之后 `mcp__browser__open` 等工具即可使用。

   也可以在命令行验证（不经过 DSH）：

   ```bash
   cd server
   npm run selfcheck   # 列出 23 个工具，ping + status
   npm run smoke       # 真浏览器打开 example.com，验证截图与 Cookie 跨重启持久化（需要网络）
   ```

### 换一台电脑能直接用吗？

代码与 bundle 配置不包含机器专属路径，也没有把依赖或登录态打进仓库。换机器后按上面步骤重新 `npm ci` 和安装 bundle 即可。

**1.2.0 发布前实际验证（2026-12-17）**：

- Windows 上把整个项目全新复制到含中文和空格的另一个目录，执行正常的 `npm ci`（96 个包），`npm test` 12/12、`check-js-expr` 4/4、`selfcheck` 23 个工具、`smoke` 真实浏览器与 Cookie 跨重启全部通过；不依赖原项目目录或原 DSH profile。
- 用 DSH 自带的 `DSH NEXT.exe`（`ELECTRON_RUN_AS_NODE=1`，内嵌 Node v24.22.3）启动搬迁后的服务，`ping`、打开页面、读取正文、关闭会话均成功；命令行测试另用系统 Node v26.15.0 / npm 11.21.3。
- 浏览器探测逻辑已通过 Windows / macOS / Linux 路径候选的单元测试，但**没有在真实 macOS 或 Linux 主机上运行过**。如果在那些系统上找不到浏览器，请在 `server/config.json` 的 `executablePath` 填写实际可执行文件路径。

### 更新 / 卸载

- 更新：`git pull` 后在 `server/` 重新执行 `npm ci`；然后在 DSH 里把该 bundle 关闭再开启（或重启 DSH）以重新加载 patch 和新的服务端代码。
- 卸载：`plugin_manager remove_bundle target=@local/dsh-browser-mcp`（或插件界面里移除）。卸载不会删除仓库里的 `state/` 和 `output/`，需要的话手动删除。

---

## 配置（`server/config.json`）

配置在服务启动时读取；修改后需要重启服务（在 DSH 里关闭/开启 bundle，或重启 DSH）。也可以用环境变量 `BROWSER_MCP_CONFIG` 指向另一份配置文件。相对路径相对于 `server/` 目录解析。

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `executablePath` | `""` | 浏览器可执行文件路径；留空自动探测系统 Chrome/Edge |
| `headless` | `true` | 是否无头模式；想看着它操作可改 `false` |
| `userAgent` | `""` | 自定义 UA；留空用浏览器默认 |
| `viewport` | `{ "width": 1440, "height": 900 }` | 视口大小 |
| `navigationTimeoutMs` | `30000` | 导航超时 |
| `actionTimeoutMs` | `15000` | 单个动作/等待选择器的超时 |
| `maxTextChars` | `20000` | `browser_text`/`browser_html` 直接返回的最大字符数，超出部分写入文件并返回 `savedTo` |
| `maxListItems` | `60` | `browser_links` 默认最多返回条数 |
| `allowEvaluate` | `true` | 是否允许 `browser_evaluate`；设为 `false` 可彻底关闭任意 JS 执行 |
| `allowLocalNetwork` | `false` | 是否允许访问本机/局域网/内网地址（见"安全边界"） |
| `ignoreHTTPSErrors` | `false` | 是否忽略 HTTPS 证书错误（默认校验） |
| `allowedHosts` | `[]` | 白名单：非空时只允许这些域名及其子域（如 `["example.com"]`） |
| `blockedHosts` | `[]` | 黑名单：禁止这些域名及其子域（优先级高于白名单） |
| `outputDir` | `"output"` | 截图与超长文本落盘目录 |
| `stateDir` | `"state"` | Cookie/storage 状态目录 |
| `antiDetection` | `true` | 注入基础反自动化检测脚本 |
| `extraArgs` | `["--no-sandbox","--disable-blink-features=AutomationControlled"]` | 传给浏览器的额外参数；在 Linux 上如需 Chrome 沙箱可去掉 `--no-sandbox` |
| `defaultSession` | `"default"` | 未传 `session` 时使用的会话名 |

> 安全默认值：`allowLocalNetwork=false`、`ignoreHTTPSErrors=false`。把 `allowLocalNetwork` 改成 `true` 等于允许模型访问你电脑上的路由器后台、本地开发服务等，请只在明确需要时开启。

---

## 数据与隐私

这个插件会在本地产生两类**敏感数据**，仓库已通过 `.gitignore` 排除，请不要提交、也不要随手发给别人：

- `server/state/<session>.json`：该会话的 Cookie（含登录态）和 localStorage。**等同于账号凭据**。
- `server/output/`：截图 PNG 和超长页面的完整文本抓取（`capture-*.txt`），可能包含你浏览页面的内容。

仓库本身不包含任何用户数据、Cookie、个人路径或浏览器截图；所有运行时文件都是首次启动后才在本地生成的。发布前已确认这一点（详见 `git log` / 仓库文件列表）。

---

## 安全边界

- **只允许 http/https**：`browser_open` 以及页面内所有网络请求都会校验协议，`file:`、`javascript:`、`data:`、`ftp:`、`chrome:` 等一律拒绝。
- **默认禁止访问本机与内网**（`allowLocalNetwork=false` 时）：
  - 拦截 `localhost`、`*.localhost`、`*.local`、`*.internal` 等本地名字；
  - 拦截私有/环回/链路本地/保留 IP 字面量（IPv4：`0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.168/16`、`224/4`、`240/4` 等；IPv6：`::`、`::1`、`fc00::/7`、`fe80::/10`、`ff00::/8` 等，以及 `::ffff:127.0.0.1` 这类 IPv4 映射地址）；
  - 对域名做 DNS 解析，只要解析出的**任一**地址是私网地址就拒绝（基础 DNS rebinding 防护，解析结果缓存 60 秒）；解析失败的域名放行，由浏览器显示普通网络错误。
- **守卫覆盖页面发出的每一个请求**：不只是 `browser_open`。服务通过 Chrome DevTools Protocol 的 `Fetch` 域暂停每个请求（包括**重定向的下一跳**、图片/脚本/iframe 等子资源、`fetch`/XHR、表单提交）并按同一策略放行或中止。之所以不用 Playwright 的 `context.route()`，是因为实测它不会被重定向的下一跳触发。
- **`browser_evaluate` 的边界**：它在页面上下文执行任意 JS，可以读取/操作该页面（这是它被设计出来的目的）。它发起的网络请求仍然经过上面的守卫；但页面脚本本身能做的事（如读取页面内容、点击）它都能做。不需要时请设 `allowEvaluate:false`。
- **已知限制**：WebSocket / WebRTC 连接不经过 Fetch 域拦截；DNS 校验有 60 秒缓存；页面触发的下载文件不做内容扫描；这是给模型用的本地工具，请只在你信任的模型/会话中启用。

---

## 更新记录

### 1.2.0

**修复**

- **Cookie/登录态在 DSH 退出时丢失**（最关键）：原实现只监听 `SIGINT/SIGTERM`，而 DSH 关闭 MCP 连接时是先关 stdin、约 2 秒后才发信号强杀，Windows 上信号处理不可靠，导致状态从未落盘。现在监听 stdin 结束/关闭、transport 关闭以及各类信号，第一时间保存状态并退出；并且任何页面动作后 800ms 防抖自动保存，`browser_close` 也先保存。实测 `client.close()` 约 0.1 秒返回、服务进程已退出、无残留 Chrome、重启后 Cookie 仍在。
- **状态写入原子化**：临时文件 + 改名，避免写到一半损坏；损坏的状态文件会被隔离重命名而不是让后续启动全部报错。
- **URL 守卫覆盖重定向与子资源**：改用 CDP `Fetch` 域拦截每个请求（含重定向下一跳）。修复了原实现只在 `browser_open` 检查、点击/脚本跳转/重定向/子资源可绕过的问题。
- **私网判断补全**：新增 IPv6、IPv4 映射地址、保留段、`*.internal` 等；增加 DNS 解析校验（防 DNS rebinding）。
- **`ignoreHTTPSErrors` 不再恒为 true**：默认校验证书，需要时才在配置里开启。
- **截图文件名路径穿越**：只取文件名部分并清理非法字符，确保只能写入 `outputDir`。
- **`browser_wait` 的 `ms: 0`** 不再被当成 1000。
- **`browser_status` 返回实时 URL**（原实现是过期的 `lastUrl`）。
- **`browser_html` 超长时**与 `browser_text` 一样会把完整内容存文件并在返回值里给出 `savedTo`（原描述说保存但实际只截断）。
- **会话名含特殊字符时状态文件可能冲突**：现在会追加短哈希。
- **`npm run selfcheck` 脚本路径写错**（指向不存在的 `.js`）；`check-js-expr.mjs` 不再硬编码某台电脑的用户目录。

**改进**

- 版本号统一为 `1.2.0`：服务端 `package.json` 为唯一来源，`ping` 动态读取；bundle `package.json` 声明 `engines.dsh`。
- 新增 `server/src/net-guard.js`（纯 Node 内置模块）与自动化测试（当前共 12 个，`npm test`，含真实无头浏览器的请求守卫集成测试）。
- `npm run smoke` 现在会验证"硬关闭客户端 → 重启服务 → Cookie 仍在"的完整回归路径，并在结束后清理测试产生的状态/截图。
- 清理仓库中的个人内容：移除含个人路径的旧文档、含真实 Cookie 的状态文件与截图；重写本 README；新增 MIT LICENSE、`.gitignore`。

**首次公开发布前的整理**

- 依赖统一用 npm 锁定：提交 `server/package-lock.json`，移除 pnpm lockfile；每台机器 `npm ci` 重装依赖。
- 浏览器探测按平台生成候选，补全 macOS 用户级安装、Linux Edge stable / Snap / `/opt/google/chrome`；显式路径、自动探测和 Playwright 回退都只接受实际存在的文件，避免把未下载的默认路径当成可用浏览器。
- `check-js-expr.mjs` 改为在临时目录模拟 profile 安装，并核对解析结果确实是本仓库的启动文件、工作目录和配置；无需先污染本机 profile。
- 删除本地旧备份、测试登录态、个人记忆文件与重复的旧 ZIP；它们从未进入 Git 历史，也未上传。

---

## 开发与测试

```bash
cd server
npm ci                         # 按 lockfile 安装依赖
npm test                       # 12 个测试：URL 守卫 / 文件名与状态名 / 跨平台浏览器探测 / 请求守卫集成（需要本机有 Chrome/Edge，否则跳过）
npm run selfcheck              # 启动服务、列工具、ping、status
npm run smoke                  # 真浏览器 + 持久化回归（需要网络访问 example.com）
node scripts/check-js-expr.mjs # 用临时 profile 校验 cordis.patch.yml 的 !!js 表达式解析到本仓库真实文件
```

修改 `bundle/cordis-browser-mcp/cordis.patch.yml` 或 `server/` 代码后，在 DSH 里把 bundle 关闭再开启（或重启 DSH）即可加载新版本；用 `mcp__browser__ping` 的 `version` 字段确认生效。

### 已知限制 / 可以继续做的方向

- `browser_snapshot` 目前是 DOM 交互元素清单 + 文本/属性，还不是带稳定引用的无障碍树（需要自己写 CSS 选择器）。
- 每个 session 只有一个页面，暂不支持多标签页管理。
- 使用的是全新的 headless 浏览器上下文 + 持久化 storageState，不能直接接管用户已登录的日常浏览器配置。
- 暂无下载管理、PDF 导出、网络请求录制等功能。

---

## License

[MIT](LICENSE)

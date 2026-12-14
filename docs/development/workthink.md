# workthink 开发指南

## 当前工程

产品名使用小写 `workthink`。仓库名为 `enterprise-agent-platform`。员工在 DSH 原生 Web 会话中工作，侧栏、搜索、附件、文件与审批仍由上游提供。此版本完成本机安装、界面适配和验证，企业管理服务与容器调度仍属于后续工作。

```text
enterprise-agent-platform/
├── package.json                     npm workspaces 与统一命令
├── package-lock.json                固定运行时和测试依赖
├── dsh/
│   ├── package.json                 DSH 与办公插件版本
│   ├── branding/                    登录页介绍和网页图标
│   ├── patches/                     DOCX 打开规则、交互兼容代码与上游校验值
│   ├── profiles/employee/           Web 模板与可选显示配置
│   └── scripts/                     初始化、检查、品牌适配、启动
├── plugins/office-ui/               品牌扩展位、办公草稿与可选的原生编辑器
├── tests/
│   ├── unit/                        配置、版本与安装回归
│   └── e2e/                         浏览器端到端回归
└── docs/development/                维护和依赖说明
```

当前工程采用单套 npm 工作区和锁文件。用 `npm ci` 安装所有模块，避免在独立 profile 中再次安装 DSH。DSH 自身使用的 Web profile 仍按上游清单格式加载。升级 npm 依赖后需重新运行 `npm run setup`。

### 规划中的目录

以下目录在对应模块开始实施时创建。当前可运行的范围见上方目录树。

| 计划路径 | 责任范围 |
|---|---|
| `apps/platform/`、`apps/admin/` | 企业身份、员工入口、管理后台、任务与审计 |
| `apps/scheduler/` | 按员工启动、恢复和回收独立运行环境 |
| `skills/data-analysis/`、`skills/data-processing/`、`skills/documents/` | 可复用的分析、清洗和撰写步骤及验收样例 |
| `workers/office-python/` | 资源受限的计算和文件处理任务 |
| `mcp/` | 按身份授权的企业数据连接器 |
| `infra/`、`config/` | 部署定义、策略和不含密钥的示例配置 |

## 运行与配置

| 操作 | 命令 | 检查内容 |
|---|---|---|
| 锁定依赖安装 | `npm ci` | 按锁文件安装在项目的 `node_modules/` |
| 初始化或升级 | `npm run setup` | 校验组件版本和上游文件，应用界面与 DOCX 变更，初始化指定目录 |
| 运行前检查 | `npm run doctor` | 只读校验组件来源、品牌、登录、会话插件、侧栏及实际监听配置 |
| 运行 | `npm start` | 先检查，再于 `127.0.0.1` 启动，默认 3080 |
| 基础回归 | `npm test` | 使用临时目录测试配置和安装逻辑 |
| 浏览器回归 | `npm run test:e2e` | 使用本机浏览器、隔离环境及临时回环端口 |

默认使用独立的 `~/.workthink`，不继承当前终端中的 `DSH_HOME`。该目录含个人账号、会话、偏好和文件，应按运行数据保护。初始化只在缺少文件时写入，不覆盖已有的用户配置。自定义目录时，安装后检查和启动要使用相同的 `WORKTHINK_HOME`。

```powershell
$env:WORKTHINK_HOME = Join-Path $HOME '.workthink-dev'
$env:WORKTHINK_EXISTING_WEB = '0'
$env:WORKTHINK_PORT = '3081'
npm run setup
npm run doctor
npm start
```

### 两种显示模式

`employee` 在原生插件加载后叠加两份显示配置。默认收起技术步骤，简化侧栏和插件入口，保留原生任务交互与输出文件。`developer` 跳过这两份配置，继续加载 workthink 品牌和办公示例。切换模式需重启，影响该实例所有账号。管理员和普通账号各自仍受登录插件的角色规则限制。

DSH 会整段替换同一条目的 `config`。启动器先读取原有偏好，合并员工模式管理的字段和 `tabsEnabled` 中的指定标签。仅当其他偏好需要保留时，在运行目录生成 `workthink-display.generated.yml`。它只含显示配置，属于本地运行数据，重启时可重新生成。个性化设置应改在原偏好中。

模式控制显示偏好。部分设置需要客户端读取宿主设置，普通账号的可见效果要通过真实浏览器确认。用户隐藏了某项入口后，服务端仍需独立校验所有相关操作。文件读写、命令执行、模型凭据与用户数据隔离不能由显示配置保证。

### 兼容已有 Web 数据

仅适用于已有且受信的本地 Web 安装。先检查原组件与[版本表](dependencies.md)，备份原始启动脚本、应用目录和整份运行数据。**不要让两个 DSH 进程同时写入同一个数据目录。**

兼容模式需要已有 `profiles/web/package.json` 按顺序列出以下五个 bundle。

1. `@deepseek-ai/dsh-base`
2. `@deepseek-ai/dsh-web-app`
3. `@islibaodong/dsh-login`
4. `dsh-better-sidebar`
5. `dsh-sidebar-superdoc-docx`

准备新工程时，先用独立目录执行快速开始和测试。`doctor` 可在原服务运行时执行，它通过 DSH 的配置合并函数在内存中检查各层，不调用会重写原启动文件的配置导出命令。兼容模式只支持默认本地账号存储，检查程序只确认有可用的管理员记录，不输出账号信息。缺少记录、安装版本不符、管理员记录不可用或监听目标不匹配时，启动会停止。

以下是 Windows 默认位置示例。先执行检查，保存编辑中的文件，停止原服务后再运行最后一行。启动会检测端口占用，另选端口也不能共用同一份数据。

```powershell
$env:WORKTHINK_HOME = Join-Path $HOME '.dsh'
$env:WORKTHINK_EXISTING_WEB = '1'
$env:WORKTHINK_MODE = 'employee'
$env:WORKTHINK_PORT = '3080'
npm run doctor
# 先停止原服务
npm start
```

此模式以 `--patch` 追加公司品牌插件，不向原有 bundle 列表写入新项，不重建账号。启动入口通过 DSH 的 `runProfile` 将安装源指向工作区的 `dsh/package.json`，确保项目外的数据目录也能加载办公插件。

兼容模式首次启动会在同一个数据目录的 `profiles/workthink-web/` 中创建轻量的运行清单。这样原 `profiles/web/node_modules/` 中的同名插件不会优先于发布版加载。原版插件留在原处，个人设置仍指向原来的 `profiles/web/cordis.patch.yml`，账号和会话沿用原数据目录。设置编辑器读取和写入同一份个人设置，同时保留主目录偏好层。不要在 `workthink-web` 中安装其他插件。

登录界面应直接要求输入原有账号。如果出现初始化页，停止服务并核对路径和备份。回退时停止 workthink 进程，使用原启动脚本和原版本运行环境。回退程序与恢复数据分开进行，保留切换后新增的业务数据。

## 品牌与兼容补丁

- 通过 `ui-sidebar-browser` 启用 DSH 内置的网页标签。员工配置将 `ui-chat.linkOpening` 设为 `sidebar`。网页在客户端内嵌框架中打开，沿用上游默认沙箱。切回标签时可能重新加载网页，页内表单和滚动位置可能丢失。需登录或限制嵌入的页面可转到系统浏览器访问。
- `plugins/office-ui/cordis.patch.yml` 关闭原品牌插件，使用官方 `sidebar.brand.mark`、`sidebar.brand.name` 和 `conversation.hero.brand.mark` 插槽。空白会话的 `conversation.input.dock` 提供三个办公示例。输入框已有文字时不展示建议。点击只插入草稿，用户可撤销或继续修改。
- 网页标题、登录模板、首次使用提示和 PWA 资源有部分内容由上游构建时写入。`dsh/scripts/branding.mjs` 只处理当前安装目录中已核对的文件。保留原有登录表单、接口和模型提供商名称。
- `dsh/patches/dsh-better-sidebar-0.34.1-docx.patch` 让同一会话的文件树和交付卡以相同地址打开 Office 文档。默认 SuperDoc 接管 DOCX。启用[原生编辑试用](office-editor.md)后，`workthink:office` 优先处理 DOCX、XLSX 和 PPTX。保存会写回当前文件，正式文件须独立备份。
- 如需只读预览，在 Better Sidebar 的 `viewersEnabled` 中将 `superdoc:docx` 设为 `false`，重启后从文件树打开文档即可。需保留 SuperDoc 插件本身以满足此发布版本的组件检查。
- [提问与审批](../../dsh/patches/office-interactions.mjs) 兼容代码随 `dsh-login` 安装，在两种界面模式均生效。只处理 DSH 的提问和审批，按登录插件记录的会话归属投递并核对答复。未登记归属的旧会话不分配给普通员工。DSH 网关文件只校验原始哈希，登录表单及密码验证沿用上游。升级前需复核这两类事件、会话归属、网关接口和插件卸载行为。
- `dsh/patches/upstream.json` 保存原文件 SHA-256。任何未识别的文件内容都会中止准备。清洁安装后依次运行 `npm run setup` 两次，第二次应报告更新数为 0。

## 升级与验收

1. 在独立开发目录调整版本，重新生成锁文件。审查上游变更和第三方组件授权，逐项核对依赖，不直接沿用旧补丁的行号。
2. 确认既有兼容改动仍有必要，再更新定位条件、原件哈希和对应测试。未知文件不能靠跳过校验直接启用。
3. 从空目录安装，执行两次初始化、配置检查、单元测试和浏览器测试。核对桌面、深色和窄屏界面。检查管理员和普通账号登录、草稿可撤销、Word 保存、切换后原账号与文档可恢复。
4. 浏览器回归使用随机测试账号和本地生成的示例文件。[离线回复适配器](../../tests/e2e/local-reply.mjs) 只装入临时环境。它登记生成的样例文件，模拟提问、无副作用的审批请求和可停止的回复。测试覆盖 CSV 附件保留、聊天链接在侧栏打开、Word 未保存时切换标签、保存重开、原生只读预览、两个普通账号各自答题、拒绝审批、中断后继续对话，以及登录与历史恢复。这里没有验证模型生成质量、企业身份系统、全面的跨用户数据隔离或生产吞吐。
5. 保留上一发布目录和启动参数，明确回退路径。正式多人试点前要再次验证跨账号的实时消息、文件归属、工具权限与受控执行环境。

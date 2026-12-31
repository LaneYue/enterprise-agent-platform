# workthink 开发指南

## 行动总纲

1. **尽可能释放 Agent 的自主执行能力。**
2. **充分发挥 DSH 的 Coding Agent 能力，将编程能力转化为普通员工的办公生产力。**

从员工所需的成果倒推，先看哪些手工步骤可以交给 Agent。遇到现有工具无法直接处理的任务，再检查 DSH 能否自主编程、核对结果并交付成果。系统职责和部署边界见[系统架构](architecture.md)。

| 场景 | 设计要求 |
|---|---|
| 目标明确、操作已获授权 | Agent 自主选择工具、编写和运行代码、处理可恢复的错误、核对结果并交付。员工可以查看进度、补充要求或停止任务。 |
| 收到多份表头和日期格式各异的工作簿 | DSH 按需编写脚本，统一字段和日期格式，核对合并前后的行数与金额，交付可编辑的工作簿和异常明细。员工无需手工改表或运行代码。 |
| 业务口径影响结果 | 先查已有指令、材料和适用规则。仍需员工决定时，说明选项和影响，只暂停依赖该决定的步骤。 |
| 操作需要确认 | 说明涉及的文件、对象和后果。确认后从原进度继续，避免重复询问或重复写入。 |
| 操作超出授权 | 服务端阻止越权操作。Agent 继续完成其余可行工作，交代已完成的部分、缺少的权限和可选方案。 |

**用销售月报验收。** 员工选好源表和模板，要求按既定口径生成月报。预期 Agent 自行检查列名、清洗副本、计算、制图、核对总额，交付可下载的报表和 Word 报告。口径明确时，员工全程无需选择 Python 库或逐步批准脚本。若退款归属月份没有明确规则，Agent 只需就这一业务选择提问，得到答案后继续。若员工仅要求生成报告，交付到个人工作区即可，外发另需授权。

## 开发进度与验收入口

第四阶段已完成管理后台和个人工作区整合。先查[收尾记录](status.md)，确认功能基线、部署差异及未关闭的 Issue。按[后续计划](status.md#后续开发计划)选择任务，对照下面的模块入口和[回归清单](phase-4.md#回归命令)核对改动。

- 修改模型链路时，区分授权拒绝、供应商传输、下游关闭与 Token 结算。用合成流分别验证完整结束、异常结束和下游受阻，保留 DSH 原生重试与停止机制。
- 修改报表或交付时，分别核对计算口径、屏幕与打印版式、批次归属和历史下载。复杂双附件任务按需专项验收，日常优先运行合成用例。
- 修改调度与恢复时，分开验证网关、调度器、管理站点和中继。核对工作区归属、任务执行次数及交付次数，不能只检查入口是否可访问。

## 当前工程

网页可见产品名统一使用 `WorkThink`（命令、环境变量、容器与目录等技术标识仍使用小写 `workthink`）。仓库名为 `enterprise-agent-platform`。员工在 DSH 原生 Web 会话中工作，侧栏、搜索、附件、文件与审批仍由上游提供。[统一入口](platform.md) 在本机 3090 提供员工账号、自动创建与唤醒、HTTP 和 WebSocket 转发。管理后台使用独立管理员账号，默认监听本机 3080，可另行启用[内网 HTTPS](platform.md#管理端内网-https)。3091 仅供容器内部通信。共享版已废弃。

```text
enterprise-agent-platform/
├── AGENTS.md                        贡献者和开发 Agent 的设计与验收指引
├── package.json                     npm workspaces 与统一命令
├── package-lock.json                固定运行时和测试依赖
├── apps/
│   ├── admin/                       管理站点、账号与组、模型、授权、报表与备份设置
│   ├── platform/                    统一登录、会话、工作区元数据、授权视图与网关
│   └── scheduler/                   本机运维、个人容器生命周期、模型中继和备份恢复
├── dsh/
│   ├── package.json                 DSH 与办公插件版本
│   ├── branding/                    登录页介绍和网页图标
│   ├── patches/                     DOCX 打开规则、交互兼容代码与上游校验值
│   ├── profiles/employee/           Web 模板与可选显示配置
│   └── scripts/                     初始化、检查、品牌适配、启动
├── plugins/
│   ├── office-ui/                   兼容已有配置的静态 bundle 和独立预设层
│   ├── workbench/                   品牌、工作台、账号入口与对话草稿
│   ├── office-editor/               可选的 Office 编辑器、选区工具与版本恢复
│   ├── models/                      模型目录与请求授权检查
│   ├── skills/                      技能包管理、技能发现与共享目录服务
│   ├── enterprise-tools/            企业只读 MCP 工具与数据表
│   ├── delivery/                    成果交付、快照、任务与工作区状态上报
│   └── shared/                      会话目录校验与容器内部请求
├── skills/                          内置办公技能、技能包解包与校验、报表口径和公共 Python 工具
├── mcp/                             私有 MCP 网关、企业只读服务和本地表格快照
├── templates/reports/               可校验的公司报表模板参数
├── infra/docker/                    网关、数据库、个人镜像、权限预设及 Compose
├── tests/
│   ├── unit/                        配置、版本与安装回归
│   ├── platform/                    账号、路由、容器归属与交付记录校验
│   ├── business/                    清洗、合并、月报、失败恢复与核算回归
│   ├── office/                      原生编辑、选区和版本恢复
│   └── e2e/                         浏览器端到端回归
└── docs/development/                架构、阶段验收、运维与依赖说明
```

当前工程采用单套 npm 工作区和锁文件。用 `npm ci` 安装所有模块，避免在独立 profile 中再次安装 DSH。DSH 自身使用的 Web profile 仍按上游清单格式加载。本机 Node.js 模式升级 npm 依赖后需重新运行 `npm run setup`，容器模式按[升级手册](platform.md#停机备份与升级)构建和切换镜像。办公技能、模板、个人版本与发布流程见[第三阶段开发与验收](phase-3.md)。多供应商、分组授权、审计和恢复见[第四阶段管理后台](phase-4.md)。

### 如何选择扩展位置

当前源码把工作区功能分为[七个独立包](architecture.md#当前插件架构)。员工配置沿用 `@workthink/office-ui` 这个 bundle 名称，由[静态清单](../../plugins/office-ui/cordis.patch.yml)注册各包的 DSH 入口。改动前核对[插件加载与单项回退](architecture.md#插件加载与单项回退)。已部署环境以实际运行的镜像和配置为准。

| 开发需求 | 首先查看 | 需要保留的边界 |
|---|---|---|
| 应用分发、在线更新和撤回 | [管理端](../../apps/admin/src/apps.mjs)、[分发接口](../../apps/platform/src/apps.mjs)、[员工插件](../../plugins/apps/index.js) | 分发范围与个人登录独立。复用原生应用页，保留员工自行安装的连接器。 |
| 简化员工页面、增加办公入口 | [员工显示配置](../../dsh/profiles/employee/patches/office-native.yml)、[工作台界面](../../plugins/workbench/client.js) | 优先使用 DSH 插槽，保留草稿、附件、浏览器、提问和停止操作。收起技术入口不改变 Agent 的工具权限。 |
| 修改文档编辑与选区改写 | [Office 编辑入口](../../plugins/office-editor/index.js)、[侧栏与对话](../../plugins/office-editor/client.js)、[编辑指南](office-editor.md) | 保留会话归属和写入前的权限检查，复测草稿、文件冲突和关闭原生编辑后的回退。 |
| 增加报表、清洗口径或团队方法 | [内置目录](../../skills/catalog.json)、[办公工具](../../skills/common/workthink_office)、[团队发布](../../apps/admin/src/publications.mjs)、[企业技能库](../../apps/admin/src/enterprise.mjs) | 分清镜像内置、平台单文件版本、按范围授权的企业包和个人卷中的原生技能包。发布方法不授予数据权限。 |
| 改进个人技能复用 | [技能库](../../apps/platform/web/skills.js)、[个人包管理](../../plugins/skills/packages.js)、[校验规则](../../skills/package.mjs) | 只在技能库内保留「创建技能」按钮，允许 Agent 从普通对话自主创建。导入和预览不运行脚本。 |
| 接入模型和核对用量 | [模型插件](../../plugins/models/index.js)、[模型中继](../../apps/scheduler/src/model-relay.mjs)、[Token 统计](../../apps/scheduler/src/usage.mjs)、[断流诊断](../../apps/scheduler/src/relay-diagnostics.mjs)、[管理接口](../../apps/admin/src/server.mjs) | 核对授权范围、请求去向和 Token 归属，供应商长期密钥留在服务端。 |
| 分发企业数据和工具 | [用户组与授权](../../apps/admin/src/groups.mjs)、[MCP 目录](../../mcp/gateway/catalog.mjs)、[目录发现](../../plugins/skills/discovery.js)、[企业工具插件](../../plugins/enterprise-tools/data.js) | 在发现和实际调用时分别核对身份、资源版本及有效授权，复测撤权和多来源授权。 |
| 修改工作区生命周期 | [宿主调度器](../../apps/scheduler/src/worker.mjs)、[容器模板](../../apps/scheduler/src/docker.mjs) | 操作 Docker 的能力留在宿主。工作区启动可排队，员工脚本由所在实例直接执行。 |
| 修改交付与下载 | [交付检查](../../plugins/delivery/delivery.js)、[归档与状态上报](../../plugins/delivery/runtime.js)、[文件服务](../../apps/platform/src/files.mjs) | 检查整批快照、跨账号隔离和历史版本，下载后重开核对文件。 |

企业身份、生产系统接入和写操作见[目标架构](architecture.md#目标架构)。优先扩展现有模块，目录树只列出当前仓库中的代码。

## 个人 Docker 环境

**方案 A 让每位员工的 DSH 与计算工具在同一容器中工作。** 收起员工界面的终端入口后，Agent 仍可直接用原生 Bash 完成安装、运行和调试。默认流程不依赖 `office.run`、任务提交接口、包名白名单或第二个计算容器。多用户版的调度器负责个人实例的生命周期和资源。下面的单人 Compose 方式独立运行。

### 使用方式

从仓库根目录执行。以下命令适用于 PowerShell 和 Docker Desktop 的 Linux 容器。构建需访问 Docker Hub、Debian、npm 和 PyPI。

```powershell
$env:WORKTHINK_PERSON = 'demo-001'
$env:WORKTHINK_HTTP_PORT = '3081'
docker compose -f infra/docker/compose.yaml up --build -d --wait
docker compose -f infra/docker/compose.yaml port workthink 3080
```

访问显示的本机地址，首次进入时设置该实例的管理员。请只在本人受信的机器上完成初始化。测试第二个人时换用 `demo-002` 和 `3082`。不指定 `WORKTHINK_HTTP_PORT` 时自动分配回环端口，重建后请再次查询。此环境与本机 Node 版的账号、模型设置和文件相互独立。

使用稳定、唯一的小写员工 ID 作为 `WORKTHINK_PERSON`。它用于命名 Compose 项目、容器和卷，不能用作登录凭证。保留同一组环境变量，`docker compose -f infra/docker/compose.yaml stop` 停止服务，`up -d --wait` 恢复。更新镜像前保存文件并备份个人卷。普通 `down` 保留命名卷，附带 `--volumes` 会删除个人数据。

### 执行与持久化

| 范围 | 行为 |
|---|---|
| [个人入口](../../infra/docker/personal.mjs) | 仅供 Linux 容器使用。DSH 绑定容器内部 IPv4，[Compose](../../infra/docker/compose.yaml) 只向宿主 `127.0.0.1` 发布端口。 |
| [个人权限预设](../../infra/docker/personal-presets.yml) | 单人版默认在容器用户的权限内完整访问文件、执行命令。多用户平台的[托管员工预设](../../dsh/scripts/managed-presets.mjs)默认使用「工作区内修改」，员工可以在通用设置中修改新会话默认权限。已有会话保留其选择。 |
| `/home/workthink` | 每人独立的持久卷，包括 `.workthink` 中的会话和文件、`.venv` 中的 Python 依赖、`.local` 中的 CLI 和 npm 全局包。 |
| [个人镜像](../../infra/docker/personal.Dockerfile) | 使用普通 Linux 用户。默认 `python` 与 `pip` 指向个人虚拟环境。可直接 `pipx install`、`npm install -g` 或为项目另建 `venv`。系统级库随镜像维护。 |

托管员工在「工作区内修改」下可以直接写入当前会话目录、临时目录和[指定的个人工具目录](../../dsh/scripts/managed-sandbox.mjs)。额外目录包括 `$DSH_HOME/skills`、`~/.venv`、`~/.local/bin`、`~/.local/lib/node_modules`、pipx 的数据、状态及手册目录和 `~/.config/matplotlib`。这些权限支持在对话中创建个人技能、安装依赖和绘图。Bash 中 pip、npm 和 XDG 缓存写入 `/tmp/workthink-cache`，无需保留到下次唤醒。

启动时只为真实目录授权，路径上存在符号链接等异常时跳过该项。这些额外目录不包含整个主目录或 DSH 配置目录，在「仅可查看」模式下均不额外授权。交付文件应放在当前工作区内。跨目录写入受 DSH 原生审批约束，定时任务应避免依赖现场审批。部署前按[平台手册](platform.md#从空目录启动)验证 Shell 沙箱。

个人镜像提供 `file`、`zip`、`unzip`、Fontconfig 和 Poppler 命令。内置 Noto CJK、文泉驿微米黑、文鼎楷体和明体、Liberation、Carlito、Caladea、DejaVu、Noto 和 OpenSymbol。原字体缺失时，Fontconfig 将宋体、楷体、仿宋等映射到 Noto Serif CJK SC，黑体、微软雅黑、等线等映射到 Noto Sans CJK SC，Aptos 和 Segoe UI 映射到 Carlito。替代字体可能改变字宽，特殊符号和分页仍需在目标阅读器核对。

DSH 预览文档和导出 PDF 时通过 [Office Kit 个人预设](../../infra/docker/personal-presets.yml) 应用字体替代规则。独立调用 LibreOffice Kit 的 SDK 或命令行不会读取该预设。`fontFallbacks` 会整体替换上游配置，升级时须核对新版默认组，并在个人容器测试中检查 PDF 的实际字体。

默认个人 Python 通过 `workthink-office.pth` 读取镜像中的 Office 处理库、pandas、PyMuPDF、pdfplumber 和 pypdf。个人环境已安装的版本优先。启动时不联网装包，也不覆盖已有的路径文件。旧卷中若缺少匹配的 `site-packages` 或该目录不可写，会跳过路径注入并继续启动，此时默认库可能不完整。

默认 Python 可通过 pandas 配合 xlrd、pyxlsb 读取 `.xls` 和 `.xlsb` 工作簿。内置报表工具的输入格式不变。Matplotlib 使用 `sans-serif`（默认 DejaVu Sans），中文缺字时回退到文泉驿微米黑。员工可单独设置 `font.sans-serif` 更换首选字体，也可用 ReportLab 把图表写入 PDF。

Linux 托管工作区的前台 Bash 命令返回非零退出码时，Agent 还会收到带调用标识和退出码的 `workthink-bash-exit` 提示。工具原始输出和 DSH 的执行状态保留。无匹配的检索也可能返回非零，应结合任务判断。管道只返回最终状态，需检查上游失败时使用 `set -o pipefail`。

Agent 可以按需使用表格命令行工具，并为不同项目保留不同版本的依赖。

```sh
python -m pip install openpyxl
pipx install tabulate
python -m venv .venv-report
.venv-report/bin/python -m pip install pandas
```

同一容器内的脚本和第三方包能接触该员工有权读取的资料，包括个人运行状态。每个容器只供一位员工使用。不要挂载共享 Web 数据、宿主主目录、Docker 控制接口或企业长期密钥。外部系统按员工实际授权访问。切换 Python 主次版本或平台架构时，应在备份副本中验证依赖，必要时根据依赖清单重建虚拟环境。

### 验收方式

先构建个人镜像并在宿主仓库执行 `npm ci`，再用本机 Chrome 执行 `npm run test:personal`。测试使用两个随机命名的 Compose 项目和临时卷。本地模拟模型驱动真实 DSH Bash，在普通员工会话中安装离线 Python 示例包、导入模块、调用 CLI 并写入结果。测试检查另一个容器没有收到这些文件或依赖，再分别核对两人使用的同名包版本。重建原容器后重新登录，检查工具和结果仍可用。结束时只清理本次测试的两个项目和卷。

这项测试不验证真实模型选包质量、统一入口、生产网络隔离或企业应用授权。请勿将个人权限预设复制到原共享 Web 实例。

## 本机 Node.js 运行与配置

| 操作 | 命令 | 检查内容 |
|---|---|---|
| 锁定依赖安装 | `npm ci` | 按锁文件安装在项目的 `node_modules/` |
| 初始化或升级 | `npm run setup` | 校验组件版本和上游文件，应用界面与 DOCX 变更，初始化指定目录 |
| 运行前检查 | `npm run doctor` | 只读校验组件来源、品牌、登录、会话插件、侧栏及实际监听配置 |
| 运行 | `npm start` | 先检查，再于 `127.0.0.1` 启动，默认 3080 |
| 基础回归 | `npm test` | 使用临时目录测试配置和安装逻辑 |
| 浏览器回归 | `npm run test:e2e` | 使用本机浏览器、隔离环境及临时回环端口 |

旧共享版仅供迁移排查，必须避开管理端 `3080`。下例在独立目录和另一空闲端口临时验证，验证后按 `Ctrl+C` 停止。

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

`employee` 在原生插件加载后叠加两份显示配置。默认收起技术步骤，简化侧栏和插件入口，保留原生任务交互与输出文件。`developer` 跳过这两份配置，继续加载 workthink 品牌与浮岛视觉壳层。切换模式需重启，影响该实例所有账号。管理员和普通账号各自仍受登录插件的角色规则限制。

DSH 会整段替换同一条目的 `config`。启动器先读取原有偏好，合并员工模式管理的字段和 `tabsEnabled` 中的指定标签。仅当其他偏好需要保留时，在运行目录生成 `workthink-display.generated.yml`。它只含显示配置，属于本地运行数据，重启时可重新生成。个性化设置应改在原偏好中。

模式控制显示偏好。部分设置需要客户端读取宿主设置，普通账号的可见效果要通过真实浏览器确认。用户隐藏了某项入口后，服务端仍需独立校验所有相关操作。文件读写、命令执行、模型凭据与用户数据隔离不能由显示配置保证。

### 兼容已有 Web 数据

仅适用于已有且受信的本地 Web 安装。先检查原组件与[版本表](dependencies.md)，备份原始启动脚本、应用目录和整份运行数据。**不要让两个 DSH 进程同时写入同一个数据目录。**

兼容模式需要已有 `profiles/web/package.json` 按顺序列出以下四个 bundle。

1. `@deepseek-ai/dsh-base`
2. `@deepseek-ai/dsh-web-app`
3. `@islibaodong/dsh-login`
4. `dsh-better-sidebar`

旧卷中紧随 `dsh-better-sidebar` 的旧版 Word 插件条目可以保留，启动时只兼容该位置上的旧条目，不再加载对应插件。原清单留在卷内以便旧镜像回退，个人应用的选择也会保留。

准备新工程时，先用独立目录执行快速开始和测试。`doctor` 可在原服务运行时执行，它通过 DSH 的配置合并函数在内存中检查各层，不调用会重写原启动文件的配置导出命令。兼容模式只支持默认本地账号存储，检查程序只确认有可用的管理员记录，不输出账号信息。缺少记录、安装版本不符、管理员记录不可用或监听目标不匹配时，启动会停止。

以下是 Windows 默认位置示例。先执行检查，保存编辑中的文件，停止原服务后再运行最后一行。启动会检测端口占用，另选端口也不能共用同一份数据。

```powershell
$env:WORKTHINK_HOME = Join-Path $HOME '.dsh'
$env:WORKTHINK_EXISTING_WEB = '1'
$env:WORKTHINK_MODE = 'employee'
$env:WORKTHINK_PORT = '3088'
npm run doctor
# 先停止原服务
npm start
```

此模式以 `--patch` 追加[工作区插件清单](../../plugins/office-ui/cordis.patch.yml)，不向原有 bundle 列表写入新项，不重建账号。启动入口通过 DSH 的 `runProfile` 将安装源指向工作区的 `dsh/package.json`，确保项目外的数据目录也能加载办公插件。

兼容模式首次启动会在同一个数据目录的 `profiles/workthink-web/` 中创建轻量的运行清单。这样原 `profiles/web/node_modules/` 中的同名插件不会优先于发布版加载。原版插件留在原处，个人设置仍指向原来的 `profiles/web/cordis.patch.yml`，账号和会话沿用原数据目录。设置编辑器读取和写入同一份个人设置，同时保留主目录偏好层。不要在 `workthink-web` 中安装其他插件。

登录界面应直接要求输入原有账号。如果出现初始化页，停止服务并核对路径和备份。回退时停止 workthink 进程，使用原启动脚本和原版本运行环境。回退程序与恢复数据分开进行，保留切换后新增的业务数据。

## 品牌与兼容补丁

- 通过 `ui-sidebar-browser` 启用 DSH 内置的网页标签。员工配置将 `ui-chat.linkOpening` 设为 `sidebar`。网页在客户端内嵌框架中打开，沿用上游默认沙箱。切回标签时可能重新加载网页，页内表单和滚动位置可能丢失。需登录或限制嵌入的页面可转到系统浏览器访问。
- `plugins/office-ui/cordis.patch.yml` 关闭原品牌插件。[工作台插件](../../plugins/workbench/client.js)使用官方 `sidebar.brand.mark`、`sidebar.brand.name` 和 `conversation.hero.brand.mark` 插槽。语义标注器与 `workthink-shell.css` 提供极窄左侧图标导航轨、浮岛分栏、悬浮磨砂玻璃底栏和纯灰阶层级，不依赖上游 CSS Module 哈希类名。`conversation.input.dock` 仅挂载隐藏的 `ComposerBridge` 以供 3090 技能库向当前对话插入技能命令，不在空白页渲染办公示例按钮。
- 网页标题、登录模板、首次使用提示和 PWA 资源有部分内容由上游构建时写入。`dsh/scripts/branding.mjs` 只处理当前安装目录中已核对的文件。保留原有登录表单、接口和模型提供商名称。
- `dsh/patches/dsh-better-sidebar-0.34.1-docx.patch` 让同一会话的文件树和交付卡以相同地址打开 Office 文档。3090 的 `workthink:office` 为 DOCX、XLSX 提供 BetterOffice 侧栏，为 PPTX 保留原有编辑器。仅启用预览时由 DSH 接管。升级 Better Sidebar 后核对补丁摘要，复测从两个入口打开同一文件是否共用标签，回退时沿用之前的兼容镜像。
- 如需关闭编辑插件，在调度器设置 `WORKTHINK_OFFICE_EDITOR=preview` 后按[编辑指南](office-editor.md)升级。仅将 Better Sidebar 的 `viewersEnabled` 中的 `workthink:office` 设为 `false` 只会隐藏入口，写权限仍由服务端策略决定。
- [提问与审批](../../dsh/patches/office-interactions.mjs) 兼容代码随 `dsh-login` 安装，在两种界面模式均生效。只处理 DSH 的提问和审批，按登录插件记录的会话归属投递并核对答复。未登记归属的旧会话不分配给普通员工。DSH 网关文件只校验原始哈希，登录表单及密码验证沿用上游。升级前需复核这两类事件、会话归属、网关接口和插件卸载行为。
- `dsh/patches/upstream.json` 保存原文件 SHA-256。任何未识别的文件内容都会中止准备。清洁安装后依次运行 `npm run setup` 两次，第二次应报告更新数为 0。

### 托管模型与设置兼容性

[模型能力分支](https://github.com/LaneYue/enterprise-agent-platform/issues/27) 以 DSH `0.3.0-rc.1`、pi-ai `1.10.0` 和 dsh-login `0.3.26` 为验证基线。[配置说明和验证命令](phase-4.md#选择模型能力与生成参数)适用于配套个人镜像与调度器。共享版沿用原有权限和服务入口。

- [模型兼容补丁](../../dsh/patches/managed-models.mjs)在托管环境中为注册的模型补充独立的默认推理等级和选填的生成参数。使用 DSH 请求级温度与 pi-ai 提供的采样、载荷扩展点。只传递对应协议支持的数值字段，保留内部任务和显式调用参数。旧的个人供应商配置不会作为可用的托管路由。
- 每个 Agent 预设都有独立的 `compaction-basic` 实例。补丁让实例读取[工作区当前模型目录](../../plugins/models/models.js)生成的原生 `modelPolicies`。从上下文窗口扣除模型最大输出后，预留量取原生预留、剩余空间的一半和窗口四分之一中的最小值，向下取整。摘要上限仍受实际摘要模型和原生上限约束。压缩时机、内容和模型切换仍由 DSH 处理。
- [个人镜像](../../infra/docker/personal.Dockerfile)构建时将可选权限预设和初始显示偏好写入独立的 [presets.yml](../../plugins/office-ui/presets.yml)。源码中的这一层为空，镜像内的预设在用户配置之下生效，登录策略保留在启动覆盖层。[登录适配](../../dsh/patches/personal-settings.mjs)复用工作区所有者和在线会话检查，只开放指定设置字段和本人会话。启动时保留有效的聊天偏好，缺失或无效的选项使用默认值。网页链接沿用平台指定的侧边栏打开方式。管理端继续独占供应商设置。托管工作区的原生插件面板用于「应用」，原有三张运行设置表单通过 `plugins.item` 挂到「设置 → 运行设置」。
- [Issue #30](https://github.com/LaneYue/enterprise-agent-platform/issues/30) 的设置校验只作用于托管个人工作区。权限预设须在个人镜像的四个选项内，工作模式须对应已启用的 DSH 预设。Shell 超时为 1 至 600,000 毫秒，输出上限为 1 至 67,108,864 字节，均为整数。任一值无效时整批拒绝。
- 托管工作区启动时如需修复旧版设置，先在原文件旁备份为 `cordis.patch.yml.<随机标识>.before-settings`，再原子替换。未知权限回退到只读，非法 Shell 值按字段恢复为 60,000 毫秒或 64,000 字节。未知工作模式回退到标准模式。若标准模式缺失或已禁用，保留该字段，避免每次启动都为它生成备份。仅检查配置时不写入。若需回退，先停用该工作区并核对备份，修正无效值后再恢复，保留其他设置。

上游升级时先复核原始文件哈希、协议字段、模型注册与预设加载方式。重跑 `npm test`、`npm run test:platform` 以及管理手册中的模型与运行设置回归。使用合成服务检查实际请求、手动和自动压缩后的记录、旧会话撤权与重连。切换现有部署前按[升级与恢复手册](platform.md#停机备份与升级)备份并验证可恢复性。回退时配套恢复原调度器、镜像和升级前数据库，避免用旧视图脚本覆盖扩展后的视图。新部署恢复时需重新填入外部凭据。

## 升级与验收

1. 在独立开发目录调整版本，重新生成锁文件。审查上游变更和第三方组件授权，逐项核对依赖，不直接沿用旧补丁的行号。
2. 确认既有兼容改动仍有必要，再更新定位条件、原件哈希和对应测试。未知文件不能靠跳过校验直接启用。
3. 从空目录安装，执行两次初始化、配置检查、单元测试和浏览器测试。核对桌面、深色和窄屏界面。检查管理员和普通账号登录、草稿可撤销、Word 保存、切换后原账号与文档可恢复。
4. 浏览器回归使用随机测试账号和本地生成的示例文件。[离线回复适配器](../../tests/e2e/local-reply.mjs) 只装入临时环境。它登记生成的样例文件，模拟提问、无副作用的审批请求和可停止的回复。测试覆盖 CSV 附件保留、聊天链接在侧栏打开、Word 未保存时切换标签、保存重开、原生只读预览、两个普通账号各自答题、拒绝审批、中断后继续对话，以及登录与历史恢复。这里没有验证模型生成质量、企业身份系统、全面的跨用户数据隔离或生产吞吐。
5. 保留上一发布目录和启动参数，明确回退路径。多人试点在[统一入口](platform.md)另行验证跨账号实时消息、文件归属、工具授权、持久卷和空闲回收。

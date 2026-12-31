<p align="center">
  <img src="dsh/branding/mark.svg" width="88" alt="">
</p>

<h1 align="center">WorkThink</h1>

<p align="center">
  基于 DeepSeek Harness（DSH）的多用户办公助手<br>
  交给 Agent 一份表格，用日常语言说明需求，拿到可核对、可编辑的报表和文档。
</p>

<p align="center">
  <strong><a href="#快速开始">快速开始</a></strong> ·
  <a href="#试用一个任务">试做月报</a> ·
  <a href="docs/development/phase-4.md">管理手册</a> ·
  <a href="docs/development/platform.md">部署与恢复</a> ·
  <a href="docs/development/status.md">版本与计划</a>
</p>

[![WorkThink 实机截图。对话中可下载 Excel 和 Word 文件，展开的任务清单显示 5 项均已完成，右侧 Word 编辑器展示销售月报和部门对比图。](docs/images/workthink-monthly.png)](docs/images/workthink-monthly.png)

## 试用一个任务

上图使用了下面 5 条模拟销售记录。在已配置模型的工作区新建会话，把数据保存为 `销售明细.csv` 并上传，再发送示例要求。

```csv
日期,部门,金额
2026-01-05,华东,1200
2026-01-06,华南,800
2026-02-05,华东,1600
2026-02-06,华南,900
2026-02-07,华南,
```

> 请对比 1 月和 2 月各部门销售额，找出增长最多的部门。缺失金额单列，保留原始行号。给我一份含明细和汇总的 Excel，和一页 Word 销售月报，标题下放蓝绿色横条对比图。只用附件，简单排版，核对后用两句话总结。请先列出任务清单。

打开 Excel 和 Word，核对已填金额的记录。**1 月合计 2,000 元，2 月合计 2,500 元，华东增加 400 元，增长最多**。原表第 6 行（2 月 7 日）的金额缺失，应单独列出。

下个月还要做同样的工作，可以接着说「把这套月报流程保存为我的个人技能」。

| 想做什么 | 在 WorkThink 里怎么做 |
| --- | --- |
| 清洗数据、合并报表 | 说明处理规则，Agent 在个人容器内编写、运行和调试脚本。遇到业务取舍时，你可以补充要求或停止任务。 |
| 核对和修改成果 | 在对话旁打开 Word、Excel 或 PowerPoint，选中 Word 段落即可提出修改要求。[查看编辑指南](docs/development/office-editor.md) |
| 复用团队流程 | 从[技能库](docs/development/phase-3.md)调用模板，或安排定时任务。管理员按员工、部门、用户组或全员分发企业技能。 |
| 管理多人使用 | 每位员工有独立的 Docker 环境和持久卷。管理员集中管理账号、模型和数据授权，查看 Token 用量与审计记录。 |

## 快速开始

> [!IMPORTANT]
> 当前版本可在一台开发机上验证统一登录、按需启动和独立工作区。默认只绑定回环地址，请使用模拟材料。共享版已废弃。启动前请确认旧服务已释放 3080。[管理后台 3080](docs/development/platform.md#管理端内网-https) 和[员工端 3090](docs/development/platform.md#linux-内网员工入口) 可分别启用内网 HTTPS，3091 仅供容器内部通信。

### 1. 启动平台并邀请员工

需要 Node.js `^24.22.3 || >=26.13.1`、npm、Docker Linux 容器、Compose 和本机 Chrome 或 Edge。首次部署在仓库根目录运行以下命令，构建需要访问镜像与依赖源。已有部署更换版本请先按[升级流程](docs/development/platform.md#停机备份与升级)核对数据、备份和回退路径。

```powershell
npm ci
npm run platform -- up
npm run platform -- invite demo
```

打开最后一条命令给出的本地 HTML 文件，点击「设置密码并进入个人工作区」。启用链接在 24 小时内可用一次。以后从 [WorkThink 统一入口](http://127.0.0.1:3090/) 登录，平台会启动或恢复本人的 DSH。每位员工使用独立账号，登录后浏览器会转到该员工专属的 `*.localhost` 地址。

### 2. 设置管理员和模型

日常从 [WorkThink 管理后台](http://localhost:3080/) 使用独立管理员账号登录。首次设置或重置时，在宿主机运行 `npm run platform -- admin`，打开输出的 HTML 文件，点击「进入管理后台」→「设置管理员账号」。详见[管理手册](docs/development/phase-4.md)。可批量邀请员工、分组下发资源、配置模型授权、查看 Token 用量和审计记录、管理备份与独立恢复。

统一入口不会自动继承旧共享版的模型授权。登录和编辑 Word 无需模型密钥。对话前，管理员需在后台[配置可用模型与默认值](docs/development/phase-4.md#配置和切换模型)，或明确选用[宿主 DeepSeek 凭据](docs/development/platform.md#为个人工作区启用模型)。未授权时可能显示「暂无可用模型」或 `MISSING_CREDENTIAL`。平台只统计 Token，不设 Token 总量上限。外部调用可能产生费用。

### 3. 开始使用

回到[员工入口](http://127.0.0.1:3090/)，用[月报示例](#试用一个任务)检查文件上传、对话和交付。

- 员工从左下角「技能库」使用[办公技能和报表模板](docs/development/phase-3.md)，也可在对话中输入 `/wt-monthly` 等原生命令。管理员可将员工提交的具体版本发布给指定员工、部门、跨部门用户组或全员。
- 管理员可[导入企业数据表](docs/development/phase-3.md#企业数据表与-mcp)，或登记企业只读 MCP，按个人、部门、组或全员分别授权。员工在「技能库 → 企业数据」选表，Agent 通过只读 MCP 接口取得副本并分析。试点使用合成数据。
- 通过「技能库 → 创建技能」描述需求、手动编写或导入，也可直接在普通对话中让 Agent 建立[个人技能包](docs/development/phase-3.md#个人技能包)。个人包保存在个人卷，仅供本人使用。
- 管理员可在「用户组与授权 → [企业技能库](docs/development/phase-4.md#企业技能库)」创建或导入带脚本和模板的技能包，按版本下发或回退。获授权员工在「技能库 → 团队共享」直接使用。
- 员工从左下角「文件记录」查看上传原件和交付历史。重名成果保留不同版本。
- [个人应用（开发中）](docs/development/apps.md)位于「自动化任务」下方。员工可连接个人应用或配置 MCP。左下角从「设置 → 账户」退出工作台。该功能需要配套的个人镜像和网关。
- 使用「自动化任务」安排定时报表。平台在线时会提前唤醒休眠的个人容器。执行仍使用本人的模型授权和文件权限。

<details>
<summary>在线编辑 Word、Excel 和 PowerPoint</summary>

本分支的 3090 员工侧栏使用 BetterOffice 编辑 Word 和 Excel。默认使用单行简约工具栏，点右端箭头可切换到专业模式或隐藏。修改会自动保存到个人工作区，也可按 Ctrl+S 手动保存。两者都能在底栏缩放或选择「适应宽度」。Word 可点箭头翻页，或输入页码后按回车跳转。打开 Excel 后，单击单元格或在地址栏输入位置，在 fx 栏输入数值或公式，按回车写入。PowerPoint 沿用 LibreOffice Kit，从底部菜单切换幻灯片，双击已有文本框修改文字，点击「保存」或按 Ctrl+S 写回文件。升级和回退见[编辑指南](docs/development/office-editor.md)。

在文件树或对话交付卡中打开 `.docx`、`.xlsx`、`.pptx`。在 Word 里选中文字后，可以在浮栏调整格式。点「AI 编辑」，在原位写下要求，按回车或点圆形勾选键发送。Ctrl+Enter 可把选区带入对话草稿。Agent 改完自动保存，包括当前文档已有的手动编辑。助手在对话中直接回复，右侧自动滚动到改写位置并用淡黄色标出改动。点击文档其他位置或继续编辑即可收起高亮。继续编辑前可点底栏的「撤销改写」恢复并保存。建议先用副本试用。详见[原生编辑试用指南](docs/development/office-editor.md)。

</details>

<details>
<summary>在对话旁浏览网页</summary>

需要查资料时，展开右侧栏，点击「浏览器」并输入网址。已打开文件时可通过「+」新建浏览器标签。员工模式下，点击对话里的普通网页链接默认在侧栏打开。切回网页时页面可能重新加载，长表单或限制嵌入的站点请用工具栏的「在系统浏览器中打开」。

</details>

### 服务管理

- `npm run platform -- status` 查看调度器和个人环境状态。
- `npm run platform -- stop` 停止这套服务及其个人容器，保留数据库和个人卷。用 `npm run platform -- up --no-build` 恢复已有镜像。
- 请妥善保管 `.local/platform/` 中的本机密钥和启用文件。不要提交或公开分享。

## 当前版本与交付状态

**v0.3.0 正在准备，尚未发布。** 查看[更新日志](CHANGELOG.md)、[发布说明草案](RELEASE_NOTES.md)和[发布与演练流程](docs/development/release.md)。当前分支的源码版本不代表已有部署的版本。

当前正式版本为 [v0.2.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.2.0)（前序基线 [v0.1.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.1.0)）。在第四阶段管理后台、账号与组织授权、个人技能包、批次交付、Token 统计和加密备份恢复基础上，补充了模型中继诊断、Linux 内网 HTTPS 入口、旧版账号迁移、个人应用与 OAuth 回调、托管模型推理强度与原生压缩、Linux x64 原生 Office（Word/Excel/PowerPoint）编辑与缩放恢复、WorkThink 浮岛壳层界面、HTTP 模型服务与可用模型发现，以及托管员工默认「工作区内修改」与 Landlock 沙箱预检。

升级已有部署前请先核对[版本与部署](docs/development/status.md#版本与部署)与[升级流程](docs/development/platform.md#停机备份与升级)，在构建新镜像后执行 `npm run platform -- doctor` 验证宿主机内核沙箱。高负载恢复、月报打印和复杂文档核对仍在[跟踪](docs/development/status.md#遗留问题)。

## 其他启动方式

<details>
<summary>单独运行个人 Docker</summary>

需要 Linux 容器和 Docker Compose。在仓库根目录运行以下 PowerShell 命令。

```powershell
$env:WORKTHINK_PERSON = 'demo-001'
$env:WORKTHINK_HTTP_PORT = '3081'
docker compose -f infra/docker/compose.yaml up --build -d --wait
```

打开 [个人 WorkThink](http://127.0.0.1:3081/)，首次启动按提示建号。每人使用唯一、稳定的标识和不同的本机端口。一个容器只供一人使用，同一个容器里的账号共享 Python、软件包和文件访问权限。请勿挂载宿主个人目录或放入企业共享密钥。

个人环境保存在独立数据卷中。重建容器后，工作区、安装的工具和默认虚拟环境可以继续使用。详见[运行与验收](docs/development/workthink.md#个人-docker-环境)。

保存工作并结束运行中的任务后，保留同一组环境变量并运行 `docker compose -f infra/docker/compose.yaml stop`。

</details>

<details>
<summary>旧共享版兼容启动与本机 Node.js 选项（仅供迁移排查）</summary>

旧版默认端口与管理后台冲突，下面用独立端口临时启动。此方式保留原 Web 行为，默认仅监听本机回环地址，不加载个人容器的执行配置。需要 Node.js `^24.22.3 || >=26.13.1` 和 npm。已在 Windows 的 Node.js 24.22.3、npm 11 上验证。首次安装需能访问 npm 官方源。

```sh
npm ci
npm run setup
npm run doctor
WORKTHINK_PORT=3088 npm start
```

访问 [旧版 WorkThink](http://127.0.0.1:3088/)。首次使用独立目录时，按页面引导创建管理员账号。已有数据的环境如果意外出现初始化页，请停止操作并检查数据目录。首次使用真实模型前，由管理员在受信环境中配好模型服务。只测试界面、登录和 Word 编辑无需模型密钥。

旧共享版默认仅预览 Office 文件。隔离验证编辑功能时，先保存工作并停止已有实例，再使用 `npm run start:office` 启动。

保存工作并结束运行中的任务后，在终端按 Ctrl+C 停止服务。

### 本机 Node.js 选项

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `WORKTHINK_HOME` | 用户主目录下的 `.workthink` | 独立的数据目录，必须为绝对路径 |
| `WORKTHINK_PORT` | `3080` | 本机监听端口，范围 1024–65535 |
| `WORKTHINK_MODE` | `employee` | 员工界面。`developer` 保留更多原生工具入口 |
| `WORKTHINK_OFFICE_EDITOR` | 未设置 | 本机设置 `native` 启用编辑，等效于 `npm run start:office`。未设置时使用只读预览 |
| `WORKTHINK_EXISTING_WEB` | 未设置 | 值为 `1` 时检查并叠加兼容的旧 Web 配置，详见开发指南 |

如果已启动，请使用现有页面。同一份运行数据只能交给一个进程使用。请勿占用管理端 3080 和员工端 3090。[临时回归](docs/development/platform.md#本机实测与临时部署)需要独立实例时，在新的 PowerShell 窗口另设数据目录和空闲端口，测试完停止。

```powershell
$env:WORKTHINK_HOME = Join-Path $HOME '.workthink-dev'
$env:WORKTHINK_EXISTING_WEB = '0'
$env:WORKTHINK_PORT = '3081'
npm run setup
npm start
```

</details>

## 验证

以下是统一入口的常用回归命令。端到端测试使用独立端口、临时数据库和合成材料。分组授权、运维、升级及恢复等完整清单见[管理后台回归命令](docs/development/phase-4.md#回归命令)。

```sh
npm run test:platform
npm run platform -- build
npm run test:platform:web
npm run test:platform:model
npm run test:platform:packages
npm run test:platform:delivery
npm run test:business
```

原工作台在 `npm run setup` 后运行以下命令。安装和测试时使用专门的 `WORKTHINK_HOME`。

```sh
npm test
npm run test:e2e
```

浏览器测试默认使用本机 Chrome，可设置 `WORKTHINK_BROWSER=msedge` 使用 Edge。测试在临时端口使用独立的工作区、随机账号和本地模拟回复，覆盖 CSV 附件、网页导航、Word 编辑与预览、文件交付、两个账号分别回答问题、拒绝审批、停止生成与重启恢复。截图保存在本地 `output/workthink/`。

个人版另有 `npm run test:personal`。先构建个人镜像，再执行该命令检查聊天中直接装包、两人使用同一依赖的不同版本和环境重建。测试使用临时容器及独立卷，无需真实模型密钥。

## 开发与部署边界

> **[行动总纲](docs/development/workthink.md#行动总纲)**
>
> 1. **尽可能释放 Agent 的自主执行能力。**
> 2. **充分发挥 DSH 的 Coding Agent 能力，将编程能力转化为普通员工的办公生产力。**
>
> 员工交代目标、提供材料、决定关键业务取舍。Agent 在授权范围内自主选择工具、执行任务、核对结果并交付成果。

**默认架构为方案 A，每位员工一个独立 Docker 环境。** Agent 直接使用容器内的 Bash、Python、pip、pipx 和 npm，可自行装包、编写脚本、运行、纠错和复用工具。多用户平台的新会话默认使用「工作区内修改」，优先在工作区内创建环境和安装依赖。日常任务无需另外提交到计算服务，无需逐条批准命令或包名。

[系统架构](docs/development/architecture.md) · [工程目录](docs/development/workthink.md#当前工程)

- [开发指南](docs/development/workthink.md) 包含当前结构、版本、启动流程、旧版兼容模式和回退方法。
- [统一入口](docs/development/platform.md) 说明员工账号、容器调度、工作台转发、文件下载和故障处理。
- 当前源码将[工作区插件](docs/development/architecture.md#当前插件架构)分为工作台、模型、技能、企业工具、文件交付和可选的 Office 编辑器六个包。员工配置沿用 `@workthink/office-ui`，详见[插件加载与单项回退](docs/development/architecture.md#插件加载与单项回退)。
- [员工显示配置](dsh/profiles/employee/patches/office-native.yml) 和[右侧面板配置](dsh/profiles/employee/patches/office-sidebar.yml) 只调整界面，不授予或撤销服务端权限。
- [提问与审批兼容改动](dsh/patches/office-interactions.mjs) 让登录用户在自己的会话中回答问题和处理审批。升级 DSH 或登录插件时需重新验证。
- [第三方组件说明](docs/development/dependencies.md) 记录依赖和使用前需核对的授权范围。

`.workthink`、个人配置、运行数据、临时文件和内部评估材料均不应进入版本控制。

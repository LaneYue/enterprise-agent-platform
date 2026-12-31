# WorkThink 系统架构

**员工在本人的 DeepSeek Harness（DSH）工作区内完成工作。平台在容器外管理身份、资源、授权和归档。** 每位员工的 DSH、Shell、Python 与工具在同一独立容器内运行。Agent 可以按任务需要装包、编写脚本、纠错并核对结果。员工决定业务取舍，随时可以补充要求或停止任务。

[当前部署](#当前部署) · [当前插件架构](#当前插件架构) · [月报流程](#一次月报如何完成) · [数据与权限](#数据与权限归属) · [目标架构](#目标架构) · [插件加载与单项回退](#插件加载与单项回退)

## 版本与适用范围

| 范围 | 如何判断 |
|---|---|
| 发布基线 | [v0.2.0](status.md#版本与部署) 已包含员工内网 HTTPS、个人应用、模型中继诊断和 Linux 原生 Office 编辑。早期验收见[第二阶段](phase-2.md)和[第三阶段](phase-3.md)。 |
| 当前源码 | 在上述基线上增加了[企业技能库](phase-4.md#企业技能库)、[管理端内网 HTTPS](platform.md#管理端内网-https) 和 [Word 修订](office-editor.md#3090-多用户版)等功能。个人工作区通过同一配置包加载七个独立的功能插件。本分支新增[应用分发](apps.md#应用分发)能力。 |
| 运行实例 | 以实际加载的宿主代码、数据库迁移、网关及各个人容器镜像为准。下载源码或构建新镜像后，已有容器仍可能运行旧版。通过[升级与复验](platform.md#停机备份与升级)确认结果。 |
| 后续规划 | 企业身份、生产业务应用、写操作及多宿主调度见[后续开发计划](status.md#后续开发计划)。 |

[行动总纲](workthink.md#行动总纲) · [工程目录](workthink.md#当前工程) · [启动和恢复](platform.md) · [管理后台](phase-4.md)

## 当前部署

多用户版用于单机试点。员工默认从本机回环地址 `127.0.0.1:3090` 登录，也可由管理员启用 [Linux 内网员工入口](platform.md#linux-内网员工入口)。管理员从 `http://localhost:3080/` 跳转到独立管理域名，以独立账号密码登录。首次设置和恢复使用宿主签发的一次性入口。员工的会话和个人容器内的身份都不能用于管理后台。

宿主调度器可额外提供[管理端内网 HTTPS](platform.md#管理端内网-https)。管理端与员工网关分别配置监听地址、证书和访问入口。管理端按 TCP 对端地址检查允许范围，核对 Host 和写请求 Origin。回环与 HTTPS 会话分别绑定登录来源，HTTPS 使用 Secure、HttpOnly、SameSite=Strict 和 `__Host-` Cookie。重置管理员账号会清除两端会话。配置无效时保留原有本机管理服务。

```mermaid
flowchart TB
    E["员工浏览器"] -->|"本机 3090 或内网 HTTPS"| G["平台网关"]
    A["管理员浏览器"] -->|"本机 3080 或内网 HTTPS"| H["宿主进程"]
    G -->|"员工会话、授权与归档"| B[("PostgreSQL")]
    H -->|"策略、状态、用量与审计"| B
    G -->|"转发"| D["个人容器 · DSH 与插件"]
    D -->|"3091"| G
    H -.-> D
    D -->|"模型请求"| H
    H -->|"按授权路由"| L["模型供应商"]
    G -->|"只读调用"| M["已登记的 MCP 服务"]
    D --> T["Shell · Python · CLI"]
    D --> V[("个人持久卷")]
    T --> V
```

[Compose](../../infra/docker/platform.yaml) 启动网关和数据库。[宿主进程](../../apps/scheduler/src/worker.mjs)运行管理站点和调度器，按需启用模型中继。虚线表示调度器通过 Docker 控制个人容器。下表按代码职责区分各部分。

| 模块 | 负责的工作 | 运行边界 |
|---|---|---|
| [平台网关](../../apps/platform/src/server.mjs) | 员工登录、工作台转发、企业资源目录和文件下载 | 连接运行中工作区的专属网络。内部插件接口监听容器内的 3091，未发布到宿主。网关不挂载个人卷或 Docker 套接字。 |
| [调度器](../../apps/scheduler/src/docker.mjs) | 创建、核验、唤醒和休眠工作区 | 只有宿主操作 Docker。每名员工独享容器、网络和命名卷。启动受容量和并行数限制。 |
| [管理后台](../../apps/admin/src/server.mjs) | 账号、部门、用户组、资源授权、模型、审计和备份 | 单独校验管理员会话。管理请求与员工的 DSH 会话分开。 |
| [模型中继](../../apps/scheduler/src/model-relay.mjs) | 核对工作区和模型授权，按供应商与模型标识转发请求，统计 Token | 上游长期密钥留在服务端。模型失效不会擅自把对话历史转给其他供应商。 |
| [个人工作区](../../infra/docker/personal.mjs) | DSH 负责会话、上下文、工具、技能发现和任务执行 | 普通 Linux 用户运行，根文件系统只读。Agent 在个人卷内维护依赖、工作文件和工具，直接运行脚本。 |

[本机 Node.js 兼容模式](workthink.md#本机-nodejs-运行与配置)已废弃，迁移排查时需另选空闲端口，避免占用管理后台 3080。[单人 Compose](workthink.md#个人-docker-环境)单独发布一个本机端口。两种方式独立于统一入口，均不会自动继承多用户平台的账号、工作区或模型授权。

### 模型调用和故障定位

一次员工消息可能触发标题生成、工具调用后的继续推理和原生重试。诊断和 Token 按模型请求记录，同一会话可能对应多条记录。

1. [工作区插件](../../plugins/models/models.js)同步 DSH 的可选模型。中继在实际转发前重查账号、工作区归属、代次、模型绑定、配置版本和有效授权。平台不自动跨供应商重放上下文。
2. [响应校验](../../apps/scheduler/src/model-response.mjs)按协议检查内容和终止帧。[用量解析](../../apps/scheduler/src/usage.mjs)按请求结算 Token。[宿主诊断](../../apps/scheduler/src/relay-diagnostics.mjs)使用同一请求 ID 记录首个错误、各段耗时和结束状态。诊断文件只在宿主轮转，员工卷不保存该日志。
3. 主分支分开记录上游收到终止帧与中继向下游写入终止帧。即使 HTTP 状态为 200，中间仍可能中断。核对员工收到的成果还需查看会话、交付批次和下载文件。旧部署的差异见[版本记录](status.md#版本与部署)。

## 当前插件架构

[员工清单](../../dsh/profiles/employee/package.json)中的 `@workthink/office-ui` 是一个 DSH 配置包。旧版把六类功能挂在同一个插件上，修改技能发现也要检查工具注册，切换界面还要顾及模型授权和容器权限。[拆分后](https://github.com/LaneYue/enterprise-agent-platform/issues/74)，这个名字只用于定位[装配清单](../../plugins/office-ui/cordis.patch.yml)和默认配置，包内已没有可执行的服务端或浏览器入口。

每位员工仍使用一个 DSH 进程和一个个人卷。下面的七个包随个人镜像发布，由 DSH 分别注册。图中虚线表示按需加载。

```mermaid
flowchart LR
    D["个人工作区内的 DSH"] --> B["office-ui 配置包"]
    B --> U["工作台 · workbench"]
    B -.-> O["Office 编辑 · office-editor"]
    B --> M["模型 · models"]
    B --> S["技能 · skills"]
    B --> T["企业工具 · enterprise-tools"]
    B --> W["交付 · delivery"]
    B --> A["应用分发 · apps"]
    A --> G
    S --> C["目录同步服务"]
    T --> C
    C --> G["平台网关"]
    U --> G
    W --> G
    M --> R["宿主模型中继"]
```

| 功能和入口 | 依赖与职责 | 针对性验证 |
|---|---|---|
| [工作台](../../plugins/workbench/client.js) | 使用 DSH 插槽接入账号、[技能库](../../apps/platform/web/skills.js)、草稿和历史下载，平台核验登录和下载权限。 | `npm run test:platform:packages` |
| [Office 编辑](../../plugins/office-editor/index.js) | [浏览器](../../plugins/office-editor/client.js)注册文件查看器。[同源接口](../../plugins/office-editor/http.js)和选区工具复核登录、会话归属、文件版本与写权限。 | `npm run test:office`、`npm run test:platform:web` |
| [模型](../../plugins/models/index.js) | [目录服务](../../plugins/models/models.js)提供 `workthinkCatalog`，与[官方适配器](../../plugins/models/official.js)共同约束可用模型。中继逐次复核有效授权。 | `npm run test:platform:model-groups` |
| [应用分发](../../plugins/apps/index.js) | 复用目录变动通知，后台核对分发范围、包摘要和版本。DSH 和应用提供个人授权、连接状态及原生账号组件。 | `npm run test:platform:distribution` |
| [个人与企业技能](../../plugins/skills/index.js) | [个人包管理](../../plugins/skills/packages.js)保留 `/workthink/skill-packages`，供平台核对重名。[技能提供方](../../plugins/skills/skills.js)向 DSH 提供内置、个人、团队和企业技能。 | `npm run test:platform:enterprise` |
| [企业工具与数据](../../plugins/enterprise-tools/index.js) | [工具注册](../../plugins/enterprise-tools/data.js)按版本增删只读工具。[MCP 网关](../../mcp/gateway/service.mjs)在发现和调用时分别核验授权。 | `npm run test:platform:mcp`、`npm run test:platform:data` |
| [工作区与交付](../../plugins/delivery/index.js) | [交付检查](../../plugins/delivery/delivery.js)暂存整批快照，[运行监控](../../plugins/delivery/runtime.js)在 DSH 确认交付后上传并报告忙闲、归档和定时任务状态。 | `npm run test:platform:delivery`、`npm run test:platform:automation` |

**可选编辑器。** [编辑模式](office-editor.md#3090-多用户版)下，Word、Excel 使用 BetterOffice，PPT 沿用 LibreOffice Kit。切到只读预览时，[启动配置](../../dsh/profiles/employee/patches/office-fallback.yml)停用编辑器的浏览器入口、HTTP 接口和选区工具。DSH 原有预览、模型、技能、企业工具和脚本交付仍可用。

### 修改一项功能时还要检查什么

- **调整启动配置。** [启动检查](../../dsh/scripts/runtime.mjs)校验必需组件的身份、来源、启用状态和重复注册。[个人镜像](../../infra/docker/personal.Dockerfile)把[权限与聊天预设](../../dsh/scripts/managed-presets.mjs)放在单独的 `presets.yml` 层，优先级低于员工设置。本机开发时该层为空。登录限制仍由容器启动配置强制执行。
- **更新技能和企业工具。** [目录服务](../../plugins/skills/discovery.js)独立注册为 `@workthink/skills/discovery`，每个工作区共享一轮[平台查询](../../apps/platform/src/skills.mjs)。普通会话和定时唤醒均在 DSH 确定本轮工具列表前等候两类订阅者完成更新。平台目录失败时移除受管工具，内置技能仍在。仅 MCP 清单失败时，已获授权技能仍可发现。技能加载和工具调用各自复核权限。
- **修改技能包校验。** [个人导入](../../plugins/skills/packages.js)和[企业入库](../../apps/admin/src/enterprise.mjs)共用[解包与校验](../../skills/package.mjs)。核对同一份文件夹与 ZIP 得到相同的摘要，再分别验证个人命令重名和企业命令前缀、版本冲突。
- **修改工作目录规则。** [目录校验](../../plugins/shared/session-directory.js)由[成果交付](../../plugins/delivery/delivery.js)、[数据副本导出](../../plugins/enterprise-tools/data.js)和[文档编辑](../../plugins/office-editor/files.js)共用。三个入口各自核验具体操作权限。复测默认工作区、自选目录、主目录顶层隐藏项和目录链接。
- **调整交付流程。** 交付卡片、[快照队列](../../plugins/delivery/outbox.js)和历史下载分步完成。[空闲回收](../../apps/scheduler/src/idle.mjs)还依赖有效心跳及归档状态。心跳过期、有待上传批次或归档报错时，调度器不会自动休眠该工作区。

## 一次月报如何完成

1. **进入工作区。** [平台](../../apps/platform/src/store.mjs)根据登录身份定位工作区，合并同一人的并发进入请求。调度器核对容器、卷与网络，再标记就绪。浏览器持一次性票据进入工作区。本机使用 `*.localhost` 子域，内网 HTTPS 使用 `/w-<工作区 UUID>/` 路径。[网关](../../apps/platform/src/gateway.mjs)按工作区和启动代次转发 HTTP 及 WebSocket 请求。
2. **取得材料。** 员工上传明细或选择获授权的企业数据表。[MCP 服务](../../mcp/gateway/service.mjs)在发现和读取时核验身份、权限与版本。[数据工具](../../plugins/enterprise-tools/data.js)核对摘要，将表格副本写入本人工作区。授权读取整张表时，数据源应预先按可见范围分表。
3. **核算并制表。** Agent 可用 [`/wt-monthly`](../../skills/departments/sales/wt-monthly/SKILL.md)、[`wt-office`](../../skills/common/workthink_office/__main__.py) 或自编脚本核对金额和订单。如果退款归属月份仍有歧义，先完成不受影响的检查，向员工说明两种口径的差异再继续。
4. **核验与交付。** 复核 Excel、Word、PowerPoint 的关键数字，把成果放在当前会话工作目录内，一次调用 `present`。[交付检查](../../plugins/delivery/delivery.js)在显示卡片前验证整批文件并暂存快照。DSH 确认交付事件后，[运行监控](../../plugins/delivery/runtime.js)将快照排队上传。[归档服务](../../apps/platform/src/files.mjs)核对归属与摘要，整批到齐后开放历史下载。再次编辑工作副本不会改写旧版。
5. **定时复用。** 员工创建定时计划后，DSH 保存任务正文和目标会话，插件上报下一次触发时间及摘要。[调度器](../../apps/scheduler/src/automation.mjs)提前请求唤醒，DSH 负责执行和补发。验收时检查最终文件、核算结果和交付次数。

关闭网页不会主动停止运行中的任务。[空闲回收](../../apps/scheduler/src/idle.mjs)复查会话、进程、模型请求、传输和归档。尚未保存的页面编辑无法靠恢复个人卷找回，切换服务前应先保存。

## 数据与权限归属

| 位置 | 主要内容 | 变更或恢复 |
|---|---|---|
| 个人卷 `/home/workthink` | 会话、工作副本、定时计划、个人依赖、归档暂存和 `$DSH_HOME/skills/` 下的个人技能包 | 休眠、唤醒和升级复用原卷。已登记卷丢失时停止启动，避免把空目录当作原工作区。 |
| [PostgreSQL](../../apps/platform/src/schema.sql) | 账号、组织、授权、技能版本、表格快照、归档字节、模型用量和事件，另有加密保存的外部连接配置 | [独立恢复](../../apps/scheduler/src/recovery.mjs)保留本地业务记录，清除外部模型及 MCP 连接凭据，停用相应服务与计划备份。 |
| 宿主部署目录 | 部署密钥、工作区授权记录、运行状态和加密备份 | 原地升级保留原授权。独立恢复使用新部署密钥，重新配置上游授权。备份与原部署密钥需分开保管。 |
| 版本库与镜像 | [员工配置](../../dsh/profiles/employee)、[工作区插件](../../plugins/office-ui/cordis.patch.yml)、[内置技能](../../skills/catalog.json)、[模板](../../templates/reports/workthink.json)和办公工具 | 固定依赖版本。升级时复测兼容补丁、个人工具和存量数据，保留原版启动与回退方式。 |

[模型授权](phase-4.md#授权优先级与员工资源)和其他资源共用成员关系。员工激活后加入预设用户组，模型目录按当前有效授权更新。默认模型由个人、用户组、部门和全员四个层级的有效选择决定。

**不同资源分别授权。** 获得团队技能并不授予模型、数据表、工具或外发权限。个人卷中的完整技能包限本人使用。需要共享方法时，员工提交单文件技能的固定版本，管理员审核后选择发布范围。具体操作见[个人技能和团队发布](phase-3.md#个人技能与团队发布)。

**企业技能包按版本调用。** [管理员入口](../../apps/admin/src/enterprise.mjs)在校验技能包和版本后，向 PostgreSQL 的 `enterprise_skills` 追加完整版本。资源目录只提供元数据，`resource_grants` 按命令和范围固定版本。员工从授权来源中使用最高版本。[网关](../../apps/platform/src/skills.mjs)分别核对目录和指定版本请求。只有通过调用校验，才向该工作区返回脚本和模板。[DSH 提供器](../../plugins/skills/skills.js)核对摘要并在容器临时目录展开，发现撤权或换版后清理旧目录。切换版本不会写入或覆盖个人技能目录。

**每项权限保留来源。** 一名员工最多归属一个部门，可加入多个跨部门用户组。团队技能、只读工具和表格支持按个人、部门、用户组及全员分发。[授权视图](../../apps/platform/src/groups.sql)合并有效范围。例如员工同时通过销售组和项目组获得同一表格，退出销售组后仍可按项目组授权访问。撤销最后一个来源后阻止新读取，已下载的文件和已进入对话的内容无法追回。

个人容器内的第三方包能读取员工可访问的资料。模型请求可能包含附件和工具结果。平台只统计 Token，缺失用量单独标记，无金额统计或 Token 总量上限。实际调用可能产生供应商费用。

## 目标架构

沿用本机试点已有的个人工作区和分组授权。虚线表示策略和成员关系，实线表示调用路径。托管工作区已支持[员工自主连接应用](apps.md)，个人连接不会增加企业资源授权。本分支支持[按范围持续下发应用](apps.md#应用分发)，不代替员工授权。

```mermaid
flowchart TB
    A["管理员"] --> M["资源配置与员工详情"]
    M -.-> O["个人、部门、用户组、全员"]
    M -.-> C["资源版本与默认策略"]
    O -.-> P["服务端核验身份、工作区和有效授权"]
    C -.-> P
    E["员工会话或定时计划"] --> D["个人 DSH 与工作区插件"]
    D --> L["本地脚本与文件"]
    D -->|"访问企业资源"| P
    P --> R["模型中继与 Token 记录"]
    P --> K["已发布技能版本"]
    P --> X["只读数据表与 MCP 工具"]
    P --> U["下发应用 · 本人授权"]
```

- **统一授权。** 以[管理后台手册](phase-4.md)为准核对每种资源当前支持的范围。管理员已能查看模型授权来源和新会话默认值。默认值只能从已授权模型中选择。成员变化、旧会话重连和定时任务均须重新核对有效权限。
- **员工体验。** 沿用 DSH 原生布局、会话、草稿、附件、提问、审批、停止和右侧文件、Word、浏览器标签。技能库只有一个「创建技能」入口，普通对话也可直接创建并验证[个人技能包](phase-3.md#个人技能包)。管理端沿用相同主题和导航习惯，使用独立入口。
- **业务接入。** 技能描述工作方法，MCP 提供工具和数据接口，应用连接器负责业务系统及账号授权。读取、写回和对外发送分别授权，员工个人凭据不能跨账号复用。
- **扩大部署。** 企业内网需要另行评估域名、HTTPS、WSS、身份接入、网络出口、跨机卷归属与异地恢复。应在目标环境复测集中登录、长任务和文件交付。[离线压力测试](phase-4.md#20-人离线交付实测)只覆盖本机短时样本。

### 插件加载与单项回退

**个人卷保留原清单。** 新旧镜像均读取 `profiles/web/package.json`。托管工作区首次启动时会校验并备份包含旧官方应用选择的 `profiles/web/workthink-apps/package.json`，再原子移除这些选择。旧版文档查看器的记录仅在原位置兼容识别，保留在卷中供回退使用。官方应用仅按当前有效分发加载。两个文件中都沿用 `@workthink/office-ui`，无需把七个包名写回个人卷。未知应用、次序不符和重复项会被拒绝。员工无需逐个安装插件。

**官方 CLI 随镜像提供。** [预装脚本](../../infra/docker/preinstall-cli.py)准备只读程序及指南。[分发插件](../../plugins/apps/cli.js)只加载镜像内固定的 DSH 官方插件，使用包名关联原生账号组件。MCP 仍使用自己的服务名。同步成功要求 Cordis 插件处于 ACTIVE 且原生账号组件已注册。通过 DSH 0.3.0-rc.1 的账号注册表核对，无需启动账号检查。撤回时释放受管的 Cordis 作用域，不执行供应商卸载程序或改写个人清单、PATH、Shell 权限。详见[撤回边界](apps.md#下发镜像预装的四款应用)。

钉钉的 `DwsRelease` 会清理所属配置的无用缓存。镜像预先按 DSH 0.3.0-rc.1 的入口内容和绝对指南路径生成索引，受管实例在加载前单独提供镜像内的 `profileContext`，保留员工 CLI 的 HOME。发布试装和员工加载都会比对入口文件内容、索引路径和指南链接。升级上游时核对这一规则、指南筛选范围、Cordis 状态值和账号注册表。腾讯会议的 `~/.tmeet` 在挂载个人卷后仅缺失时创建，已有目录权限不变。异常路径只阻止该应用的受管加载，避免影响工作区启动。

| 目的 | 操作 | 验证 |
|---|---|---|
| 临时关闭原生编辑 | 设置 `WORKTHINK_OFFICE_EDITOR=preview`，按[编辑指南](office-editor.md#3090-多用户版)更新个人容器。 | 重开 Word，确认仅预览，技能、对话、文件交付和历史下载可用。 |
| 只回退一项功能 | 用[单插件回退命令](platform.md#单插件回退)从本机兼容镜像取回一个包，生成独立的个人候选镜像。 | 对照上表验证目标功能，核对其他包、公共校验和网关保持原版本。`npm run test:platform:plugin-rollback` 分别演练 Office 编辑和交付。 |
| 一起回退整次升级 | 使用本次升级备份编号执行[原地回退](platform.md#原地升级和回退)，保留原网关和个人容器。 | 核对实际镜像、个人卷、升级前后两份成果、应用和会话。宿主进程仍运行当前源码。 |

单项回退也要构建并切换个人镜像。构建器要求插件清单、依赖锁与 DSH 上游补丁清单相同。需要更换依赖时，从当前发布创建独立源码副本，在兼容的拆分后提交上执行 `git restore --source=<提交> -- plugins/office-editor` 或 `plugins/delivery`，同步版本与锁文件并重新验证完整发布。先核对目标包与当前 DSH、公共校验、目录事件、网关协议和个人卷格式的兼容性，再按[备份与独立恢复](platform.md#备份和独立恢复)和[升级演练](platform.md#原地升级和回退)验证。拆分前的综合包不能直接覆盖单个新插件。升级时先比对回退清单与已验证备份中的个人卷，再逐个保留旧容器并在原卷上创建停机的新容器。调度器恢复时只主动唤醒原在线工作区，休眠员工连续跨版本也有可核对的容器。回退直接使用原卷，避免覆盖后续修改。

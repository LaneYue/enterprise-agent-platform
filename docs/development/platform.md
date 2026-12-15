# workthink 统一入口与个人工作区

这套本机开发环境覆盖第二阶段的员工账号、个人环境调度和统一网关。员工从一个地址登录，继续使用 DSH 原生会话、侧栏网页和 Word 编辑。Agent 在个人容器内直接运行 Shell、Python、pip、pipx 和 npm。调度器只管理容器的生命周期，不接收员工脚本或计算任务。

## 从空目录启动

在已安装 Node.js 24.22.3、npm 和 Docker Desktop 的开发机上使用 Linux 容器。需要支持 `gw_priority` 的 Docker Compose，以及本机 Chrome 或 Edge。宿主机要能运行 `docker`，首次构建需要访问 Docker Hub、Debian、npm 和 PyPI。这里使用本地 Docker 引擎。

```powershell
npm ci
npm run platform -- up
npm run platform -- status
npm run platform -- invite demo
```

1. 等待命令显示入口和调度器在线。默认入口为 [本机 3090](http://127.0.0.1:3090/)，仅在本机使用 HTTP。控制台的 3080 共享版和手动启动的单人容器保持原样。
2. 管理员把命令输出路径里的 HTML 文件交给对应员工。首次使用在同一台机器的浏览器中打开这个文件，点击「设置密码并进入个人工作区」，设置 12 至 256 个字符的密码。账号以小写字母或数字开头，总长 1 至 32 个字符，可包含下划线或连字符。
3. 下次直接从 3090 登录。第一次进入会自动创建个人容器和卷。已停止的工作区会唤醒，已就绪的工作区直接复用。进入后地址为 `http://w-<工作区 UUID>.localhost:3090/`。工作区按浏览器来源分开，切换账号请用侧栏左下角「退出登录」。
4. 若要体验第二个人，另发 `npm run platform -- invite demo-2`，在另一份浏览器用户配置或无痕窗口中启用。两个标签页共享当前浏览器的登录身份。

启用文件含一次性凭据，有效期 24 小时。未启用时重新邀请同一账号会使旧链接失效，已启用的账号不能用邀请重置密码。不要把凭据、部署文件、测试记录或员工资料提交到 Git。这里不自动复制旧账号、文档或模型密钥。登录和 Word 编辑无需模型密钥，真实对话依赖另行接入的模型服务。

## 为个人工作区启用模型

当对话提示 `MISSING_CREDENTIAL` 且模型列表为空时，先核对该工作区是否已获得模型授权。普通员工无法管理服务商凭据。管理员从宿主机执行以下操作。启用前应确认费用承担方和允许向 DeepSeek 发送的内容。

1. 请员工先登录一次并进入工作区，确认 `npm run platform -- status` 中该账号状态为 `ready`。
2. 选择一个已获授权的凭据源。`platform` 使用 `.local/platform/<stack>/.credentials.yaml`，`local-dsh` 使用本机 `~/.dsh/.credentials.yaml`。两者均按 DSH 的凭据格式读取 `DEEPSEEK_API_KEY`，不自动回退到其他来源。凭据只保留在宿主，不要粘贴到对话或命令行。
3. 员工保存编辑并结束当前任务后，按需执行下方一条启用命令。`--restart` 只重启该员工的个人容器，保留原卷。省略该选项可以推迟重启。首次启用时还会重新加载宿主调度器。

```powershell
# 使用新平台专用的宿主凭据
npm run platform -- model demo platform --restart
# 或由管理员明确批准使用原本机 DSH 凭据
npm run platform -- model demo local-dsh --restart
```

4. 从 [统一入口](http://127.0.0.1:3090/) 重新进入后，在输入框下方查看模型，用不含业务信息的短消息验证。之前失败的消息不会自动重发。
5. 撤销时使用 `npm run platform -- model demo off`，后续模型请求立即失去授权。工作区在线时可以加 `--restart` 重新加载原配置。撤销不会追回已发送的请求。

[本机模型代理](../../apps/scheduler/src/model-relay.mjs) 仅监听 `127.0.0.1`，需要 Docker Desktop 能通过 `host.docker.internal` 到达宿主回环端口。每次请求都核对授权、员工状态、工作区和个人卷。代理只转发 DeepSeek Messages 对话到固定的官方地址。会话可包含工具结果或附件内容，真实调用可能产生费用。此版本不单独代理 Files API、搜索和管理接口。个人容器内的程序可使用本人的模型授权。上游 API 密钥保留在宿主。托管模型配置关闭 DSH 增量会话日志上传。

## 管理后台与预算

宿主机上运行 `npm run platform -- admin`，打开打印路径中的 HTML 文件并点击「进入管理后台」。管理页单独绑定本机回环端口，入口 15 分钟内有效一次，管理员会话最长 1 小时。管理员身份来自宿主命令行权限。员工登录、容器内的普通账号和内部 DSH 管理员均无权登录后台。重启调度器后需要重新生成入口。管理端复用 DSH 主题样式，支持折叠导航、明暗切换与窄屏列表。

- 「员工」可生成 24 小时有效的启用链接、停用和恢复账号。停用会撤销登录并停止本人的容器。恢复后仍须重新登录。已有模型授权在账号恢复时重新可用，如需要长期撤销请单独关闭授权。
- 「模型用量」中授权、模型范围和预算分别配置。可限定 Flash、Pro 或两者。预算留空时不设月上限，填 0 暂停本月后续调用。等效命令为 `npm run platform -- budget demo 100.00 flash`，`npm run platform -- budget demo off all` 移除月上限并允许两种模型。预算设置不会授予模型凭据。
- 「运行资源」显示实例、内存、CPU 和进程采样，可调整运行上限、并行启动数、休眠时间及每人存档容量。降低上限不终止运行中的任务。「操作记录」显示最近 100 条服务事件，不显示聊天正文或密钥。

[费用计算](../../apps/scheduler/src/usage.mjs) 采用 2026-12-14 核对的 [DeepSeek 人民币价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。按北京时间自然月和员工统计。按工作日时段估算高峰价格，未单独维护法定节假日日历，实际费用请核对服务商账单。每次请求先锁定该员工额度，按完整上下文上限和请求的最大输出预留高峰费用。预算过低时即便短问题也可能无法发送。收到完整用量后按普通输入、缓存命中与输出结算。上游拒绝请求时释放预留，无法确认实际用量时当月保守保留。只记录模型名、时间、状态、用量、估算和归属，不记录请求或回复正文。

## 运维命令

| 命令 | 效果 |
|---|---|
| `npm run platform -- build` | 构建 `workthink-managed:stage2.1` 和 `workthink-control:stage2.1`，不替换正在使用的个人容器 |
| `npm run platform -- up` | 构建镜像，启动数据库，初始化或复核表结构，启动网关，检查本机可达性并启动调度器 |
| `npm run platform -- up --no-build` | 使用已构建的镜像启动或恢复。调度器已在线时复用它 |
| `npm run platform -- restart-scheduler` | 更新宿主调度器代码后，只重启调度器。现有容器、网关、数据库和登录保持运行 |
| `npm run platform -- status` | 查看当前部署的入口、调度器、员工启用状态、工作区状态、代次和最近错误 |
| `npm run platform -- disable demo` | 停用、撤销该员工全部登录，断开实时连接，调度器停止该员工的容器 |
| `npm run platform -- enable demo` | 允许重新登录。已经撤销的登录不会恢复 |
| `npm run platform -- stop` | 等待调度器退出，停止个人容器、网关和数据库，保留所有持久卷 |

`stop` 会中断正在运行的任务。请先保存编辑并结束任务。退出浏览器或退出登录只结束访问，不主动终止个人容器里的长任务。关闭 Docker Desktop 或重启电脑后，运行 `up --no-build` 恢复。

新部署默认最多运行 6 个工作区、同时启动 3 个，调度器根据 Linux 可用内存暂缓启动。默认北京时间周一到周五 9 时至 18 时空闲 120 分钟后休眠，其他时段 30 分钟。有人等待时会优先回收空闲满 5 分钟的容器。调度器核对 DSH 会话、后台进程、模型请求、文件传输与归档状态。活动上报过期、正在工作、存档尚未完成或发生错误时保留容器。进入待休眠后至少再等 8 秒复查，期间新活动取消休眠。再次进入复用原卷。只保存已落盘内容，关闭网页前请保存未提交的编辑。

首次启动时可用 `WORKTHINK_STACK` 与 `WORKTHINK_PLATFORM_PORT` 创建另一套独立数据。例如在新的 PowerShell 窗口运行以下命令。

```powershell
$env:WORKTHINK_STACK = 'trial'
$env:WORKTHINK_PLATFORM_PORT = '3091'
npm run platform -- up --no-build
npm run platform -- invite trial-01
```

同一部署固定使用第一次记录的端口。保留相同的 `WORKTHINK_STACK` 才能操作相应部署，默认值为 `dev`。不同部署共用本机镜像标签，拥有不同的密钥、数据库、容器、私网和个人卷。3080 保留给原服务。

## 运行边界

| 位置 | 职责与数据 |
|---|---|
| [平台入口](../../apps/platform/src/server.mjs) | 员工入口只监听控制网络的 IPv4，经 Docker 发布到本机回环地址。内部活动与归档接收端监听容器私网 3091，不发布至宿主。没有 Docker 控制套接字或员工数据卷 |
| [元数据](../../apps/platform/src/schema.sql) | PostgreSQL 保存员工 UUID、加盐密码摘要、工作区及卷引用、登录会话、一次性凭据摘要、调度状态和事件。数据库端口随机分配并仅绑定宿主回环地址 |
| [宿主调度器](../../apps/scheduler/src/worker.mjs) | 后台 Node 进程持有部署级 PostgreSQL 锁。它通过本机 Docker CLI 启停个人环境。只有调度器能登记卷并发布实例地址 |
| [个人环境](../../apps/scheduler/src/docker.mjs) | 每人一个专属桥接网络、一个容器和一个命名卷。普通用户运行，根文件系统只读，默认 2 个 CPU、2 GiB 内存、512 个进程，不向宿主发布个人端口 |
| [原生工作台](../../plugins/office-ui/client.js) | 沿用 DSH 原生页面、办公示例和侧栏。托管环境通过原生扩展位增加退出、重连及交付卡片下载 |
| [文件存档](../../apps/platform/src/files.mjs) | PostgreSQL 保存原件和每次交付时的不可变副本。按归属和完整批次下载。同名交付按采集顺序重试。无快照的旧卡片请核对工作文件后重新发布 |
| [管理后台](../../apps/admin/src/server.mjs) | 由宿主调度器启动的独立回环站点，管理身份和员工会话分开 |

`.local/platform/<stack>/deployment.json` 包含本次部署的数据库及内部账号派生密钥。密钥、PostgreSQL 元数据卷和各员工的个人卷需要一并保护和备份。个人卷挂在 `/home/workthink`，包含 DSH 数据、个人文件、默认虚拟环境和安装的命令行工具。不要向个人容器挂载宿主目录、公司共享凭据或 Docker 套接字。容器里的第三方包能读写本人的可访问资料。

## 登录与恢复

- 如果 Docker 巡检暂时失败，平台撤下路由并保留运行名额。后续巡检核对原容器、启动时间、卷和私网后恢复路由。停用账号后即使马上恢复，也会先完成原进程的停止。
- 登录凭据由平台核验，浏览器持有 `HttpOnly`、`SameSite=Strict` 的主机专用 Cookie。平台会话最长 12 小时。平台密码不进入 DSH。调度器在第一次创建个人环境时完成内部管理员初始化，以普通员工身份核验会话列表。
- `POST /platform/workspace/ensure` 只接受空对象，从登录会话定位工作区。并发进入通过数据库行锁合并为一次启动。`GET /platform/workspace` 仅读取状态。调度器最多并行启动三个个人环境，启动期间续租，进程重启可接手到期的启动请求。
- 工作区就绪后，浏览器用 45 秒内有效的一次性表单凭据完成跨来源切换。网关按登录会话、工作区和启动代次维护内部 Cookie。它验证 HTTP 与 WebSocket 的来源及登录状态，重新建立上游身份，拒绝外部建号、内部管理和配对入口。禁用、过期或代次变化会使旧连接失效。
- 调度器检查容器、挂载、私网、资源上限及归属标签。每次新建容器时重新解析本机镜像标签。若构建恰好移除了刚查到的镜像，调度器会核对新 ID 并重试一次。已登记且 ID 未变的容器沿用原镜像，不会在工作中被自动替换。
- 进程异常停止后，原标签页可以选择「重新进入工作区」。容器丢失且卷完整时，下一次进入从原卷重建。暂停期间原标签页可能短暂显示连接错误。重新进入无法恢复未落盘的编辑或已经终止的进程。

## 文件记录

员工可在左下角查看原件和交付成果，按版本下载。托管插件在个人环境采集 DSH 文件附件和 `present` 交付事件，将快照暂存在个人卷，传给未公开的网关接口。接口核对工作区、容器 IP、代次及专用凭据。文件按内容摘要校验，重复发送同一事件不会增加版本。整批文件齐全后才进入历史列表，支持带身份校验的分段下载。上传同名同内容的原件只保留一份。普通文件单份最大 64 MiB，默认每人 1024 MiB。工作副本编辑不会自动替换旧的交付版本。

归档异常时保留工作副本和旧版本。先核对文件大小及存档额度，再查看个人卷内的 `.workthink/archive-outbox`。暂存上传失败会重试。若有 `capture.error`，应核对丢失的交付并重新发布，在维护窗口确认资料完整后处理标记。早于本次升级的交付无法追溯当时的文件字节。

## 停机备份与升级

备份含 PostgreSQL 业务数据、存档文件及所有登记的个人卷。需要同时保护 `.local/platform/<stack>/deployment.json`，密钥丢失会导致备份无法解密。将密钥与加密备份分开保管。宿主上游密钥、登录会话、邀请及外部模型授权不随副本启用。原地升级保留原宿主授权文件。

```powershell
npm run platform -- stop
npm run platform -- backup
npm run platform -- verify-backup <备份编号>
npm run platform -- up --no-build
```

备份位于 `.local/platform/<stack>/backups/<备份编号>/`。执行 `npm run platform -- restore <备份编号> recovery 3092` 可校验并恢复到一个新的、尚未使用的部署，拒绝写入既有部署。恢复后在新终端选择 `$env:WORKTHINK_STACK='recovery'` 并运行 `npm run platform -- up --no-build`。验证原账号、历史、个人文件和工具后，按需重新授权模型。

已有部署需要更换个人镜像时，先让员工保存并结束任务。在运行状态下依次执行以下命令。`upgrade` 会停机，创建并校验加密备份，然后保留旧容器并通过相同个人卷启用新容器。切换期间页面会断线。

```powershell
npm run platform -- build
npm run platform -- check-upgrade
npm run platform -- upgrade
```

若需回到旧容器和网关镜像，先保存并结束任务，再执行 `npm run platform -- rollback <升级备份编号>`。回退保留升级后新增的文件和数据库记录，宿主调度器仍使用当前源码。保留旧镜像、旧容器和对应的备份目录。若需要恢复到备份时点，另用新部署执行 `restore`，不要覆盖原卷。

升级改名或回退中断时，可以用同一备份编号继续回退。命令根据原容器 ID 识别尚未改名、已改名和已恢复的工作区，核对元数据卷后按需启动数据库。若归属不符，请保留现场并核对部署。运行 `node tests/e2e/platform-interruption.mjs` 可在独立测试项目复测巡检超时、停用后快速恢复、两次改名间的中断和数据库停机。

## 故障处理

| 现象 | 处理 |
|---|---|
| 调度器离线 | 核对 Docker Desktop、数据库和 `.local/platform/<stack>/scheduler.log`，再执行 `up --no-build` |
| 账号未启用或启用链接过期 | 用原账号重新发出邀请。已启用账号走普通登录 |
| `volume_missing`、`identity_mismatch`、`volume_mismatch` | 暂停接入。按元数据和备份核对卷名及归属，不得把空卷当作老用户资料 |
| `account_check` | 内部普通员工或会话检查失败。核对个人卷、部署密钥和 DSH 版本，避免重新初始化旧数据 |
| `image_missing` | 本机缺少个人镜像，运行 `npm run platform -- build` 后重试进入工作区 |
| `image_changed` | 容器 ID 与登记记录不符，且镜像与当前版本也不符。先核对部署版本和备份，再在维护窗口处理 |
| `startup_timeout`、`docker_failed` | 核对 Docker 资源、私网和启动日志，再从入口选择重试 |

## 验收与尚未覆盖的范围

```powershell
npm run test:platform
npm run platform -- build
npm run test:platform:web
npm run test:platform:model
```

[端到端测试](../../tests/e2e/platform.mjs) 使用随机项目、临时数据库、模拟账号、原生 Chrome 和离线模型适配器。可通过 `WORKTHINK_BROWSER=msedge` 切换到 Edge。测试不使用业务资料或真实模型密钥。截图保存在忽略目录 `output/playwright/platform/`。

1. 从同一入口登录两个普通员工，确认多次并发进入合并、跨账号 HTTP 与实时连接被拒绝、一次性凭据不可重用。
2. 在侧栏浏览测试页并保存 Word，上传含 25、75 和 −13 的 CSV。真实 Bash 安装离线 Python 示例包，读取附件，生成合计为 87 的汇总表。由浏览器下载并对照个人卷中的内容。
3. 停止、唤醒、移除测试容器并保留卷，检查原账号、会话、文件与工具。停用账号及切换账号时检查旧连接和旧数据。模拟已登记卷丢失，确认拒绝空白重建。最后重启整套平台并复查资料。

`test:platform:model` 在独立部署内使用合成凭据与本地流式回复，验证真实 DSH 模型适配器、员工授权、容器重载及撤销。测试不验证真实账号余额和模型服务的可用性。

更多命令和实测见[第二阶段验收记录](phase-2.md)。本机试点未覆盖企业 SSO、正式域名和 TLS、企业工具凭据代理、网络出口策略、异地备份和持续生产容量。个人网络仍允许工具访问依赖源。生产上线前需要单独评估这些边界，不能将本机端口直接开放为企业服务。

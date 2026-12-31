# workthink 版本状态与后续计划

以下分别记录准备中的版本、正式发布基线和历史部署情况。实际运行版本请核对部署目录、提交与镜像摘要。

[系统架构](architecture.md) · [管理员操作](phase-4.md) · [升级与恢复](platform.md#停机备份与升级) · [遗留问题](#遗留问题) · [后续开发计划](#后续开发计划)

**v0.2.0 已整理为正式版本基线。** 在 v0.1.0 第四阶段管理后台与授权体系之上，主分支已完成 Linux 原生 Office 编辑与恢复、WorkThink 品牌与浮岛壳层、HTTP 模型服务与一键发现、托管模型参数与原生压缩、Linux 内网 HTTPS 入口、旧版账号迁移，以及托管员工默认「工作区内修改」和 Landlock 沙箱预检。已有运行环境切换到 v0.2.0 时按完整镜像升级流程执行并先跑 `platform doctor`。

## 版本与部署

| 核对对象 | 版本或状态 | 说明 |
|---|---|---|
| 本机 3090 试用（2026-12-30） | [#81](https://github.com/LaneYue/enterprise-agent-platform/issues/81) 分支构建，基于 `3044314` 和本地改动 | 已原地更新 [BetterOffice 侧栏](office-editor.md)。Word 和 Excel 默认单行简约工具栏，可切换专业模式或隐藏。Word 选中文字后可直接调整格式或点「AI 编辑」原地改写。底栏支持缩放，Word 可翻页和跳转。独立恢复、跨版本升级与回退演练通过。升级后核对了登录页、调度器、中继和全部登记卷。保留原容器及加密备份。 |
| 准备中，尚未发布 | v0.3.0 | 基于主线 `7c05a83` 整理[本次变化](../../CHANGELOG.md)。[发布流程](release.md)包含从 v0.2.0 升级和回退的隔离演练。 |
| 当前正式发布基线 | [v0.2.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.2.0) | 2026-12-22 发布，整合 [PR #10](https://github.com/LaneYue/enterprise-agent-platform/pull/10) 至 [PR #53](https://github.com/LaneYue/enterprise-agent-platform/pull/53)。根 `package.json`、各工作区及 Docker 镜像标签统一升至 `0.2.0` / `v0.2.0`。 |
| 网关与个人镜像（v0.2.0） | `workthink-control:v0.2.0`、`workthink-managed:v0.2.0` | 由[部署定义](../../apps/scheduler/src/deployment.mjs)自动读取根 `package.json` 版本号生成。旧版本升级时自动保留 `retained-<sha256>` 标签用于回退。 |
| 第四阶段历史基线 | [v0.1.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.1.0) · [07d9515](https://github.com/LaneYue/enterprise-agent-platform/commit/07d9515cd6913964bc7d03b146afbc822a8a7b4a) | [PR #6](https://github.com/LaneYue/enterprise-agent-platform/pull/6) 已合并，[主任务 #5](https://github.com/LaneYue/enterprise-agent-platform/issues/5) 已关闭。 |
| 历史试点记录（2026-12-16） | 本机 3090 曾运行 `85edab0` 与 `v0.1.0` 镜像 | 仅作为早期单机核对留档；切换至 `v0.2.0` 时须按[版本核对与切换](platform.md#版本核对与切换)核对实际进程目录、镜像摘要与加密备份。 |

### 版本号与发布约定

- **语义化版本**：采用 `v<主>.<次>.<修订>`。包含新功能、界面壳层或默认权限/配置变化时递增次版本（如 `v0.2.0`）；仅包含向后兼容的问题修复或补丁时递增修订号（如 `v0.2.1`）。
- **版本号与联动校验**。平台版本取自根 [package.json](../../package.json)。发布时同步更新 `apps/platform`、`apps/scheduler`、`dsh`（含 `@workthink/office-ui` 依赖）、`plugins/office-ui` 与 `package-lock.json`。[deployment.mjs](../../apps/scheduler/src/deployment.mjs) 自动派生 `workthink-managed:v<version>` 和 `workthink-control:v<version>`。当前源码的[兼容 bundle](../../plugins/office-ui/package.json)分别固定七个功能包的版本，调整某个包时同步更新其版本、bundle 依赖和锁文件。用 `npm run test:platform` 与 `npm test` 校验。
- **运行态核对**：镜像标签本身不足以替代运行态追溯。核对或切换运行环境时，仍须同时记录 Git 标签/提交、Docker 镜像 `sha256`、宿主调度器运行目录和升级加密备份编号。

**排查早期 3090 诊断日志时先看版本。** [85edab0 到 a507350 的差异](https://github.com/LaneYue/enterprise-agent-platform/compare/85edab0355755458c841f171e0c4d7783248014d...a5073506c9c5d1901cdd026a9c3a1ed31bf51fde)包含三处诊断修正。旧版可能把无效用量后的正常关闭记为断流，把异常的 `choices` 结构记为传输错误，或在下游受阻时把尚在缓冲区的结束帧算作已转发。解读旧记录要结合结束帧、用量台账和员工实际收到的结果。升级不会改写历史日志。

## 已验收的能力

| 工作路径 | 已验证的结果 | 证据及边界 |
|---|---|---|
| 员工工作区 | 原生会话、附件、右侧文件与 Word 及浏览器面板、独立容器内装包和运行脚本、跨会话技能包、定时唤醒和整批交付 | [办公技能](phase-3.md) · [交付与恢复](delivery.md)。个人技能包只供本人使用，团队共享采用经审核的单文件版本。 |
| 管理与授权 | 按个人、部门、用户组和全员下发模型、团队技能、数据表及只读 MCP 工具。支持模型默认值、授权来源、撤权、审计和备份恢复 | [第四阶段手册](phase-4.md)。平台统计 Token，缺失用量单列。无金额预算或 Token 总量上限。 |
| 第四阶段回归 | [31 组常规回归](https://github.com/LaneYue/enterprise-agent-platform/pull/6#issuecomment-7769337381)完成，保留初次失败及复验结果。20 名合成员工分批使用 6 个工作区名额，核对 60 份文件和各自实时标识 | [离线负载测试](phase-4.md#20-人离线交付实测)。没有测量 20 个工作区同时运行的生产吞吐量。 |
| 中继诊断 | 最终审阅提交 `d92d1ea` 通过平台 112 项、工作台 32 项、双协议和模拟断流端到端测试。模拟上游连续断开 6 次，DSH 原生重试 5 次后停止 | [审阅记录](https://github.com/LaneYue/enterprise-agent-platform/pull/10#issuecomment-7777974488) · [诊断与复现](platform.md#模型断流诊断)。这组测试与第四阶段发布回归使用不同版本和统计单位。 |
| v0.2.0 办公与平台增强 | Linux x64 原生 Office（DOCX/XLSX/PPTX）编辑、缩放、纸张边界与冲突恢复；WorkThink 统一品牌与浮岛分栏壳层；HTTP 模型服务、可用模型发现与请求网络校验；托管模型推理强度、文档视觉与原生压缩；Linux 内网 HTTPS 入口、旧版账号迁移与个人应用；托管员工默认「工作区内修改」、简洁会话偏好与 `platform doctor` Landlock 预检 | 见 [编辑指南](office-editor.md)、[个人应用](apps.md)、[平台手册](platform.md) 与 [管理手册](phase-4.md)。PR #10 至 PR #53 已合入主分支。 |

### 真实断流的证据边界

真实供应商合成测试共 10 次，9 次收到协议结束标记，1 次在响应头到达前发生连接重置。达到 32,768 Token 的一次请求返回 `length` 与 `[DONE]`。另一次在 3090 通过员工页面核对了连续 480 行合成输出，未触发重试。

历史长任务中，部分请求返回 HTTP 200 后没有完整用量。当时缺少分段诊断。模拟断开可以重现类似症状，真实上游在 HTTP 200 后断开的原因仍未确定。再次发生时，用请求 ID 关联宿主诊断和用量台账，核对 UTC 时间、首个错误、末包与结束帧，再与供应商或网络侧记录比对。不要仅凭耗时、用量缺失或状态码归责。

## 遗留问题

| 跟踪项 | 已知情况 | 关闭前需要验证 |
|---|---|---|
| [#8 高负载诊断与安全复工](https://github.com/LaneYue/enterprise-agent-platform/issues/8) | 曾出现网关返回 200、调度器与中继离线。网络地址池不足已独立复现并支持专用网段。高占用与进程退出间的因果关系仍待查。 | 分别模拟 Docker 超时、数据库断连和连接池饱和。分项显示健康状态，维护期间禁止抢占，恢复后仅有一个有效调度器，任务和交付无重复。分列登记卷、待切换容器、待恢复在线工作区数量。 |
| [#9 月报分页与文件名](https://github.com/LaneYue/enterprise-agent-platform/issues/9) | 三份成果可重开且核算一致。本机渲染时汇总表末列和图表跨页，旧用例还依赖固定文件名。 | 汇总数值与完整图表在同页，长明细纵向分页并重复表头。按账号和新批次核验三种格式，接受带期间的名称，拒绝错批、缺件、重复格式和内容不符。 |
| [#7 复杂文档专项验收](https://github.com/LaneYue/enterprise-agent-platform/issues/7) | 历史任务在原会话续做后交付成功。31 张表中 18 张严格比对一致，其余差异涉及业务口径、格式与顺序。业务内容尚未全部通过。 | 用合成工作簿和空白模板验证状态、缺失来源、编码、时间精度与单位、分组及 Word 目录。分别报告计算与展示差异。验证恢复后不重发原任务、不重复交付。 |

**#7 按需专项复测。** 日常回归优先使用合成材料，必要时离线核对已有交付件。更换模型、调整长任务恢复或文档规则且现有样例不足以判断时，再按授权范围评估真实复测。日常提交、合并和部署无需重复运行真实双附件任务。

## 后续开发计划

以下是建议顺序。上述三个 Issue 继续独立跟踪，后续企业接入尚未排期。

1. **将现有运行环境对齐至 v0.2.0。** 核对实际进程与发布目录，确认工作区空闲后依次执行 `platform build`、`platform doctor`、`platform check-upgrade` 与 `platform upgrade`，保留旧镜像与升级备份编号以便回退。验证授权、卷、历史文件、原生 Office 与合成消息。
2. **先解决运行故障的定位和恢复。** 按 #8 在隔离环境演练，逐项检查网关、管理站点、调度器和中继。验证停机维护、撤权和恢复不会竞争。保留真实断流所需的脱敏证据。
3. **改进员工拿到的文件。** 按 #9 修正打印模板和文件名验收，按 #7 建立可重复的合成文档比较用例。交付完整性、内容正确性和打印呈现分别验收。
4. **准备扩大试点。** 先确定企业身份、域名与 HTTPS/WSS、网络出口和异地恢复方案。选择一个只读业务应用验证账号绑定、分组授权、撤权和审计。写回、外发及多宿主调度分别设计与验收。详见[目标架构](architecture.md#目标架构)。

### 更新这份记录

代码合并时更新功能基线、验证范围和遗留项。部署完成后另行核对实际进程、镜像和恢复结果，再更新部署行。记录公开的提交、标签、合成结果与 Issue 链接。账号、密钥、原始材料、对话、运行日志和备份标识留在本机。

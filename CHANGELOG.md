# WorkThink 更新日志

## v0.3.0（未发布）

- 管理员可创建或导入带脚本、模板和参考资料的**企业技能包**，按版本下发、升级或回退。员工从「技能库 → 团队共享」使用。[#66](https://github.com/LaneYue/enterprise-agent-platform/pull/66)
- 更新员工登录页。**管理后台固定使用 3080 端口**，支持独立管理员账号和可选的内网 HTTPS 入口。[#63](https://github.com/LaneYue/enterprise-agent-platform/pull/63) · [#69](https://github.com/LaneYue/enterprise-agent-platform/pull/69)
- **Word 默认直接编辑**，可按文档切换修订和标记显示。修复 Excel 缩放滚动后选框错位，以及交付后任务仍显示「进行中」的问题。[#55](https://github.com/LaneYue/enterprise-agent-platform/pull/55) · [#57](https://github.com/LaneYue/enterprise-agent-platform/pull/57) · [#72](https://github.com/LaneYue/enterprise-agent-platform/pull/72)
- 个人容器支持**出站代理和直连地址配置**。原有 `office-ui` 拆分为六个插件，保留旧配置入口，支持在兼容镜像之间单独回退插件。[#62](https://github.com/LaneYue/enterprise-agent-platform/pull/62) · [#76](https://github.com/LaneYue/enterprise-agent-platform/pull/76)

升级时请同时更新宿主调度器、网关和个人镜像。详见[升级与回退手册](docs/development/platform.md#停机备份与升级)。

## [v0.2.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.2.0) · 2026-12-22

新增 Linux x64 原生 Office 编辑、员工端内网 HTTPS、旧版账号迁移、模型发现与上下文压缩。托管员工默认使用「工作区内修改」，支持 Landlock 沙箱预检。

## [v0.1.0](https://github.com/LaneYue/enterprise-agent-platform/tree/v0.1.0) · 2026-12-16

内部试运行版提供管理后台、组织授权、个人技能包、批次交付、Token 统计和加密备份恢复。

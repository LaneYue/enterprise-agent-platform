# 第三方组件与版本

项目以依赖声明和锁文件引入官方运行时及社区插件。仓库只保存本项目源码、品牌资源和必要的兼容差异。安装后的第三方代码、办公引擎、个人数据和密钥均不随源码提交。

| 组件 | 固定版本 | 作用 |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1) | `0.3.0-rc.1` | 原生 Web、会话与 Agent |
| [DSH 官方应用](apps.md) | `0.3.0-rc.1` | 飞书、企业微信、钉钉、腾讯会议、Notion、腾讯文档、Linear。通过锁文件引入，个人工作区按需启用。飞书 CLI 的安装脚本还需 curl、根证书和上游二进制下载源。 |
| [PostgreSQL](https://www.postgresql.org/) | `16-alpine` 镜像 | 本地统一入口的账号、工作区、会话与事件 |
| [node-postgres](https://node-postgres.com/) | `8.23.1` | 统一入口和调度器连接 PostgreSQL |
| [dsh-login](https://github.com/islibaodong/dsh-login) | `0.3.26` | 本地登录与账号管理 |
| [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) | `0.34.1` | 文件面板、编辑器注册 |
| [SuperDoc 侧栏插件](https://github.com/chendefine/dsh-sidebar-superdoc-docx) | `0.1.0` | DOCX 编辑与保存 |
| [SuperDoc](https://www.superdoc.dev/) | `2.10.0` | 编辑器 |
| [DOCX Engine](https://docs.superdoc.dev/resources/docx-engine-license) | `0.9.0` | 文档引擎 |
| [DSH Office Kit](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/packages/document/office-kit) | `0.3.0-rc.1` | Web 已加载的官方 Office 服务 |
| [DeepSeek LibreOffice Kit](https://github.com/deepseek-ai/dsh-libreoffice-kit/blob/master/README.zh.md) | Node 接口 `0.2.5`、平台引擎 `0.2.4` | 可选原生编辑、页面绘制和原格式导出 |

[平台依赖](../../apps/platform/package.json)在同一锁文件中固定 `@modelcontextprotocol/client`、`@modelcontextprotocol/server` 2.2.0、`undici` 8.12.4、`pg` 8.23.1 和 `yaml` 2.9.1。MCP 客户端用于服务端发现及只读调用，连接参数不会下发给个人 DSH。

**生产使用前需核对授权。** 编辑器与引擎适用不同许可。参见 [SuperDoc 侧栏插件的第三方说明](https://github.com/chendefine/dsh-sidebar-superdoc-docx#license) 及 [DOCX Engine 原始许可](https://docs.superdoc.dev/resources/docx-engine-license)。内部测试通过不能代替公司对实际部署范围、再分发和商业用途的评估。

平台账号由本地 PostgreSQL 管理，个人实例中的普通账号与工具由 DSH 及登录插件提供。当前仅提供本机回环试用。请勿将共享实例作为已经完成账号间文件、进程和实时消息隔离的服务对外开放。

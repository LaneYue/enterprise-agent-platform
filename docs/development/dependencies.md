# 第三方组件与版本

项目以依赖声明和锁文件引入官方运行时及社区插件。仓库只保存本项目源码、品牌资源和必要的兼容差异。安装后的第三方代码、办公引擎、个人数据和密钥均不随源码提交。

| 组件 | 固定版本 | 作用 |
|---|---|---|
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1) | `0.3.0-rc.1` | 原生 Web、会话与 Agent |
| [DSH 官方应用](apps.md) | `0.3.0-rc.1` | 飞书、企业微信、钉钉、腾讯会议、Notion、腾讯文档、Linear。通过锁文件引入，由管理员统一下发和撤回。 |
| [预装的应用程序和技能](../../infra/docker/preinstall-cli.py) | lark-cli 1.0.100、wecom-cli 1.3.4、dws 1.0.71、tmeet 1.1.3 | 员工镜像复用 npm 提供的三个程序及飞书内嵌指南。钉钉按固定发布包校验 SHA-256。企业微信和腾讯会议使用固定提交，按 DSH 的筛选规则校验指南和许可证的路径、总字节数及内容摘要，允许 GitHub 重新压缩归档。需要 curl、根证书和上游下载源。 |
| [PostgreSQL](https://www.postgresql.org/) | `16-alpine` 镜像 | 本地统一入口的账号、工作区、会话与事件 |
| [node-postgres](https://node-postgres.com/) | `8.23.1` | 统一入口和调度器连接 PostgreSQL |
| [dsh-login](https://github.com/islibaodong/dsh-login) | `0.3.26` | 本地登录与账号管理 |
| [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) | `0.34.1` | 文件面板、编辑器注册 |
| [BetterOffice](https://github.com/openooxml/betteroffice/tree/v0.8.1) | DOCX、XLSX 核心与 React 组件及语言包 `0.8.1`，字体包 `0.6.2` | 浏览器编辑、文档读写与选区操作 |
| [React](https://react.dev/) 与 [Vite](https://vite.dev/) | React 与 React DOM `18.3.1`，Vite `7.3.8` | 构建侧栏编辑器和本地 Worker 资源 |
| [DSH Office Kit](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/packages/document/office-kit) | `0.3.0-rc.1` | Web 已加载的官方 Office 服务 |
| [DeepSeek LibreOffice Kit](https://github.com/deepseek-ai/dsh-libreoffice-kit/blob/master/README.zh.md) | Node 接口 `0.2.5`、平台引擎 `0.2.4` | 可选原生编辑、页面绘制和原格式导出 |

[平台依赖](../../apps/platform/package.json)在同一锁文件中固定 `@modelcontextprotocol/client`、`@modelcontextprotocol/server` 2.2.0、`undici` 8.12.4、`pg` 8.23.1 和 `yaml` 2.9.1。MCP 客户端用于服务端发现及只读调用，连接参数不会下发给个人 DSH。

**构建和分发。** `npm run setup` 会构建侧栏资源，也可单独运行 `npm run build:office`。个人镜像在构建阶段生成同一份资源。随版本保留 [BetterOffice 许可](https://github.com/openooxml/betteroffice/blob/v0.8.1/LICENSE)、NOTICE、字体及第三方声明。构建产物中的 `plugins/office-editor/dist/licenses.txt` 可从员工工作区相对路径 `./workthink/office/better/licenses.txt` 查看。

平台账号由本地 PostgreSQL 管理，个人实例中的普通账号与工具由 DSH 及登录插件提供。当前仅提供本机回环试用。请勿将共享实例作为已经完成账号间文件、进程和实时消息隔离的服务对外开放。

# workthink

基于 DeepSeek Harness 的本地办公助手。保留原生会话、附件、提问、审批和历史。右侧可以查网页、浏览工作区文件和编辑 Word 文档。新会话提供「分析数据」「整理表格」「撰写文档」三个示例，点击只填入草稿，用户可以修改、撤销或发送。

**当前阶段为本地开发与试用。** 默认只监听本机回环地址。多人数据隔离、统一身份、企业工具授权与受控计算仍需单独实现和验收。请先使用模拟材料。

## 快速开始

需要 Node.js `^24.22.3 || >=26.13.1` 和 npm。已在 Windows 的 Node.js 24.22.3、npm 11 上验证。首次安装需能访问 npm 官方源。

```sh
npm ci
npm run setup
npm run doctor
npm start
```

访问 [workthink](http://127.0.0.1:3080/)。首次使用独立目录时，按页面引导创建管理员账号。已有数据的环境如果意外出现初始化页，请停止操作并检查数据目录。首次使用真实模型前，由管理员在受信环境中配好模型服务。只测试界面、登录和 Word 编辑无需模型密钥。

### 试用官方 Office 引擎

在支持原生编辑的 Windows 或 macOS 主机上完成上述安装后，使用 `npm run start:office` 启动。已在运行的实例应先保存工作并停止。默认的 `npm start` 仍保留 SuperDoc。Linux 环境沿用原有 Word 编辑和表格、幻灯片预览。

在文件树或对话交付卡中打开 `.docx`、`.xlsx`、`.pptx`。在 Word 里选中文字，在浮框写下要求，按回车或点圆形勾选键发送。Ctrl+Enter 可把选区带入对话草稿。Agent 改完自动保存，包括当前文档已有的手动编辑。对话列出原文、修改后内容和修改说明，右侧临时高亮改写范围。点击其他区域可收起高亮，点「定位修改」可再次查看。继续编辑前可点工具栏的「撤销改写」恢复并保存。建议先用副本试用。详见[原生编辑试用指南](docs/development/office-editor.md)。

### 试用一个任务

1. 打开新会话，添加一份模拟表格，点击「整理表格」并按需要修改草稿。
2. 发送后核对处理规则与输出。模型调用、生成文件的能力与所选模型及可用工具相关。
3. 点击右上角的文件入口，选择工作区里的 `.docx`。编辑时先用副本，点击「保存」会写回该文件。
4. 需要查资料时，展开右侧栏，点击「浏览器」并输入网址。已打开文件时可通过「+」新建浏览器标签。员工模式下，点击对话里的普通网页链接默认在侧栏打开。切回网页时页面可能重新加载，长表单或限制嵌入的站点请用工具栏的「在系统浏览器中打开」。
5. 停止服务时在终端按 `Ctrl+C`。下次运行 `npm start` 可继续使用相同的账号与工作区。

## 本地选项

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `WORKTHINK_HOME` | 用户主目录下的 `.workthink` | 独立的数据目录，必须为绝对路径 |
| `WORKTHINK_PORT` | `3080` | 本机监听端口，范围 1024–65535 |
| `WORKTHINK_MODE` | `employee` | 员工界面。`developer` 保留更多原生工具入口 |
| `WORKTHINK_OFFICE_EDITOR` | 未设置 | `native` 试用官方引擎，等效于 `npm run start:office`。未设置时保留原编辑器 |
| `WORKTHINK_EXISTING_WEB` | 未设置 | 值为 `1` 时检查并叠加兼容的旧 Web 配置，详见开发指南 |

如果已启动，请使用现有页面。同一份运行数据只能交给一个进程使用。需要并行测试时，在 PowerShell 中另设数据目录和端口。

```powershell
$env:WORKTHINK_HOME = Join-Path $HOME '.workthink-dev'
$env:WORKTHINK_EXISTING_WEB = '0'
$env:WORKTHINK_PORT = '3081'
npm run setup
npm start
```

## 验证

```sh
npm test
npm run test:e2e
```

在 `npm run setup` 之后执行。浏览器测试默认使用本机 Chrome，可设置 `WORKTHINK_BROWSER=msedge` 使用 Edge。测试在临时端口使用独立的工作区、随机账号和本地模拟回复，覆盖 CSV 附件、网页导航、Word 编辑与预览、文件交付、两个账号分别回答问题、拒绝审批、停止生成与重启恢复。截图保存在本地 `output/workthink/`。

## 开发与部署边界

- [开发指南](docs/development/workthink.md) 包含当前结构、版本、启动流程、旧版兼容模式和回退方法。
- [办公插件](plugins/office-ui/client.js) 通过 DSH 原生扩展点提供网页标识和示例指令。
- [员工显示配置](dsh/profiles/employee/patches/office-native.yml) 和[右侧面板配置](dsh/profiles/employee/patches/office-sidebar.yml) 只调整界面，不授予或撤销服务端权限。
- [提问与审批兼容改动](dsh/patches/office-interactions.mjs) 让登录用户在自己的会话中回答问题和处理审批。升级 DSH 或登录插件时需重新验证。
- [第三方组件说明](docs/development/dependencies.md) 记录依赖和使用前需核对的授权范围。

`.workthink`、个人配置、运行数据、临时文件和内部评估材料均不应进入版本控制。

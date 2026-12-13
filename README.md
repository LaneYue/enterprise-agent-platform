# workthink

基于 DeepSeek Harness 的本地办公助手。保留原生会话、附件、审批、历史和右侧文件面板，在空白会话中提供「分析数据」「整理表格」「撰写文档」三个可编辑的指令示例。点击示例只填入草稿，由用户决定何时发送。

**当前阶段为本地开发与试用。** 默认只监听本机回环地址。多人数据隔离、统一身份、企业工具授权与受控计算仍需单独实现和验收。请先使用模拟材料。

## 快速开始

需要 Node.js 24.9 或更高的兼容版本和 npm。已在 Windows 的 Node.js 24.22.3、npm 11 上验证。首次安装需能访问 npm 官方源。

```sh
npm ci
npm run setup
npm run doctor
npm start
```

访问 [workthink](http://127.0.0.1:3080/)。首次使用独立目录时，按页面引导创建管理员账号。已有数据的环境如果意外出现初始化页，请停止操作并检查数据目录。首次使用真实模型前，由管理员在受信环境中配好模型服务。只测试界面、登录和 Word 编辑无需模型密钥。

### 试用一个任务

1. 打开新会话，添加一份模拟表格，点击「整理表格」并按需要修改草稿。
2. 发送后核对处理规则与输出。模型调用、生成文件的能力与所选模型及可用工具相关。
3. 点击右上角的文件入口，选择工作区里的 `.docx`。编辑时先用副本，点击「保存」会写回该文件。
4. 需要查资料时，展开右侧栏，点击「浏览器」并输入网址。已打开文件时可通过「+」新建浏览器标签。支持后退、前进、刷新，在网页与文档之间切换。遇到限制嵌入的站点，使用工具栏的「在系统浏览器中打开」。
5. 停止服务时在终端按 `Ctrl+C`。下次运行 `npm start` 可继续使用相同的账号与工作区。

## 本地选项

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `WORKTHINK_HOME` | 用户主目录下的 `.workthink` | 独立的数据目录，必须为绝对路径 |
| `WORKTHINK_PORT` | `3080` | 本机监听端口，范围 1024–65535 |
| `WORKTHINK_MODE` | `employee` | 员工界面。`developer` 保留更多原生工具入口 |
| `WORKTHINK_EXISTING_WEB` | 未设置 | 值为 `1` 时检查并叠加兼容的旧 Web 配置，详见开发指南 |

当默认端口已被使用，在运行启动命令的 PowerShell 窗口中选择另一个端口即可。

```powershell
$env:WORKTHINK_PORT = '3081'
npm start
```

## 验证

```sh
npm test
npm run test:e2e
```

在 `npm run setup` 之后执行。浏览器测试默认使用本机 Chrome，可设置 `WORKTHINK_BROWSER=msedge` 使用 Edge。测试会创建独立的临时账号、工作区和样例，在临时端口完成登录、办公草稿、网页导航、Word 编辑保存与重启检查。测试不接入在线模型。截图保存在本地 `output/workthink/`。

## 开发与部署边界

- [开发指南](docs/development/workthink.md) 包含当前结构、版本、启动流程、旧版兼容模式和回退方法。
- [办公插件](plugins/office-ui/client.js) 通过 DSH 原生扩展点提供网页标识和示例指令。
- [员工显示配置](dsh/profiles/employee/patches/office-native.yml) 和[右侧面板配置](dsh/profiles/employee/patches/office-sidebar.yml) 只调整界面，不授予或撤销服务端权限。
- [第三方组件说明](docs/development/dependencies.md) 记录依赖和使用前需核对的授权范围。

`.workthink`、个人配置、运行数据、临时文件和内部评估材料均不应进入版本控制。

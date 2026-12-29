# WorkThink 版本发布

[更新日志](../../CHANGELOG.md) · [本次发布说明](../../RELEASE_NOTES.md) · [发布工作流](../../.github/workflows/release.yml) · [部署和恢复](platform.md#停机备份与升级)

**v0.3.0 处于准备阶段。** 本次从主线 `7c05a83` 开始，升级基线为 `v0.2.0`。打包只读取本次验收的 Git 提交。发布流程不会操作现有部署、管理端 3080 或员工端 3090。

## 何时会对外发布

| 操作 | 结果 |
| --- | --- |
| 普通开发分支或单独推送标签 | 不构建、不发布 |
| 从 `release/*` 向 `main` 提交包含发布说明、更新日志、版本脚本或工作流变更的 PR | 在临时机器上验证合并结果，生成可下载的源码预览 |
| 在 `main` 或 `release/*` 手动运行 **WorkThink release**，留空 `publish_tag` | 完整演练，只生成 Actions 预览文件 |
| 在 `main` 手动填写完整的 `publish_tag` | 核对带说明的标签、当前提交和版本，重新验收。通过后进入 `release` 环境，创建草稿、推送两份镜像，最后公开 GitHub Release |

工作流首次进入默认分支后才有[手动运行入口](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)。首次合并前用发布 PR 验证。不要把仅匹配发布文件的工作流列为所有 PR 的必过检查。

## 准备版本

1. 从已确定范围的 `main` 建立独立的 `release/v0.3.0` 工作树。保留其他工作树中的开发改动。若主线继续合入功能，合并发布 PR 前重新核对差异。
2. 根据[版本号约定](status.md#版本号与发布约定)选择版本。修改过的功能插件先在各自的 `package.json` 中确定版本。执行以下命令，同步平台、调度器、DSH、兼容包、内部依赖及锁文件。功能插件保留各自的版本。命令不创建提交或标签。

```powershell
npm run release:version -- 0.3.0
npm run release:check
```

3. 在 `CHANGELOG.md` 写入 `## v0.3.0（未发布）`。按现有 `RELEASE_NOTES.md` 的结构写清变化、安装、升级、回退和已知限制，首行使用 `# WorkThink v0.3.0`。如准备候选版，版本命令和发布说明使用 `0.3.0-rc.1`，更新日志仍按 `v0.3.0` 归类。
4. 确认工作流的 `WORKTHINK_UPGRADE_FROM_TAG` 是上一正式版。发起发布 PR 前在独立目录运行以下检查。使用新的测试配置目录，每步成功后继续。

```powershell
npm ci
$env:WORKTHINK_HOME = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm run setup
npm test
npm run test:platform
npm run test:office
```

## 演练与验收

在 Actions 中选择 **WorkThink release → Run workflow**，选定发布分支或主线，留空标签。也可运行 `gh workflow run release.yml --ref main`。验收按本次运行显示的提交核对。

- Linux x64 构建网关和个人镜像，执行沙箱预检，用合成账号验证在线 Office 编辑、管理员及内网 HTTPS、企业技能、文件交付、独立恢复和单插件回退。Windows 单独验证原生 Office 引擎和文档读写。
- 同一台临时机器从 `v0.2.0` 源码构建旧镜像，设置 `WORKTHINK_UPGRADE_FROM_TAG` 后执行 `npm run test:platform:upgrade`，覆盖休眠、连续升级、重启和回退。本地复现请用[独立测试副本](platform.md#原地升级和回退)，避免重建正在使用的镜像标签。
- 两个任务均通过后，下载 `workthink-source`（保留 7 天）。解压外层文件，在解压目录运行 `sha256sum -c SHA256SUMS`，或在 PowerShell 用 `Get-FileHash` 分别比对源码 ZIP 和发布说明。打开 ZIP，确认其中有宿主调度器、锁文件、部署定义和安装手册。只下载了镜像时仍需取得配套宿主源码。

## 获得发版授权后

1. 在仓库设置中核对 Actions 及 GHCR 写入权限，为 [`release` 环境](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)限制部署分支为 `main`。如需第二人批准，在支持该功能的仓库配置 Required reviewers。仅声明环境名称不会自动开启人工审批。建议保护 `v*` 标签，禁止移动或删除已发版本。
2. 正式版获准后，将更新日志标题改为 `## v0.3.0`，去掉未发布标记。候选版可以保留标记。合并须另行确认。核对合并后 `main` 的完整提交号和与旧版的差异，在该提交上先做一次空标签演练。
3. 取得标签和发布授权后，用 `git tag -a v0.3.0 <核准的提交号> -m "WorkThink v0.3.0"` 创建带说明的标签，仅推送该标签。再从 `main` 手动运行工作流，填写 `v0.3.0`。若主线已前进，停止并复核范围，勿移动旧标签。
4. 只有发布任务有仓库和包写权限。它使用同次运行通过验收的镜像，发布到 `ghcr.io/<小写仓库所有者>/workthink-control:<标签>` 和 `ghcr.io/<小写仓库所有者>/workthink-managed:<标签>`，不写 `latest`。含 `-alpha.N`、`-beta.N`、`-rc.N` 的版本标为预发布。临时镜像文件保留 1 天，审批期间如已过期，重新执行整套验收。
5. 核对 GitHub Release 附件、校验值、两个包的可见性和实际镜像摘要，再更新 README 与[版本记录](status.md#版本与部署)。[已有环境升级](platform.md#版本核对与切换)单独安排维护窗口，先做备份和恢复演练。保留实际使用的旧镜像与宿主源码。

若发布任务中断，检查同标签的草稿、附件和两份镜像。已经推送的镜像可能可见。工作流遇到已有发布记录或草稿会停止。核实提交和摘要后再决定是否补齐，避免覆盖已分发的版本。

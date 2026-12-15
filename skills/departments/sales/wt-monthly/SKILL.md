---
name: wt-monthly
description: 按销售明细生成月报，一次交付可复核的 Excel、Word、PowerPoint。按业务口径处理退款归属、重复订单和异常金额，保证三份文件同源一致。
---
# 销售月报

优先使用本次上传的 Excel、CSV 或 TSV。附件路径见当前消息。先核对表头、月份、币种、退款字段、同单多行和目标产物。多张表时依据内容选择，已有明确规则直接执行。

先用 `wt-office inspect "附件路径"`，再用 `wt-office report "附件路径" --group 地区 --amount 金额 --date 订单日期 --period 2026-11`。示例字段、月份按实际输入替换。命令只生成工作副本，在当前目录下为本次交付创建新的「成果」子目录。默认返回 Excel、Word、PPT 的路径、摘要和核算数字。

- 涉及退款、去重、分类或异常值时，先读 [核算口径](references/rules.md) 确定对应参数。按实际退款月核算可用 `--kind 类型 --refund-date 退款日期 --refund-period settled`，明确要求整行去重时加 `--duplicates exact`。只向员工询问会影响结果且尚未明确的选择。收到答案后沿用原附件与参数继续执行。禁止自行把无法核对的记录当零。
- 用户指定跨月累计时可用 `--all-periods`。只要求其中一种或两种文件时使用 `--formats xlsx docx` 等实际格式。指定样式可用 `--template 样式.json`，默认样式在 `/opt/workthink/templates/reports/workthink.json`。
- 若数据布局或业务指标超出内置工具能力，可直接写 Python、装包并验证，不必请员工选择技术方案。

核对计入数、排除数和净额，重读三份文件。将成功的完整成果用一次 `present` 交付，使用返回的工作区路径。简述金额、统计时间和排除项，不对外发送。

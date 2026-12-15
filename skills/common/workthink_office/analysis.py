"""Traceable cleaning and a single exact-decimal ledger for all outputs."""
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from .source import Issue, currency_code, key, month, number, text

ZERO = Decimal("0.00")


@dataclass
class Record:
    line: int
    values: list
    flags: list
    group: str = ""
    amount: Decimal = ZERO
    period: str = ""
    action: str = "保留"
    duplicate: bool = False


@dataclass
class Group:
    label: str
    count: int = 0
    positive: Decimal = ZERO
    negative: Decimal = ZERO

    def add(self, amount):
        self.count += 1
        if amount >= ZERO:
            self.positive += amount
        else:
            self.negative += amount

    @property
    def net(self):
        return self.positive + self.negative

    def values(self):
        return [self.label, self.count, self.positive, self.negative, self.net]


def clean(table, options, optional=()):
    identity = table.column(options.id)
    identifiers, result = {}, []
    if options.duplicates == "first" and identity is None:
        raise Issue("COLUMN", "按标识保留第一行时必须指定 --id。")
    if options.duplicates in ("first", "exact"):
        keys = {n for n, i in table.formulas if options.duplicates == "exact" or i == identity}
        unsafe = [n for n, _ in table.rows if n in keys]
        if unsafe:
            detail = {"count": len(unsafe), "rows": unsafe[:15],
                      "reason": "去重依据含公式或错误值。请在副本中核对并转换为已验证的值。"}
            if table.origin:
                detail["sources"] = [table.origin[n] for n in unsafe[:15]]
            raise Issue("REVIEW", "请先核对去重依据。", review={"formula": detail})
    for n, original in table.rows:
        values = [v.strip() if isinstance(v, str) else v for v in original]
        flags = []
        row = Record(n, values, flags)
        result.append(row)
        if values != original:
            flags.append("已清除首尾空格")
        missing = [table.header[i] for i, v in enumerate(values) if i not in optional and not text(v)]
        if missing:
            flags.append("缺失 " + "、".join(missing))
        if any((n, i) in table.formulas for i in range(len(values))):
            flags.append("公式或错误值按文本保留")
        if n in table.duplicates:
            kind, first = table.duplicates[n]
            row.duplicate = True
            label = "整行重复" if kind == "exact" else "疑似重复，文本相同但类型不同"
            flags.append(label + "，首次见第 %d 行" % first)
            if kind == "exact" and options.duplicates == "exact":
                row.action = "重复排除"
        if identity is not None and text(values[identity]):
            ident = text(values[identity])
            if ident in identifiers:
                row.duplicate = True
                flags.append("标识重复，首次见第 %d 行" % identifiers[ident])
                if options.duplicates == "first":
                    row.action = "重复排除"
            identifiers.setdefault(ident, n)
    return result


def summarize(table, options, unit):
    group = table.column(options.group, ["地区", "区域", "业务组", "部门", "分组", "渠道", "region", "group"], True)
    amount = table.column(options.amount, ["金额", "净额", "销售额", "销售金额", "本月业绩", "amount", "revenue"], True)
    date = table.column(options.date, ["日期", "订单日期", "交易日期", "月份", "date", "month"])
    refund = table.column(options.refund_date, ["退款日期", "退款时间", "refund_date"])
    kind = table.column(options.kind, ["类型", "交易类型", "业务类型", "type"])
    if options.period and month(options.period) != options.period:
        raise Issue("PERIOD", "月份须使用 YYYY-MM 格式。")
    if options.period and date is None and not (refund is not None and options.refund_period == "settled"):
        raise Issue("COLUMN", "按月筛选需要日期列，请用 --date 指定。")
    ident = table.column(options.id)
    fields = [i for i in [group, amount, date, refund, kind, ident] if i is not None]
    if len(fields) != len(set(fields)):
        raise Issue("COLUMN", "分组、金额、日期、类型和唯一标识必须指向不同的列。")
    # A settlement date only applies to refunds. Validate it below, after
    # classifying the transaction, so income rows need no placeholder date.
    records = clean(table, options, optional=(refund,))
    currency = table.column(None, ["币种", "货币", "货币种类", "currency"])
    unit_code = currency_code(unit)
    conflicts = []
    issues = defaultdict(list)
    included = []
    for r in records:
        n, v = r.line, r.values
        if r.action != "保留":
            continue
        r.group = text(v[group])
        value = number(v[amount])
        original = month(v[date]) if date is not None else ""
        refund_row = (value is not None and value < ZERO) or (
            kind is not None and key(v[kind]) in {"退款", "退货", "退款单", "refund", "return"})
        unclear = (not refund_row and value is not None and value > ZERO and refund is not None and
                   bool(text(v[refund])) and (kind is None or key(v[kind]) not in
                   {"收入", "销售", "销售收入", "收款", "订单", "income", "sale", "payment"}))
        settled = month(v[refund]) if refund_row and refund is not None else None
        if options.period and original and original != options.period and (
                options.refund_period == "order" or
                (not refund_row and not unclear and value is not None and (n, kind) not in table.formulas) or
                (settled and settled != options.period)):
            r.action = "其他月份"
            continue
        if any((n, i) in table.formulas for i in fields+[currency] if i is not None):
            issues["formula"].append(n)
            continue
        needs_date = (date is not None or options.period) and not (refund_row and options.refund_period == "settled")
        if unclear or not r.group or value is None or (needs_date and not original) or (ident is not None and not text(v[ident])):
            r.action = "异常排除"
            r.flags.append("正金额含退款日期，交易类型不明" if unclear else "分组、标识、金额或日期无效")
            if options.invalid != "exclude":
                issues["transactionKind" if unclear else "invalid"].append(n)
            continue
        if refund_row and value > ZERO:
            value = -value
            r.flags.append("按退款类型转为负数")
        r.amount = value
        r.period = original
        if refund_row and (refund is not None or options.refund_period == "settled"):
            if not settled and options.refund_period != "order":
                r.action = "异常排除"
                r.flags.append("缺少有效退款日期")
                if options.invalid != "exclude":
                    issues["invalid"].append(n)
                continue
            if settled and original and settled != original:
                if options.refund_period == "ask" and (not options.period or options.period in (original, settled)):
                    issues["refundPeriod"].append(n)
                r.flags.append("跨月退款")
            if options.refund_period == "settled":
                r.period = settled
        if options.period and r.period != options.period:
            r.action = "其他月份"
            continue
        if options.duplicates == "ask" and r.duplicate:
            issues["duplicates"].append(n)
        # Preserve the sign on the source cell. A yen/yuan symbol cannot
        # establish the currency by itself or override the report unit.
        code = currency_code(v[currency]) if currency is not None else unit_code
        symbol = any(sign in text(v[amount]) for sign in "¥￥")
        if (code != unit_code or code in ("¥", "￥") or
                (symbol and (code not in ("cny", "jpy") or (currency is None and not options.template)))):
            conflicts.append(n)
        r.action = "计入"
        included.append(r)
    if issues:
        choices = {
            "refundPeriod": "跨月退款按订单月还是实际退款月？用 --refund-period order 或 settled。",
            "duplicates": "重复行是否属于不同业务？用 --duplicates keep、exact 或带 --id 的 first。",
            "invalid": "存在缺失或无效值，请修正副本或明确允许 --invalid exclude 并记录排除行。",
            "transactionKind": "正金额带有退款日期，交易类型不明。请核对收入或退款标识，或明确允许 --invalid exclude。",
            "formula": "核算列含公式或错误值。先核对公式并在副本中重算，导出已验证的值再处理。",
        }
        details = {k: {"count": len(rows), "rows": rows[:15], "reason": choices[k]} for k, rows in issues.items()}
        raise Issue("REVIEW", "请核对影响结果的项目。", review=details)
    if not included:
        raise Issue("EMPTY", "按给定口径没有可汇总的明细。")
    if conflicts:
        raise Issue("CURRENCY", "请核对原金额符号、币种列和模板单位。多义符号需明确币种，不自动换汇。",
                    unit=unit, count=len(conflicts), rows=conflicts[:15])
    by_group = {}
    total = Group("合计")
    for r in included:
        by_group.setdefault(r.group, Group(r.group)).add(r.amount)
        total.add(r.amount)
    groups = sorted(by_group.values(), key=lambda g: (-g.net, g.label))
    if total.net != sum(g.net for g in groups) or total.count != sum(g.count for g in groups):
        raise Issue("CHECK", "分组结果与明细不一致，已停止交付。")
    if max(abs(total.positive),abs(total.negative)) >= 10**13:
        raise Issue("PRECISION", "合计超出 Excel 可靠的分位精度，请调整单位后重试。")
    rules = ["按“%s”分组，汇总“%s”" % (table.header[group],table.header[amount])]
    if kind is not None:
        rules.append("退款或退货行的正金额按负数计入")
    if refund is not None:
        rules.append({"order":"退款按订单月归属", "settled":"退款按实际退款月归属",
                      "ask":"未发现需选择口径的跨月退款"}[options.refund_period])
    rules.append({"ask":"已检查重复记录", "keep":"保留所有重复记录", "exact":"整行一致时保留第一行",
                  "first":"同一标识只保留第一行"}[options.duplicates])
    rules.append("核算字段无效时单列排除" if options.invalid=="exclude" else "核算字段完整")
    return records, groups, total, rules

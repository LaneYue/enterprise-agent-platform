"""One normalized brief supplies all Office views."""
import json
import re
from dataclasses import dataclass
from pathlib import Path

from .source import Issue, key
from .analysis import summarize


@dataclass(frozen=True)
class Brand:
    organization: str
    title: str
    unit: str
    accent: str

    @classmethod
    def from_file(cls, path):
        if not path:
            path = Path(__file__).resolve().parents[3] / "templates/reports/workthink.json"
        path = Path(path)
        if not path.is_file() or path.stat().st_size > 16384:
            raise Issue("TEMPLATE", "请提供小于 16 KiB 的模板 JSON。")
        try:
            source = json.loads(path.read_text(encoding="utf-8-sig"))
            if not isinstance(source,dict) or set(source)!={"organization","title","unit","accent"}:
                raise ValueError
            for field,limit in [("organization",28),("title",24),("unit",6)]:
                if not isinstance(source[field],str) or not 1<=len(source[field].strip())<=limit or re.search(r"[\x00-\x1f]",source[field]):
                    raise ValueError
            accent=source["accent"]
            if not isinstance(accent,str) or not re.fullmatch(r"[0-9a-fA-F]{6}",accent):
                raise ValueError
            # Preserve contrast of white chart headers with custom colors.
            colors=[int(accent[n:n+2],16)/255 for n in (0,2,4)]
            luminance=sum((c/12.92 if c<=.04045 else ((c+.055)/1.055)**2.4)*w
                          for c,w in zip(colors,[.2126,.7152,.0722]))
            if luminance>.183:
                raise Issue("TEMPLATE","请选用较深的主题色，确保白色表头清晰。")
            return cls(**source)
        except (ValueError,TypeError,UnicodeError):
            raise Issue("TEMPLATE","模板需要 organization、title、unit 和六位十六进制 accent。")


def money(value):
    return format(value,",.2f")


def brief_label(label,n=18):
    return label if len(label)<=n else label[:n-1]+"…"


class Report:
    def __init__(self,table,options,brand):
        self.brand=brand
        self.records,self.groups,self.total,self.rules=summarize(table,options)
        currency=table.column(None, ["币种", "货币", "货币种类", "currency"])
        if currency is not None:
            unit = key(brand.unit)
            code = next(key(r.values[currency]) for r in self.records if r.action=="计入")
            yuan={"cny", "人民币", "元", "rmb", "¥", "￥"}
            if unit!=code and not {unit,code}<=yuan:
                raise Issue("CURRENCY","请使用对应币种的模板单位，不进行自动换汇。",currency=code,unit=unit)
        periods=sorted({r.period for r in self.records if r.action=="计入" and r.period})
        self.period=options.period or ("全部记录" if not periods else
            periods[0] if len(periods)==1 else periods[0]+" 至 "+periods[-1])
        if options.command=="report" and len(periods)>1 and not options.all_periods:
            raise Issue("PERIOD","数据覆盖多个月份。请明确 --period，或在要求跨月合计时用 --all-periods。",periods=periods[:24])
        self.title=brand.title if options.command=="report" else "数据分析汇总"
        self.name=table.path.name
        self.sheet=table.sheet
        self.digest=table.digest
        self.excluded=len(table.rows)-self.total.count
        self.invalid=sum(r.action=="异常排除" for r in self.records)
        self.duplicates=sum(r.action=="重复排除" for r in self.records)
        self.other=sum(r.action=="其他月份" for r in self.records)
        self.blank=len(table.blank_rows)
        self.scope="共 %d 条非空明细，计入 %d 条，排除 %d 条。" % (len(table.rows),self.total.count,self.excluded)
        self.explanation="重复 %d 条，异常 %d 条，其他月份 %d 条，空白 %d 行。" % (
            self.duplicates,self.invalid,self.other,self.blank)
        best=self.groups[0]
        if len(self.groups)==1:
            self.finding="%s 的净额为 %s %s。" % (brief_label(best.label,28), money(best.net), brand.unit)
        else:
            lowest=self.groups[-1]
            self.finding="%d 个分组中，%s 的净额最高，为 %s %s。最高与最低相差 %s %s。" % (
                len(self.groups),brief_label(best.label,28),money(best.net),brand.unit,money(best.net-lowest.net),brand.unit)
        self.reconciliation="正向金额 %s %s，负向金额 %s %s，合计净额 %s %s。" % (
            money(self.total.positive),brand.unit,money(self.total.negative),brand.unit,money(self.total.net),brand.unit)

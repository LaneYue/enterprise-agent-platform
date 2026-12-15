"""Excel output for the normalized data, review rows and reconciled summary."""
from itertools import chain
from decimal import Decimal
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.marker import Marker
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side
from openpyxl.utils import get_column_letter

from .source import Issue, number, text

INK, MUTED, LIGHT = "1B2941", "4E637B", "F2F6F9"
MONEY = '#,##0.00;[Red](#,##0.00);"-"'


def put(cell, value):
    if isinstance(value, Decimal):
        # openpyxl otherwise serializes via "%.16g" and may write the
        # binary approximation of 576.56 as 576.5599999999999. Keep a
        # numeric Excel cell while preserving the exact decimal lexical form.
        cell.value = format(value, "f")
        cell.data_type = "n"
        return cell
    # A literal "=..." can be a name or data, not a formula to execute.
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"
    return cell


def data_sheet(book, title, headers, records, accent, amounts=()):
    sheet = book.create_sheet(title)
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "B2"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:1"
    sheet.sheet_properties.tabColor = accent
    header = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
    content = Font(name="Microsoft YaHei", size=10, color=INK)
    fill = PatternFill("solid", fgColor=accent)
    alternate = PatternFill("solid", fgColor=LIGHT)
    valign = Alignment(vertical="center")
    widths = [10] * len(headers)
    for row_index, values in enumerate(chain([headers], records), start=1):
        for col_index, value in enumerate(values, start=1):
            cell = put(sheet.cell(row_index, col_index), value)
            cell.font = header if row_index == 1 else content
            cell.alignment = valign
            if row_index == 1:
                cell.fill = fill
            elif row_index % 2 == 0:
                cell.fill = alternate
            if col_index in amounts and row_index > 1:
                cell.number_format = MONEY
            if row_index <= 250:
                width = sum(2 if ord(c)>127 else 1 for c in text(value))
                widths[col_index-1] = min(55, max(widths[col_index-1], width+5))
        sheet.row_dimensions[row_index].height = 28 if row_index == 1 else 21
    for col_index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(col_index)].width = max(18, width) if col_index in amounts else width
    if len(records):
        sheet.auto_filter.ref = sheet.dimensions
    return sheet


def audit_sheets(book, table, records, brand, rules):
    extra=["文件序号","源文件","源工作表","原始行"] if table.sources else []
    source="合并行" if table.sources else "源行"
    data_sheet(book, "来源明细", [source, "处理结果"]+extra+table.header,
               [[r.line, r.action]+table.origin.get(r.line,[])+r.values for r in records], brand.accent)
    review = [[r.line, r.action, "；".join(r.flags)] for r in records if r.flags or r.action not in ("保留","计入")]
    review.extend([[n,"空白排除","整行空白"] for n in table.blank_rows])
    sheet = data_sheet(book, "核对清单", [source, "处理结果", "核对内容"]+extra,
                       [row+table.origin.get(row[0],[]) for row in sorted(review)], brand.accent)
    sheet.column_dimensions["C"].width = 70
    notes = [["制作单位", brand.organization]]
    for i,(path,digest,name) in enumerate(table.sources or [(table.path,table.digest,table.sheet)],1):
        notes.extend([["源文件 "+str(i),path.name],["源工作表",name],["源文件 SHA-256",digest]])
    notes.extend([["非空明细行数",len(records)], ["空白行数",len(table.blank_rows)],
                  ["涉及核对的行数",len(review)], ["文本安全", "公式、错误值及等号开头的文本不作为新公式执行"]])
    notes.extend([["处理口径",rule] for rule in rules])
    notes.append(["核对指引","重复提示使用合并行。通过来源明细的文件序号和原始行回查原件。" if table.sources else
                  "根据源行号回查原件。源行号按工作表行号或 CSV 记录序号计算。"])
    notes_sheet=data_sheet(book, "处理说明", ["项目","内容"], notes, brand.accent)
    notes_sheet.column_dimensions["B"].width=78


def cleaning(path, table, records, brand, options):
    book = Workbook()
    book.remove(book.active)
    retained = [r.values for r in records if r.action=="保留"]
    data_sheet(book, "清洗结果",table.header,retained,brand.accent)
    rules = ["清除文本首尾空格，保留文本型标识及前导零；空白行单列。", "缺失值保持为空，不补零。"]
    if options.duplicates=="first":
        rules.append("按“"+options.id+"”保留首次出现的行。空标识不合并。")
    elif options.duplicates=="exact":
        rules.append("清除空格后所有字段及类型相同时仅保留第一行。")
    else:
        rules.append("重复记录只标记，全部保留。")
    audit_sheets(book, table, records, brand, rules)
    book.save(path)
    reopened=load_workbook(path,read_only=True)
    try:
        sheet=reopened["清洗结果"]
        if sheet.max_row!=len(retained)+1 or sheet.max_column!=len(table.header):
            raise Issue("CHECK","清洗结果的行列数量核对失败。")
        for row in sheet:
            if any(c.data_type=="f" for c in row):
                raise Issue("CHECK","清洗结果出现了意外的公式。")
    finally:
        reopened.close()


def analysis(path, table, report):
    book = Workbook()
    book.remove(book.active)
    brand, total = report.brand, report.total
    sheet = book.create_sheet("汇总")
    sheet.sheet_view.showGridLines=False
    sheet.sheet_properties.tabColor=brand.accent
    sheet.freeze_panes="B6"
    sheet.merge_cells("A1:E1")
    put(sheet["A1"],report.title).font=Font(name="Microsoft YaHei",size=18,bold=True,color=INK)
    sheet.row_dimensions[1].height=38
    sheet.merge_cells("A2:E2")
    put(sheet["A2"],brand.organization+"    /    "+report.period+"    /    单位 "+brand.unit).font=Font(color=MUTED)
    sheet.row_dimensions[2].height=23
    labels=["分组","记录数","正向金额","负向金额","净额"]
    rows=[g.values() for g in report.groups]
    for idx,width in enumerate([30,13,21,21,22],1):
        sheet.column_dimensions[get_column_letter(idx)].width=width
    for n, values in enumerate([labels]+rows+[total.values()],5):
        special=n==5 or n==len(rows)+6
        sheet.row_dimensions[n].height=27 if special else 23
        for k,value in enumerate(values,1):
            cell=put(sheet.cell(n,k),value)
            cell.font=Font(name="Microsoft YaHei",size=10,bold=special,color="FFFFFF" if n==5 else INK)
            cell.alignment=Alignment(horizontal="left" if k==1 else "right", vertical="center")
            cell.fill=PatternFill("solid",fgColor=brand.accent if n==5 else
                                  ("DDEBF3" if special else (LIGHT if n%2==0 else "FFFFFF")))
            if k>=3 and n>5:
                cell.number_format=MONEY
            if special and n>5:
                cell.border=Border(top=Side(style="thin",color=brand.accent))
    sheet.auto_filter.ref="A5:E"+str(len(rows)+5)
    # The pinned native preview renders some negative bars on the
    # positive side of zero. An unconnected dot plot retains the sign
    # across both preview and Excel, without implying a time series.
    signed=any(g.net<0 for g in report.groups[:10])
    chart=LineChart() if signed else BarChart()
    chart.title="净额前十组" if len(rows)>10 else "分组净额"
    if not signed:
        chart.type="bar"
    chart.legend=None
    chart.height=8.8
    chart.width=15
    last=5+min(len(rows),10)
    chart.add_data(Reference(sheet,min_col=5,min_row=5,max_row=last),titles_from_data=True)
    chart.set_categories(Reference(sheet,min_col=1,min_row=6,max_row=last))
    chart.x_axis.tickLblPos="low"
    chart.y_axis.numFmt='#,##0.##'
    if signed:
        point=Marker(symbol="circle",size=9)
        point.graphicalProperties.solidFill=brand.accent
        point.graphicalProperties.line.noFill=True
        chart.series[0].marker=point
        if len(rows)<=6 and max(abs(g.net) for g in report.groups)<10**8:
            labels=DataLabelList()
            labels.showVal=True
            labels.showCatName=labels.showLegendKey=labels.showSerName=False
            labels.dLblPos="t"
            labels.numFmt='#,##0.00;-#,##0.00;0'
            chart.dLbls=labels
    else:
        chart.series[0].graphicalProperties.solidFill=brand.accent
    chart.series[0].graphicalProperties.line.noFill=True
    sheet.add_chart(chart, "G5")
    data_sheet(book,"计入明细",["源行","归属月份","分组","核算金额"],
               [[r.line,r.period,r.group,r.amount] for r in report.records if r.action=="计入"],brand.accent,(4,))
    audit_sheets(book,table,report.records,brand,report.rules)
    book.save(path)
    reopened=load_workbook(path,read_only=True,data_only=True)
    try:
        summary=list(reopened["汇总"].iter_rows(min_row=6,values_only=True))
        detail=list(reopened["计入明细"].iter_rows(min_row=2,values_only=True))
        if (len(detail)!=total.count or len(summary)!=len(rows)+1 or
                number(summary[-1][-1])!=total.net or sum(number(r[-1]) for r in detail)!=total.net or
                sum(number(r[-1]) for r in summary[:-1])!=total.net):
            raise Issue("CHECK","汇总与计入明细不一致。")
    finally:
        reopened.close()

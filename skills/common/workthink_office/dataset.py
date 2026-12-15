"""Write a typed, literal snapshot inside a newly created private directory."""
import json
import sys
from decimal import Decimal
from pathlib import Path
from openpyxl import Workbook, load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from .excel import put
from .source import Issue


def materialize(table, path):
    fields, records=table["fields"],table["records"]
    book=Workbook(write_only=True)
    sheet=book.create_sheet("授权明细")
    sheet.freeze_panes="B2"
    for index,field in enumerate(fields,1):
        sheet.column_dimensions[get_column_letter(index)].width=max(16,min(42,2*len(field)+6))
    sheet.auto_filter.ref="A1:"+get_column_letter(len(fields))+str(len(records)+1)
    header=[]
    for name in fields:
        cell=put(WriteOnlyCell(sheet),name)
        cell.font=Font(name="Microsoft YaHei",color="FFFFFF",bold=True)
        cell.fill=PatternFill("solid",fgColor="17695F")
        header.append(cell)
    sheet.append(header)
    for row in records:
        sheet.append([put(WriteOnlyCell(sheet),v) for v in row])
    with path.open("xb") as out:
        book.save(out)
    saved=load_workbook(path,read_only=True)
    try:
        count=0
        for row in saved.active:
            expected=fields if count==0 else records[count-1]
            for index,v in enumerate(expected):
                actual=row[index].value if index<len(row) else None
                if index<len(row) and row[index].data_type=="f":
                    raise Issue("CHECK","企业数据包含意外公式。")
                if isinstance(v,Decimal) and isinstance(actual,(int,float)):
                    actual=Decimal(str(actual))
                if (None if v=="" else v)!=actual:
                    raise Issue("CHECK","企业数据副本与已授权的版本不一致。")
            count+=1
        if count!=len(records)+1:
            raise Issue("CHECK","企业数据行数核验失败。")
    finally:
        saved.close()


if __name__=="__main__":
    materialize(json.load(sys.stdin,parse_float=Decimal),Path("source.xlsx"))

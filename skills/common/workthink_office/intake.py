"""Parse one operator-selected file offline. Never recalculate an untrusted formula."""
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from .source import Issue, read_table, text

LIMIT=4*1024*1024


def convert(stream,format_name,sheet=None,header=1,encoding=None):
    if format_name not in ("xlsx","csv","tsv") or not 1<=header<=1000:
        raise Issue("INPUT","请选择 Excel、CSV 或 TSV，并核对表头行。")
    data=stream.read(LIMIT+1)
    if len(data)>LIMIT:
        raise Issue("SIZE","原件不得超过 4 MiB。")
    with TemporaryDirectory() as tmp:
        path=Path(tmp)/("data."+format_name)
        path.write_bytes(data)
        table=read_table(path,sheet,header,encoding)
        if table.formulas:
            raise Issue("FORMULA","工作表含公式或错误值。请在副本中核对后粘贴为值，再导入。")
        if len(table.rows)>20000 or len(table.header)>100 or len(table.header)*len(table.rows)>200000:
            raise Issue("SIZE","数据需在 2 万条、100 列和 20 万个单元格以内。")
        body={"ok":True,"fields":table.header,"records":[v for _,v in table.rows],
              "sheet":table.sheet,"blank":len(table.blank_rows)}
        raw=json.dumps(body,ensure_ascii=False,allow_nan=False,default=text,separators=(",",":"))
        if len(raw.encode("utf8"))>LIMIT:
            raise Issue("SIZE","展开的表格内容超过 4 MiB，请缩小数据范围。")
        return raw


if __name__=="__main__":
    try:
        _,fmt,tab,line,codec=sys.argv
        print(convert(sys.stdin.buffer,fmt,tab or None,int(line),codec or None))
    except Issue as issue:
        print(json.dumps(issue.info,ensure_ascii=False))
    except Exception:
        print(json.dumps({"ok":False,"message":"请检查文件格式、工作表与编码。"},ensure_ascii=False))

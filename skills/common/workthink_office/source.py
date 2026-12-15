"""Read an explicit attachment. Never edit it, execute formulas or guess a tab."""
import csv
import hashlib
import io
import re
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from functools import cached_property
from pathlib import Path

from openpyxl import load_workbook

MAX_ROWS, MAX_COLS, MAX_CELLS = 50000, 256, 1000000
MAX_BYTES = 64 * 1024 * 1024


class Issue(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.info = {"ok": False, "code": code, "message": message, **details}


def fingerprint(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hashlib.sha256(stream.read()).hexdigest()


def text(value):
    if value is None:
        return ""
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return str(value).strip()


def key(value):
    return re.sub(r"\s+", "", text(value)).casefold()


def currency_code(value):
    code = key(value)
    if code in ("人民币", "元", "rmb"):
        return "cny"
    if code in ("日元", "日圆"):
        return "jpy"
    return code


def number(raw):
    s = text(raw)
    if not re.fullmatch(r"(?:[+-]?[¥￥]?|[¥￥][+-])(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?", s):
        return None
    try:
        result = Decimal(re.sub("[¥￥,，]", "", s))
    except InvalidOperation:
        return None
    # Limit to cents and Excel's reliable decimal precision. Ask for
    # clarification rather than rounding a non-currency column silently.
    if abs(result) >= 10**13 or result.as_tuple().exponent < -2:
        return None
    return result.quantize(Decimal("0.01"))


def month(value):
    if isinstance(value, (date, datetime)):
        return value.strftime("%Y-%m")
    value = text(value)
    m = re.fullmatch(r"(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2})日?|月)?"
                     r"(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?)?", value)
    if not m:
        return None
    try:
        return datetime(int(m[1]), int(m[2]), int(m[3] or 1),
                        int(m[4] or 0), int(m[5] or 0), int(m[6] or 0)).strftime("%Y-%m")
    except ValueError:
        return None


@dataclass
class Table:
    path: Path
    digest: str
    sheet: str
    header: list
    rows: list
    blank_rows: list
    formulas: set
    sources: list = field(default_factory=list)
    origin: dict = field(default_factory=dict)

    def column(self, explicit, aliases=(), required=False):
        wanted = {key(explicit)} if explicit else {key(s) for s in aliases}
        found = [n for n, name in enumerate(self.header) if key(name) in wanted]
        if len(found) == 1:
            return found[0]
        if explicit or required or len(found) > 1:
            raise Issue("COLUMN", "请根据表头明确所用列。", requested=explicit or list(aliases), columns=self.header)
        return None

    @cached_property
    def duplicates(self):
        # A text match alone is a reason to review, never to drop a row.
        seen, typed, matches = {}, {}, {}
        for n, values in self.rows:
            label = tuple(map(text, values))
            exact = (label, tuple(map(type, values)))
            if exact in typed:
                matches[n] = ("exact", typed[exact])
            elif label in seen:
                matches[n] = ("suspect", seen[label])
            typed.setdefault(exact, n)
            seen.setdefault(label, n)
        return matches

    def describe(self):
        source = {"files":[{"file":p.name,"sha256":d,"sheet":s} for p,d,s in self.sources]} if self.sources else {
            "file": self.path.name, "sha256": self.digest, "sheet": self.sheet}
        return {
            **source,
            "records": len(self.rows), "blankRows": len(self.blank_rows),
            "columns": [{"name": field, "missing": sum(not text(row[i]) for _, row in self.rows),
                         "formulas": sum((n, i) in self.formulas for n, _ in self.rows)}
                        for i, field in enumerate(self.header)],
            "repeatedRows": sum(kind == "exact" for kind, _ in self.duplicates.values()),
            "suspectedRows": sum(kind == "suspect" for kind, _ in self.duplicates.values()),
        }


def read_table(path, sheet=None, header_row=1, encoding=None):
    path = Path(path)
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise Issue("INPUT", "请提供存在且不超过 64 MiB 的工作簿或文本文件。")
    digest = fingerprint(path)
    suffix = path.suffix.lower()
    workbook = None
    formulas = set()
    if suffix == ".xlsx":
        with zipfile.ZipFile(path) as package:
            if sum(f.file_size for f in package.infolist()) > 256 * 1024 * 1024:
                raise Issue("SIZE", "工作簿展开后超过 256 MiB，请分表处理。")
            if any(f.flag_bits & 1 or f.filename.lower().endswith("vbaproject.bin") for f in package.infolist()):
                raise Issue("INPUT", "不读取含宏或加密的工作簿。")
        workbook = load_workbook(path, read_only=True, data_only=False, keep_links=False)
        sheets = [ws.title for ws in workbook.worksheets]
        if (not sheet and len(sheets) != 1) or (sheet and sheet not in sheets):
            workbook.close()
            raise Issue("SHEET", "请根据任务指定工作表。", sheets=sheets)
        sheet = sheet or sheets[0]
        ws = workbook[sheet]
        # Some exporters omit or misstate the dimension range.
        ws.reset_dimensions()
        def content():
            for n, cells in enumerate(ws.iter_rows(), 1):
                values = []
                for i, cell in enumerate(cells):
                    if cell.data_type in ("e", "f"):
                        formulas.add((n, i))
                    value = cell.value
                    if isinstance(value, int) and cell.number_format and re.fullmatch("0{2,32}", cell.number_format):
                        value = str(value).zfill(len(cell.number_format))
                    values.append(value)
                yield values
        raw = content()
    elif suffix in (".csv", ".tsv"):
        if sheet:
            raise Issue("SHEET", "CSV 与 TSV 无需指定工作表。")
        data = path.read_bytes()
        try:
            decoded = data.decode(encoding or "utf-8-sig")
        except UnicodeDecodeError:
            raise Issue("ENCODING", "请核对文件编码，常见中文编码可用 --encoding gb18030。")
        if "\x00" in decoded:
            raise Issue("ENCODING", "文件含空字符，请核对编码。")
        raw = csv.reader(io.StringIO(decoded, newline=""), delimiter="\t" if suffix == ".tsv" else ",", strict=True)
        sheet = suffix[1:].upper()
    else:
        raise Issue("INPUT", "内置工具支持 XLSX、CSV 和 TSV。其他格式可先转换工作副本。")
    rows, header, blanks = [], [], []
    try:
        for n, line in enumerate(raw, 1):
            if n < header_row:
                continue
            if n > MAX_ROWS + header_row or len(line) > MAX_COLS or (n-header_row)*len(header) > MAX_CELLS:
                raise Issue("SIZE", "超出内置工具容量。请按任务需要拆分或改用流式脚本。")
            if n == header_row:
                header = [text(v) for v in line]
                while header and not header[-1]:
                    header.pop()
                repeats = [k for k, count in Counter(map(key, header)).items() if count > 1]
                if not header or "" in header or repeats or any(r == n for r, _ in formulas):
                    raise Issue("HEADER", "请检查空列名、重复列名或公式表头，必要时用 --header 指定标题所在行。", row=n)
                if any(len(v) > 255 for v in header):
                    raise Issue("HEADER", "表头字段过长。", row=n)
                continue
            if not any(text(v) for v in line):
                blanks.append(n)
                continue
            if any(text(v) for v in line[len(header):]):
                raise Issue("WIDTH", "数据行存在没有对应表头的值。", row=n)
            values = list(line[:len(header)]) + [None]*max(0, len(header)-len(line))
            if any(len(text(v)) > 32767 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text(v)) for v in values):
                raise Issue("CELL", "单元格包含无法安全写入工作簿的内容。", row=n)
            rows.append((n, values))
    finally:
        if workbook:
            workbook.close()
    if not rows:
        raise Issue("EMPTY", "没有可用明细，请检查工作表和标题行。")
    return Table(path, digest, sheet, header, rows, blanks, formulas)


def merge_tables(paths, sheet=None, header_row=1, encoding=None):
    """Append matching schemas by column name. Keep provenance out of the
    duplicate key so identical records in two files can be detected."""
    if len(paths)<2 or len({p.resolve() for p in paths})!=len(paths):
        raise Issue("INPUT","合并需要至少两份不同的源文件，请检查路径。")
    merged=Table(paths[0], "", "", [], [], [], set())
    for seq,path in enumerate(paths,1):
        part=read_table(path,sheet if path.suffix.lower()==".xlsx" else None,header_row,encoding)
        if not merged.header:
            merged.header=part.header
        index={key(name):i for i,name in enumerate(part.header)}
        expected={key(name) for name in merged.header}
        if set(index)!=expected:
            raise Issue("SCHEMA","列名不匹配，请先在副本中对齐字段。",file=path.name,
                        missing=[s for s in merged.header if key(s) not in index],
                        extra=[s for s in part.header if key(s) not in expected])
        size=len(merged.origin)+len(part.rows)+len(part.blank_rows)
        if size>MAX_ROWS or size*len(merged.header)>MAX_CELLS:
            raise Issue("SIZE","合并后超出内置工具容量，请分批处理或使用流式脚本。")
        merged.sources.append((part.path,part.digest,part.sheet))
        order=[index[key(name)] for name in merged.header]
        offset=len(merged.origin)+1-header_row
        for n in part.blank_rows:
            merged.blank_rows.append(n+offset)
            merged.origin[n+offset]=[seq,path.name,part.sheet,n]
        for n,row in part.rows:
            merged.origin[n+offset]=[seq,path.name,part.sheet,n]
            merged.rows.append((n+offset,[row[i] for i in order]))
            merged.formulas.update((n+offset,j) for j,i in enumerate(order) if (n,i) in part.formulas)
    return merged

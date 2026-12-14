#!/usr/bin/env python
"""A reproducible synthetic company report template for the load test only."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import re
import xml.etree.ElementTree as ET

source, = (Path.home() / ".workthink/attachments/v1/files").glob("*/*/数据.xlsx")
with ZipFile(source) as sheet:
    rows = ET.fromstring(sheet.read("xl/worksheets/sheet1.xml")).findall(".//{*}row")[1:]
    markers = {r.find(".//{*}t").text for r in rows}
    marker, = markers
    assert re.fullmatch("TEST[A-Z0-9]{6}", marker)
    values = [int(r.find(".//{*}v").text) for r in rows]
assert len(values) == 3
total = str(sum(values))
for ext in ["docx", "xlsx", "pptx"]:
    dest = Path.cwd() / ("月报." + ext)
    with ZipFile(Path.home() / "test-templates" / ("form." + ext)) as src, ZipFile(dest, "w", ZIP_DEFLATED) as out:
        for filename in src.namelist():
            part = src.read(filename).replace(b"GROUP_CODE", marker.encode()).replace(b"9999999", total.encode())
            out.writestr(filename, part)
    with ZipFile(dest) as verified:
        data = b"".join(verified.read(item) for item in verified.namelist())
        assert marker.encode() in data and total.encode() in data
print("REPORT_COMPLETE", marker, total)

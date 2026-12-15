"""Read only the disposable pilot's uploaded CSV and produce a verified report."""
import csv
from pathlib import Path

uploads = Path.home() / ".workthink" / "attachments" / "v1" / "files"
source, = uploads.glob("*/*/pilot-a-data.csv")
with source.open(encoding="utf-8-sig", newline="") as handle:
    rows = list(csv.DictReader(handle))
values = [int(row["数量"].strip()) for row in rows]
out = Path("pilot-a-summary.csv")
with out.open("w", encoding="utf-8-sig", newline="") as handle:
    writer = csv.writer(handle)
    writer.writerow(["记录数", "数量合计"])
    writer.writerow([len(rows), sum(values)])
with out.open(encoding="utf-8-sig", newline="") as handle:
    summary, = csv.DictReader(handle)
assert int(summary["数量合计"]) == sum(values)
print("NET_TOTAL=" + summary["数量合计"])

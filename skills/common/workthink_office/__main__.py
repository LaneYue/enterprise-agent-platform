"""Public CLI. Emit only a result manifest or an actionable, structured issue."""
import argparse
import csv
import json
import os
import sys
import zipfile
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from .analysis import clean
from .excel import analysis, cleaning
from .report import Brand, Report
from .source import Issue, fingerprint, read_table, merge_tables
from .views import document, presentation


def options(args=None):
    parser=argparse.ArgumentParser(prog="wt-office", description="在个人工作区检查、清洗、核算和生成可复核的 Office 文件。")
    commands=parser.add_subparsers(dest="command",required=True)
    for name in ["inspect","clean","merge","analyze","report"]:
        cmd=commands.add_parser(name)
        cmd.add_argument("file",type=Path)
        if name=="merge":
            cmd.add_argument("others",type=Path,nargs="+")
        cmd.add_argument("--sheet")
        cmd.add_argument("--header", type=int, default=1)
        cmd.add_argument("--encoding",choices=["utf-8-sig","gb18030","utf-16"])
        if name=="inspect":
            continue
        cmd.add_argument("--template",type=Path)
        cmd.add_argument("--out",type=Path,default=Path("成果"))
        cmd.add_argument("--id")
        cmd.add_argument("--duplicates",choices=["ask","keep","exact","first"],default="keep" if name in ("clean","merge") else "ask")
        if name in ("clean","merge"):
            continue
        for field in ["group","amount","date","kind","refund-date"]:
            cmd.add_argument("--"+field)
        cmd.add_argument("--invalid",choices=["ask","exclude"],default="ask")
        cmd.add_argument("--refund-period",choices=["ask","order","settled"],default="ask")
        period=cmd.add_mutually_exclusive_group()
        period.add_argument("--period")
        if name=="report":
            period.add_argument("--all-periods",action="store_true")
            cmd.add_argument("--formats",nargs="+",choices=["xlsx","docx","pptx"],default=["xlsx","docx","pptx"])
    return parser.parse_args(args)


def run(opt):
    if opt.header<1 or opt.header>1000:
        raise Issue("HEADER","标题行须在第 1 到 1000 行之间。")
    if opt.command=="merge":
        table=merge_tables([opt.file,*opt.others],opt.sheet,opt.header,opt.encoding)
    else:
        table=read_table(opt.file,opt.sheet,opt.header,opt.encoding)
    base={"ok":True,"input":table.describe()}
    if opt.command=="inspect":
        return base
    brand=Brand.from_file(opt.template)
    if opt.command in ("clean","merge"):
        records=clean(table,opt)
        base["kept"]=sum(r.action=="保留" for r in records)
        base["excluded"]=len(records)-base["kept"]
        base["flagged"]=sum(bool(r.flags) for r in records)
        name="合并结果.xlsx" if opt.command=="merge" else "清洗结果.xlsx"
        writers={name:lambda dest:cleaning(dest,table,records,brand,opt)}
    else:
        result=Report(table,opt,brand)
        base.update({"total":str(result.total.net),"unit":brand.unit,"count":result.total.count,
                     "groups":len(result.groups),"excluded":result.excluded,"rules":result.rules,
                     "period":result.period,"exceptions":result.explanation})
        writers={}
        if opt.command=="analyze":
            writers["分析汇总.xlsx"]=lambda dest:analysis(dest,table,result)
        else:
            for fmt in opt.formats:
                writers["月报."+fmt]={"xlsx":lambda dest:analysis(dest,table,result),
                                   "docx":lambda dest:document(dest,result),
                                   "pptx":lambda dest:presentation(dest,result)}[fmt]
    opt.out.mkdir(mode=0o700,parents=True,exist_ok=True)
    target=opt.out/(datetime.now().strftime("%Y%m%d-%H%M%S")+"-"+uuid4().hex[:8])
    files=[]
    # Publish only after every requested file has been re-read. A failed
    # run never overwrites another report or leaves a half-finished batch.
    with TemporaryDirectory(dir=opt.out,prefix=".wt-") as work:
        for name,writer in writers.items():
            candidate=Path(work)/name
            writer(candidate)
            with zipfile.ZipFile(candidate) as contents:
                if contents.testzip() or "[Content_Types].xml" not in contents.namelist():
                    raise Issue("CHECK","文件包完整性核验失败。")
            files.append({"path":str(target/name),"sha256":fingerprint(candidate),"bytes":candidate.stat().st_size})
        for source,original,_ in table.sources or [(table.path,table.digest,table.sheet)]:
            if fingerprint(source)!=original:
                raise Issue("SOURCE_CHANGED","源文件在核算期间已发生变化，请根据最新版本重试。",file=source.name)
        os.rename(work,target)
    base["files"]=files
    return base


def main():
    try:
        result=run(options())
        print(json.dumps(result,ensure_ascii=False))
    except Issue as problem:
        print(json.dumps(problem.info,ensure_ascii=False))
        return 2
    except (OSError,ValueError,zipfile.BadZipFile,csv.Error,KeyError,OverflowError) as problem:
        print(json.dumps({"ok":False,"code":"READ_OR_WRITE","type":type(problem).__name__,
                          "message":"请检查文件格式、编码、可用空间和目录权限。"},ensure_ascii=False))
        return 1
    return 0


if __name__=="__main__":
    sys.exit(main())

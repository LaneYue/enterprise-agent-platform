"""No customer material is required to verify an office delivery."""
import json
from io import BytesIO
import tempfile
import unittest
from contextlib import chdir
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook, load_workbook
from pptx import Presentation

from workthink_office.__main__ import options, run
from workthink_office.source import Issue, fingerprint, month, number
from workthink_office.intake import convert
from workthink_office.dataset import materialize


class BusinessTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home=Path(temp.name)
        self.out=self.home/"成果"

    def file(self, content, name="样本.csv", encoding="utf-8-sig"):
        path=self.home/name
        path.write_bytes(content.encode(encoding))
        return path

    def execute(self,command,path,*args):
        cmd=[command,str(path),*map(str,args)]
        if command!="inspect":
            cmd.extend(["--out",str(self.out)])
        return run(options(cmd))

    def problem(self,code,*args):
        with self.assertRaises(Issue) as exc:
            self.execute(*args)
        self.assertEqual(exc.exception.info["code"],code)
        return exc.exception.info

    def book(self,result):
        path=result["files"][0]["path"]
        book=load_workbook(path,data_only=False)
        self.addCleanup(book.close)
        return book

    def source_book(self, rows):
        path=self.home/"原件.xlsx"
        book=Workbook()
        for row in rows:
            book.active.append(row)
        book.save(path)
        return path

    def test_default_output_batch_uses_current_directory(self):
        source=self.file("地区,金额\n南,100\n")
        with chdir(self.home):
            result=run(options(["clean",str(source)]))
            file=Path(result["files"][0]["path"])
            self.assertTrue(file.is_file())
            self.assertEqual(file.parent.parent,Path("."))
            self.assertFalse(self.out.exists())

    def test_validate_identifiers_before_period_filter_and_deduplication(self):
        rows=[["流水","日期","地区","金额"],["=ROW()","2026-10","南",80],
              ["=ROW()","2026-11","南",100],[4,"2026-11","北",50]]
        path=self.source_book(rows)
        first=("--id","流水","--duplicates","first")
        args=("report",path,"--period","2026-11",*first)
        self.assertEqual(self.problem("REVIEW",*args)["review"]["formula"]["rows"],[2,3])
        self.problem("REVIEW","clean",path,"--duplicates","exact")
        other=self.file("流水,日期,地区,金额\n5,2026-11,东,40\n")
        merged=self.problem("REVIEW","merge",other,path,*first)["review"]["formula"]
        self.assertEqual([(s[1],s[3]) for s in merged["sources"]],[(path.name,2),(path.name,3)])
        rows[1][0]="#DIV/0!"
        rows[2][0]=3
        self.assertEqual(self.problem("REVIEW","clean",self.source_book(rows),*first)["review"]["formula"]["rows"],[2])
        self.assertFalse(self.out.exists())
        rows[1][0]=2
        self.source_book(rows)
        result=self.execute(*args)
        self.assertEqual(result["total"],"150.00")
        self.assertEqual([v[0] for v in list(self.book(result)["计入明细"].values)[1:]],[3,4])
        _,doc,slides=[entry["path"] for entry in result["files"]]
        self.assertEqual(Document(doc).tables[0].rows[-1].cells[-1].text,"150.00")
        self.assertIn("150.00",[s.text for s in Presentation(slides).slides[0].shapes if s.has_text_frame])

    def test_a_refund_alone_cannot_assign_an_income_month(self):
        header="地区,类型,金额,退款日期\n"
        refund="南,退款,10,2026-11-01\n"
        src=self.file(header+"南,收入,100,\n"+refund)
        args=("report",src,"--refund-period","settled")
        for flags in [(),("--all-periods",)]:
            self.assertEqual(self.problem("PERIOD",*args,*flags)["rows"],[2])
        self.assertEqual(self.problem("REVIEW",*args,"--period","2026-11")["review"]["invalid"]["rows"],[2])
        self.file(header+refund)
        result=self.execute(*args,"--formats","xlsx")
        self.assertEqual((result["period"],result["total"]),("2026-11","-10.00"))
        self.assertEqual(self.execute(*args,"--period","2026-11","--formats","xlsx")["total"],"-10.00")
        self.file(header+"南,收入,100,\n")
        self.assertEqual(self.execute(*args,"--formats","xlsx")["period"],"全部记录")

    def test_ambiguous_positive_refunds_need_a_decision(self):
        src=self.file("地区,类型,日期,金额,退款日期\n南,收入,2026-11,100,\n南,,2026-11,30,2026-12\n")
        args=("analyze",src,"--kind","类型","--refund-period","settled","--period","2026-11")
        self.assertEqual(self.problem("REVIEW",*args)["review"]["transactionKind"]["rows"],[3])
        result=self.execute(*args,"--invalid","exclude")
        self.assertEqual((result["total"],result["excluded"]),("100.00",1))
        self.assertIn("交易类型不明",str(list(self.book(result)["核对清单"].values)))

    def test_currency_sign_is_checked_against_template_and_column(self):
        template=self.file(json.dumps(dict(organization="测试",title="核算",unit="USD",accent="193052")),"unit.json")
        for content in ["地区,金额\n南,￥100\n北,10\n","地区,金额,币种\n南,¥100,USD\n北,10,USD\n"]:
            self.assertEqual(self.problem("CURRENCY","report",self.file(content),"--template",template)["rows"],[2])
        self.problem("CURRENCY","report",self.file("地区,金额\n南,¥100\n"))
        src=self.file("地区,金额,币种\n南,￥100,CNY\n北,10,人民币\n")
        self.assertEqual(self.execute("analyze",src)["total"],"110.00")

    def test_fractional_second_snapshot_preserves_original_month_and_total(self):
        src=self.source_book([["地区","日期","金额"],["北",datetime(2026,11,3,9,0,1,120000),100],
                              ["南",datetime(2026,11,4,9,0,1),30]])
        copy=self.home/"副本.xlsx"
        materialize(json.loads(convert(BytesIO(src.read_bytes()),"xlsx")),copy)
        for path in (src,copy):
            self.assertEqual(self.execute("analyze",path,"--period","2026-11")["total"],"130.00")
        for fraction in ["1","123","123456"]:
            self.assertEqual(month("2026-11-30T23:59:59."+fraction),"2026-11")
        for value in ["24:00:00","23:60:00.3","00:01:60","00:01:02.","23:59:59.1234567"]:
            self.assertIsNone(month("2026-11-30T"+value))

    def test_text_matches_with_different_types_require_review(self):
        path=self.source_book([["地区","金额"],["北",100],["北","100"],["北","100"]])
        summary=self.execute("inspect",path)["input"]
        self.assertEqual((summary["repeatedRows"],summary["suspectedRows"]),(1,1))
        self.assertEqual(self.problem("REVIEW","report",path)["review"]["duplicates"]["rows"],[3,4])
        for cmd in ["clean","analyze"]:
            result=self.execute(cmd,path,"--duplicates","exact")
            self.assertEqual(result["excluded"],1)
            self.assertIn("疑似重复",str(list(self.book(result)["核对清单"].values)))
        other=self.file("金额,地区\n100,北\n")
        merged=self.execute("merge",path,other,"--duplicates","exact")
        self.assertEqual((merged["kept"],merged["excluded"],merged["input"]["suspectedRows"]),(2,2,1))

    def test_monthly_review_recovery_and_three_editable_files(self):
        src=self.file("流水,区域,订单日期,退款日期,交易类型,金额\n"
                      "001,上海,2026-11-01,,收入,1789.53\n"
                      "002,北京,2026-11-02,,收入,583.20\n"
                      "003,北京,2026-10-22,2026-11-09,退款,38.17\n"
                      "004,上海,2026-11-01,2026-12-03,退款,90.21\n"
                      "005,北京,2026-11-08,,收入,31.53\n"
                      "005,北京,2026-11-08,,收入,31.53\n")
        before=fingerprint(src)
        args=("report",src,"--period","2026-11")
        review=self.problem("REVIEW",*args)["review"]
        self.assertEqual(review["refundPeriod"]["rows"],[4,5])
        self.assertEqual(review["duplicates"]["rows"],[7])
        self.assertFalse(self.out.exists())
        args+=("--duplicates","exact","--refund-period","settled")
        result=self.execute(*args)
        self.assertEqual((result["total"],result["count"],result["excluded"]),("2366.09",4,2))
        self.assertEqual(fingerprint(src),before)
        self.assertEqual(len(result["files"]),3)
        for entry in result["files"]:
            self.assertEqual(fingerprint(Path(entry["path"])),entry["sha256"])
        xlsx,docx,pptx=[entry["path"] for entry in result["files"]]
        book=self.book(result)
        self.assertEqual([r[0] for r in list(book["计入明细"].values)[1:]],[2,3,4,6])
        self.assertEqual([r[0] for r in list(book["核对清单"].values)[1:]],[4,5,7])
        self.assertNotIn("缺失 退款日期",str(list(book["核对清单"].values)))
        self.assertEqual(book["来源明细"]["C2"].value,"001")
        self.assertEqual(book["汇总"]["E7"].data_type,"n")
        with ZipFile(xlsx) as archive:
            self.assertIn("xl/charts/chart1.xml",archive.namelist())
            self.assertIn(b"<v>576.56</v>",archive.read("xl/worksheets/sheet1.xml"))
        self.assertEqual(Document(docx).tables[0].rows[-1].cells[-1].text,"2,366.09")
        slides=Presentation(pptx).slides
        self.assertEqual(len(slides),3)
        self.assertIn("2,366.09",[s.text for s in slides[0].shapes if s.has_text_frame])
        second=self.execute(*args,"--formats","xlsx")
        self.assertNotEqual(second["files"][0]["path"],xlsx)
        self.assertEqual(fingerprint(Path(xlsx)),result["files"][0]["sha256"])

    def test_order_month_and_out_of_scope_transactions(self):
        src=self.file("订单日期,退款日期,类型,地区,金额\n"
                      "2026-11-01,,收入,北,100.10\n"
                      "2026-11-02,2026-12-01,退款,北,20.05\n"
                      "2026-07-01,2026-08-01,退款,南,500\n"
                      "2026-07-01,2026-08-01,退款,南,500\n")
        args=("analyze",src,"--period","2026-11")
        self.assertEqual(self.problem("REVIEW",*args)["review"]["refundPeriod"]["rows"],[3])
        self.assertEqual(self.execute(*args,"--refund-period","order")["total"],"80.05")
        self.assertEqual(self.execute(*args,"--refund-period","settled")["total"],"100.10")

    def test_clean_identifiers_formulas_and_tabs(self):
        src=self.home/"工作簿.xlsx"
        book=Workbook()
        first=book.active
        first.title="明细"
        first.append(["备注"])
        first.append(["代码","地区","金额"])
        first.append([13,"  甲  ",50])
        first["A3"].number_format="00000"
        first.append(["00013","乙","=5+2"])
        first.append([None,None,None])
        first.append([None,"甲",61])
        first.append([None,"乙",7])
        book.create_sheet("说明")
        book.save(src)
        args=("--sheet","明细","--header","2")
        self.assertEqual(self.problem("SHEET","inspect",src)["sheets"],["明细","说明"])
        overview=self.execute("inspect",src,*args)["input"]
        self.assertEqual(overview["columns"][2]["formulas"],1)
        self.assertEqual(overview["blankRows"],1)
        self.assertEqual(self.problem("REVIEW","analyze",src,*args,"--invalid","exclude")["review"]["formula"]["rows"],[4])
        result=self.execute("clean",src,*args,"--id","代码","--duplicates","first")
        self.assertEqual(result["kept"],3)
        rebuilt=self.book(result)
        self.assertEqual(list(rebuilt["清洗结果"].values)[1],("00013","甲",50))
        self.assertEqual(rebuilt["来源明细"]["E3"].value,"=5+2")
        self.assertEqual(rebuilt["来源明细"]["E3"].data_type,"s")

    def test_merge_by_headers_and_trace_across_sources(self):
        a=self.file("订单,地区,金额\n01, 南 ,50\n\n02,北,35\n")
        b=self.file("金额\t地区\t订单\n50\t南\t01\n15\t西\t03\n","来源.tsv")
        result=self.execute("merge",a,b,"--duplicates","exact")
        self.assertEqual((result["kept"],result["excluded"]),(3,1))
        self.assertEqual(len(result["input"]["files"]),2)
        wb=self.book(result)
        self.assertEqual(list(wb["清洗结果"].values)[-1],("03","西","15"))
        self.assertEqual(list(wb["来源明细"].values)[3][:6],(5,"重复排除",2,"来源.tsv","TSV",2))
        self.assertIn("整行空白",str(list(wb["核对清单"].values)))
        other=self.file("编号,地区,金额\n1,北,50\n","异构.csv")
        self.assertEqual(self.problem("SCHEMA","merge",a,other)["missing"],["订单"])
        self.problem("INPUT","merge",a,a)

    def test_invalid_values_and_mixed_dates(self):
        src=self.file("地区,日期,金额\n甲,2026-05-01,1.12\n甲,2026-06-01,3.05\n甲,2026-06-01,未录入\n")
        self.assertEqual(self.problem("REVIEW","report",src)["review"]["invalid"]["rows"],[4])
        self.problem("PERIOD","report",src,"--invalid","exclude")
        self.assertEqual(self.execute("report",src,"--invalid","exclude","--all-periods","--formats","docx")["total"],"4.17")
        self.problem("PERIOD","report",src,"--period","2026-13")
        self.problem("COLUMN","analyze",src,"--group","金额")
        self.problem("COLUMN","clean",src,"--duplicates","first")

    def test_missing_refund_date_and_duplicate_scope(self):
        src=self.file("地区,订单日期,交易类型,金额\n北,2026-11-01,收入,10\n北,2026-11-01,退款,6.50\n")
        self.assertEqual(self.problem("REVIEW","report",src,"--refund-period","settled")["review"]["invalid"]["rows"],[3])
        self.assertEqual(self.execute("analyze",src,"--refund-period","order")["total"],"3.50")

    def test_currency_and_template(self):
        path=self.file("部门,金额,币种\n甲,1,USD\n乙,2,人民币\n")
        self.problem("CURRENCY","analyze",path)
        path=self.file("部门,金额,币种\n甲,1,USD\n")
        self.problem("CURRENCY","report",path)
        config={"title":"费用明细","organization":"测试部","unit":"USD","accent":"193052"}
        template=self.file(json.dumps(config),"样式.json")
        result=self.execute("report",path,"--template",template,"--formats","xlsx")
        self.assertEqual(self.book(result)["汇总"]["A1"].value,"费用明细")
        config["accent"]="F7F7F7"
        self.problem("TEMPLATE","report",path,"--template",self.file(json.dumps(config),"浅色.json"))

    def test_invalid_headers_width_encoding_and_literals(self):
        self.problem("HEADER","inspect",self.file("金额, 金 额\n1,2\n"))
        self.problem("WIDTH","inspect",self.file("地区,金额\n南,4,多余\n"))
        self.problem("EMPTY","inspect",self.file("地区,金额\n,\n"))
        src=self.file("地区,金额\n=1+2,3.03\n元,5.00\n",encoding="gb18030")
        self.problem("ENCODING","inspect",src)
        wb=self.book(self.execute("analyze",src,"--encoding","gb18030"))
        self.assertEqual(wb["汇总"]["A7"].value,"=1+2")
        self.assertEqual(wb["汇总"]["A7"].data_type,"s")

    def test_money_and_month(self):
        for s in ["￥-1,052.03","-¥1，052.03","-1052.03"]:
            self.assertEqual(number(s),Decimal("-1052.03"))
        for s in ["NaN","12345,10","2.999","1.1万","1e5","10000000000000","=2+2",None]:
            self.assertIsNone(number(s))
        for dt in ["2024年2月29日","2024-02","2024/02/01 11:13:45",date(2024,2,1)]:
            self.assertEqual(month(dt),"2024-02")
        self.assertIsNone(month("2025-02-29"))

    def test_signed_plot_keeps_negative_groups_below_zero(self):
        result=self.execute("analyze",self.file("地区,金额\n甲,158.14\n乙,-22.51\n丙,0\n"))
        self.assertEqual(result["total"],"135.63")
        with ZipFile(result["files"][0]["path"]) as archive:
            self.assertIn(b"lineChart",archive.read("xl/charts/chart1.xml"))
            self.assertIn(b"<v>-22.51</v>",archive.read("xl/worksheets/sheet1.xml"))

    def test_failed_write_or_changed_source_never_publishes(self):
        path=self.file("地区,金额\n南,100.01\n")
        with patch("workthink_office.__main__.presentation",side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.execute("report",path)
        self.assertEqual(list(self.out.iterdir()),[])
        with patch("workthink_office.__main__.fingerprint",return_value="invalid"):
            self.problem("SOURCE_CHANGED","clean",path)
        self.assertEqual(list(self.out.iterdir()),[])

    def test_authorized_dataset_keeps_ids_types_and_formula_like_text(self):
        rows=[["0001","=10+1",Decimal("576.56"),True],["0002","东区",None,False]]
        path=self.home/"企业数据.xlsx"
        materialize({"fields":["编号","来源","金额","确认"],"records":rows},path)
        book=load_workbook(path)
        self.addCleanup(book.close)
        self.assertEqual(book.active["A2"].value,"0001")
        self.assertEqual(book.active["B2"].value,"=10+1")
        self.assertEqual(book.active["B2"].data_type,"s")
        self.assertEqual(book.active["C2"].data_type,"n")
        self.assertEqual(book.active["D2"].data_type,"b")
        parsed=json.loads(convert(BytesIO(path.read_bytes()),"xlsx"),parse_float=Decimal)
        self.assertEqual(parsed["records"],rows)

    def test_administrator_csv_and_formula_intake(self):
        raw="标题\n地区,金额\n东区,725.24\n\n西区,281.90\n".encode("gb18030")
        parsed=json.loads(convert(BytesIO(raw),"csv",header=2,encoding="gb18030"))
        self.assertEqual(parsed["records"],[["东区","725.24"],["西区","281.90"]])
        self.assertEqual(parsed["blank"],1)
        book=Workbook()
        book.active.append(["地区","金额"])
        book.active.append(["西区","=5+2"])
        stream=BytesIO()
        book.save(stream)
        stream.seek(0)
        with self.assertRaises(Issue) as problem:
            convert(stream,"xlsx")
        self.assertEqual(problem.exception.info["code"],"FORMULA")


if __name__=="__main__":
    unittest.main(verbosity=2)

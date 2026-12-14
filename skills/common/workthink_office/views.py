"""Editable document and slide layouts. All numbers come from the ledger."""
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from pptx import Presentation
from pptx.util import Inches, Pt as SlidePt
from pptx.dml.color import RGBColor as SlideColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN

from .report import money, brief_label
from .source import Issue

INK, GRAY, PALE = "1B2941", "526477", "EEF3F6"
FONT = "Microsoft YaHei"


def document(path, report):
    doc=Document()
    brand=report.brand
    accent=brand.accent
    section=doc.sections[0]
    section.page_width=Cm(21)
    section.page_height=Cm(29.7)
    section.left_margin=section.right_margin=Cm(2.1)
    section.top_margin=section.bottom_margin=Cm(2.25)
    style=doc.styles["Normal"]
    style.font.size=Pt(10.5)
    style.font.name=FONT
    style.element.rPr.rFonts.set(qn("w:eastAsia"),FONT)
    style.font.color.rgb=RGBColor.from_string(INK)
    style.paragraph_format.line_spacing=1.3
    style.paragraph_format.space_after=Pt(6)
    doc.core_properties.title=report.title
    doc.core_properties.author=brand.organization

    def label(p, value, size=10, color=INK, bold=False):
        run=p.add_run(str(value))
        run.font.name=FONT
        run.font.size=Pt(size)
        run.font.bold=bold
        run.font.color.rgb=RGBColor.from_string(color)
        run._element.rPr.rFonts.set(qn("w:eastAsia"),FONT)

    def heading(value):
        p=doc.add_heading(level=1)
        p.paragraph_format.space_before=Pt(14)
        p.paragraph_format.space_after=Pt(6)
        label(p,value,13,accent,True)

    label(section.header.paragraphs[0],brand.organization+"     /     "+report.period,9,GRAY)
    footer=section.footer.paragraphs[0]
    label(footer,"来源  "+brief_label(report.name,38)+"    ·    "+brief_label(report.sheet,18)+"      /      ",8,GRAY)
    page=OxmlElement("w:fldSimple")
    page.set(qn("w:instr"),"PAGE")
    footer._p.append(page)
    label(doc.add_paragraph(),report.title,24,INK,True)
    label(doc.add_paragraph(),"净额    "+money(report.total.net)+" "+brand.unit,18,accent,True)
    doc.add_paragraph(report.reconciliation)
    doc.add_paragraph(report.finding)
    heading("分组表现" if len(report.groups)<=8 else "净额前八组")
    t=doc.add_table(rows=0,cols=5)
    t.autofit=False
    widths=[4.7,1.6,3.5,3.5,3.5]
    for col,width in zip(t.columns,widths):
        col.width=Cm(width)
    rows=[["分组","笔数","正向金额","负向金额","净额"]]
    for group in report.groups[:8]+[report.total]:
        rows.append([brief_label(group.label,16),str(group.count)]+[money(v) for v in group.values()[2:]])
    if len(report.groups)>8:
        rows[-1][0]="全部分组合计"
    for i,values in enumerate(rows):
        row=t.add_row()
        if i==0:
            row._tr.get_or_add_trPr().append(OxmlElement("w:tblHeader"))
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        for j,(cell,value) in enumerate(zip(row.cells,values)):
            cell.width=Cm(widths[j])
            p=cell.paragraphs[0]
            p.paragraph_format.space_before=p.paragraph_format.space_after=Pt(5)
            if j:
                p.alignment=WD_ALIGN_PARAGRAPH.RIGHT
            is_total=i==len(rows)-1
            label(p,value,8 if len(value)>13 else 9,"FFFFFF" if not i else INK,is_total or not i)
            shade=OxmlElement("w:shd")
            shade.set(qn("w:fill"),accent if not i else ("DDEBF3" if is_total else (PALE if i%2 else "FFFFFF")))
            cell._tc.get_or_add_tcPr().append(shade)
    heading("范围与核对")
    doc.add_paragraph(report.scope+report.explanation)
    for rule in report.rules:
        label(doc.add_paragraph(),rule,9,GRAY)
    if report.invalid:
        label(doc.add_paragraph(),"请核对异常排除行后再使用本报告。",10,"9B432C",True)
    doc.save(path)
    saved=Document(path)
    if saved.tables[0].rows[-1].cells[-1].text!=money(report.total.net):
        raise Issue("CHECK","Word 合计核对失败。")


def presentation(path,report):
    slides=Presentation()
    slides.slide_width=Inches(13.333)
    slides.slide_height=Inches(7.5)
    brand=report.brand
    accent=brand.accent
    slides.core_properties.title=report.title
    slides.core_properties.author=brand.organization

    def box(slide,x,y,w,h,color):
        item=slide.shapes.add_shape(MSO_SHAPE.RECTANGLE,Inches(x),Inches(y),Inches(w),Inches(h))
        item.fill.solid()
        item.fill.fore_color.rgb=SlideColor.from_string(color)
        item.line.fill.background()
        item.shadow.inherit=False

    def write(slide,x,y,w,h,value,size=16,color=INK,bold=False,right=False):
        shape=slide.shapes.add_textbox(Inches(x),Inches(y),Inches(w),Inches(h))
        tf=shape.text_frame
        tf.word_wrap=True
        tf.margin_bottom=tf.margin_top=tf.margin_left=tf.margin_right=0
        para=tf.paragraphs[0]
        para.alignment=PP_ALIGN.RIGHT if right else PP_ALIGN.LEFT
        run=para.add_run()
        run.text=str(value)
        run.font.name=FONT
        run.font.size=SlidePt(size)
        run.font.bold=bold
        run.font.color.rgb=SlideColor.from_string(color)

    def slide_at(num,title):
        slide=slides.slides.add_slide(slides.slide_layouts[6])
        write(slide,.68,.34,8.8,.38,brand.organization,13,accent,True)
        write(slide,9.24,.34,3.4,.38,report.period,13,GRAY,right=True)
        write(slide,.68,.95,12,.7,title,29 if len(title)<21 else 23,INK,True)
        box(slide,.68,6.82,11.97,.015,"D4DEE4")
        write(slide,.68,6.94,10.6,.3,"来源  "+brief_label(report.name,35)+"    /    "+brief_label(report.sheet,18),11,GRAY)
        write(slide,11.45,6.94,1.2,.3,"%02d / 03"%num,11,GRAY,right=True)
        return slide

    first=slide_at(1,report.title)
    box(first,.68,2.02,11.97,2.14,accent)
    write(first,1.04,2.32,10.8,.42,"净额合计（"+brand.unit+"）",16,"FFFFFF")
    write(first,1,2.80,11,.99,money(report.total.net),43,"FFFFFF",True)
    for i,(title,value) in enumerate([("正向金额",money(report.total.positive)),("负向金额",money(report.total.negative)),
                                       ("计入记录",str(report.total.count)+" 条")]):
        x=.70+4.15*i
        write(first,x,4.69,3.9,.38,title,15,GRAY)
        write(first,x,5.19,3.9,.55,value,20 if len(value)>12 else 24,INK,True)
    write(first,.7,6.05,11.8,.59,report.scope,15,GRAY)
    slide=slide_at(2,"按净额排序的前七组" if len(report.groups)>7 else "各组净额对比")
    groups=report.groups[:7]
    maximum=max(abs(g.net) for g in groups) or 1
    mixed=any(g.net<0 for g in groups)
    origin=6.46 if mixed else 3.45
    extent=3.01 if mixed else 6.25
    write(slide,10.22,1.40,2.35,.34,"单位  "+brand.unit,13,GRAY,right=True)
    box(slide,origin,1.94,.015,3.95,"B6C4CF")
    for i,g in enumerate(groups):
        y=1.96+i*.55
        write(slide,.68,y,2.67,.45,brief_label(g.label,10),14)
        width=float(abs(g.net)/maximum)*extent
        if width>0:
            box(slide,origin-width if g.net<0 else origin,y+.06,max(width,.01),.25,accent if g.net>=0 else "AC513D")
        write(slide,9.83,y,2.73,.43,money(g.net),14,INK,True,right=True)
    write(slide,.68,6.02,11.88,.72,report.finding,14,GRAY)
    slide=slide_at(3,"数据范围与核对")
    for i,(title,body) in enumerate([("样本范围",report.scope+report.explanation),
      ("核算结果",report.reconciliation),("处理口径"," · ".join(report.rules))]):
        y=1.99+i*1.48
        box(slide,.68,y,.055,1.07,accent)
        write(slide,.98,y,1.94,.58,title,17,accent,True)
        write(slide,3.08,y,9.5,1.35,body,15 if len(body)<90 else 12)
    slides.save(path)
    reopened=Presentation(path)
    if len(reopened.slides)!=3 or not any(getattr(s,"text",None)==money(report.total.net) for s in reopened.slides[0].shapes):
        raise Issue("CHECK","演示文稿合计核对失败。")

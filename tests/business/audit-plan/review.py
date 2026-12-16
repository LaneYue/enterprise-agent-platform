"""Strict comparison for simple Word tables. Report positions, never cell data."""
import json
import sys
from collections import Counter
from io import BytesIO
from xml.etree import ElementTree as ET
from zipfile import ZipFile

NS = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def body(path):
    with ZipFile(path) as package:
        part = 'word/document.xml'
        names = package.namelist()
        if names.count(part) != 1 or '[Content_Types].xml' not in names or '_rels/.rels' not in names:
            raise ValueError('invalid package')
        if package.getinfo(part).file_size > 64 * 1024 * 1024:
            raise ValueError('oversized XML')
        xml = package.read(part)
    if b'<!DOCTYPE' in xml or b'\x00' in xml:
        raise ValueError('unsupported XML')
    root = ET.fromstring(xml)
    return root.find(NS + 'body')


def prop(node, path, key='val'):
    if node is not None:
        child = node.find('/'.join(NS + part for part in path.split('/')))
        if child is not None:
            return child.get(NS + key)


def text(p):
    controls = {NS + 'br': '\n', NS + 'cr': '\n', NS + 'tab': '\t'}
    # Paragraph properties may contain tab stops, which are not typed tabs.
    return ''.join((x.text or '') if x.tag == NS + 't' else controls.get(x.tag, '')
                   for run in p.iter(NS + 'r') for x in run)


def cells(row):
    return tuple('\n'.join(text(p) for p in c.findall(NS + 'p')) for c in row.findall(NS + 'tc'))


def layout(node):
    return [[(child.tag, child.attrib) for child in section] for section in node.iter(NS + 'sectPr')]


def check_style(table):
    errors = set()
    borders = table.find(NS + 'tblPr/' + NS + 'tblBorders')

    def width(node, side):
        if prop(node, side) != 'single':
            return 0
        return int(prop(node, side, 'sz') or 0)

    def visible(node, side):
        return prop(node, side) not in (None, 'none', 'nil', '0')

    def unwanted(node):
        return any(visible(node, side) for side in
                   ('insideH', 'insideV', 'left', 'right', 'start', 'end', 'tl2br', 'tr2bl'))

    top, bottom = width(borders, 'top'), width(borders, 'bottom')
    if min(top, bottom) <= 4 or unwanted(borders):
        errors.add('顶线、底线或额外框线')
    rows = table.findall(NS + 'tr')
    for i, row in enumerate(rows):
        for c in row.findall(NS + 'tc'):
            if prop(c, 'tcPr/vAlign') != 'center' or any(
                    prop(p, 'pPr/jc') != 'center' for p in c.findall(NS + 'p')):
                errors.add('单元格居中')
            edges = c.find(NS + 'tcPr/' + NS + 'tcBorders')
            if ((i == 0 and visible(edges, 'top') and width(edges, 'top') <= 4)
                    or (i == len(rows) - 1 and visible(edges, 'bottom') and width(edges, 'bottom') <= 4)):
                errors.add('顶线或底线被覆盖')
            if i == 0 and not 0 < width(edges, 'bottom') < min(top, bottom):
                errors.add('表头细线')
            if (unwanted(edges) or (0 < i < len(rows) - 1 and visible(edges, 'bottom'))
                    or (i > 0 and visible(edges, 'top'))):
                errors.add('额外框线')
    return errors


def check_rows(template, actual, rows):
    expected = [tuple(r) for r in rows]
    reference = template.find(NS + 'tr')
    observed = [cells(tr) for tr in actual.findall(NS + 'tr')]
    errors = check_style(actual)
    if not observed or observed[0] != cells(reference):
        errors.add('表头')

    def grid(t):
        return [col.get(NS + 'w') for col in t.findall(NS + 'tblGrid/' + NS + 'gridCol')]

    if grid(template) != grid(actual):
        errors.add('列宽')
    if observed[1:] != expected:
        want, got = Counter(expected), Counter(observed[1:])
        if want == got:
            errors.add('行顺序')
        else:
            errors.add(f'缺少 {sum((want - got).values())} 行，多出 {sum((got - want).values())} 行')
    return sorted(errors)


def compare(template, candidate, expected):
    # Bind tables to captions in the body, independently of any cached TOC.
    tables = {}
    for i, node in enumerate(template):
        if node.tag != NS + 'tbl':
            continue
        if not i or template[i - 1].tag != NS + 'p':
            raise ValueError('missing caption')
        title = text(template[i - 1]).strip()
        if not title or title in tables:
            raise ValueError('ambiguous caption')
        tables[title] = node
    if not tables or [s['title'] for s in expected] != list(tables):
        raise ValueError('invalid expectations')
    issues = []
    if layout(template) != layout(candidate):
        issues.append('分节或页面设置')
    for run in candidate.iter(NS + 'r'):
        fonts = run.find(NS + 'rPr/' + NS + 'rFonts')
        if text(run).strip() and (fonts is None or any('theme' in key.lower() for key in fonts.attrib)
                                  or any(fonts.get(NS + name) != 'Times New Roman'
                                         for name in ('ascii', 'hAnsi', 'eastAsia', 'cs'))):
            issues.append('需复核字体或继承样式')
            break
    headings = [(i, text(p).strip()) for i, p in enumerate(candidate) if p.tag == NS + 'p'
                and not (prop(p, 'pPr/pStyle') or '').upper().startswith('TOC')
                and text(p).strip() in tables]
    if [title for _, title in headings] != list(tables):
        return issues + ['表题缺失、重复或顺序改变']
    matched = 0
    for n, ((i, title), rule) in enumerate(zip(headings, expected), 1):
        following = candidate[i + 1] if i + 1 < len(candidate) else None
        tag = following.tag if following is not None else None
        label = f'第 {n} 表'
        if 'rows' in rule:
            rows = rule['rows']
            columns = len(cells(tables[title].find(NS + 'tr')))
            if ('marker' in rule or not isinstance(rows, list) or not rows or not columns or
                    any(not isinstance(row, list) or len(row) != columns or
                        not all(isinstance(x, str) for x in row) for row in rows)):
                raise ValueError('invalid row declaration')
            if tag != NS + 'tbl':
                issues.append(label + '缺少表体')
                continue
            matched += 1
            issues.extend(label + ' ' + msg for msg in check_rows(tables[title], following, rows))
        else:
            if rule.get('marker') not in ('无', '待核实'):
                raise ValueError('expected a marker')
            if (tag != NS + 'p' or text(following).strip() != rule['marker'] or
                    prop(following, 'pPr/jc') != 'center'):
                issues.append(label + '空表文字或居中')
            end = headings[n][0] if n < len(headings) else len(candidate)
            if any(text(p).strip().startswith(('备注', '说明', '注：', '列表依据'))
                   for p in candidate[i + 2:end] if p.tag == NS + 'p'):
                issues.append(label + '空表备注未删')
    if len(list(candidate.iter(NS + 'tbl'))) != matched:
        issues.append('未关联的表格')
    return issues


if __name__ == '__main__':
    with open(sys.argv[2], encoding='utf-8') as f:
        rules = json.load(f)
    print(json.dumps(compare(body(BytesIO(sys.stdin.buffer.read())), body(sys.argv[1]), rules)))

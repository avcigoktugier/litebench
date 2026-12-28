"""Excel files, checked with openpyxl as the other program."""
import datetime
import io
import zipfile

import pytest

from litebench.core import xlsx

openpyxl = pytest.importorskip('openpyxl')
ROWS = [(1, 'Şeker & "Çay" <b>', None, 2.5, b'\x00\xff'), (2 ** 60, ' a\nb ', '', 1e300, float('inf')), (-5, '007', '=1+1', 2.0, 'x\x00y\ufffe')]


def workbook(sheet, strings='', styles='', book='', **more):
    """A small workbook with the given XML inside."""
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    files = {
        'xl/workbook.xml': f'<workbook {ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">{book}<sheets><sheet name="S" sheetId="1" r:id="a"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Target="/xl/worksheets/one.xml"/></Relationships>',
        'xl/worksheets/one.xml': f'<worksheet {ns}><sheetData>{sheet}</sheetData></worksheet>',
        'xl/sharedStrings.xml': f'<sst {ns}>{strings}</sst>', 'xl/styles.xml': f'<styleSheet {ns}>{styles}</styleSheet>', **more}
    return xlsx.zip_files(files.items())


def test_what_is_written_can_be_read_by_another_program():
    data = xlsx.write([('people', ['id', 'name', 'c', 'd', 'e'], ROWS), ('empty', ['x'], [])])
    book = openpyxl.load_workbook(io.BytesIO(data))
    sheet = book['people']
    assert book.sheetnames == ['people', 'empty'] and sheet.freeze_panes == 'A2' and sheet['A1'].font.b and not sheet['A2'].font.b
    got = [[c.value for c in r] for r in sheet.iter_rows()]
    assert got[1] == [1, 'Şeker & "Çay" <b>', None, 2.5, '00FF']
    assert got[2][:2] == [str(2 ** 60), ' a\nb '] and got[2][3:] == [1e300, 'Infinity'] and got[3] == [-5, '007', '=1+1', 2, 'xy']
    assert b'<f>' not in zipfile.ZipFile(io.BytesIO(data)).read('xl/worksheets/sheet1.xml')     # text stays text, never a formula
    assert xlsx.write([('a', ['b'], [(1,)])]) == xlsx.write([('a', ['b'], [(1,)])])


def test_own_files_can_be_read_back():
    sheets = xlsx.read(xlsx.write([('people', ['id', 'name', 'c', 'd', 'e'], ROWS), ('none', [], [])]))
    assert [s.name for s in sheets] == ['people']
    assert sheets[0].rows == [['id', 'name', 'c', 'd', 'e'], ['1', 'Şeker & "Çay" <b>', '', '2.5', '00FF'],
                              [str(2 ** 60), ' a\nb ', '', '1e+300', 'Infinity'], ['-5', '007', '=1+1', '2.0', 'xy']]


def test_names_of_sheets():
    names = ['a/b', 'A_B', '', 'x' * 40, 'x' * 40, "'q'", '[t]:*?']
    book = openpyxl.load_workbook(io.BytesIO(xlsx.write([(n, ['c'], []) for n in names])))
    assert book.sheetnames == ['a_b', 'A_B_2', 'Sheet', 'x' * 28, 'x' * 28 + '_2', '_q_', '_t____']


def test_long_text_is_cut_and_many_columns_have_names():
    data = xlsx.write([('t', [f'c{i}' for i in range(800)], [['x' * 40000, '😀' * 20000]])])
    sheet = openpyxl.load_workbook(io.BytesIO(data)).active
    assert len(sheet['A2'].value) == 32767 and sheet['B2'].value == '😀' * 16383 and sheet['ADT1'].value == 'c799'
    assert xlsx.read(data)[0].rows[0][799] == 'c799'


def test_a_workbook_of_another_program():
    book = openpyxl.Workbook()
    s = book.active
    s.title = 'Ünlü'
    s.append(['text', 'day', 'moment', 'time', 'number', 'yes', 'own format'])
    s.append(['ş', datetime.date(2026, 1, 31), datetime.datetime(2026, 1, 31, 13, 5, 9), datetime.time(8, 30), 0.1 + 0.2, True, 46053])
    s['G2'].number_format = '"on" dd/mm/yyyy'
    s['C5'] = 1e-5
    s['D5'], s['E5'] = 12.5, 7
    s['D5'].number_format = '#,##0.00 "days";[Red]-0.0'
    book.create_sheet('blank')
    out = io.BytesIO()
    book.save(out)
    assert xlsx.read(out.getvalue()) == [('Ünlü', [
        ['text', 'day', 'moment', 'time', 'number', 'yes', 'own format'],
        ['ş', '2026-01-31', '2026-01-31 13:05:09', '08:30:00', '0.3', '1', '2026-01-31'], ['', '', '0.00001', '12.5', '7']])]


def test_details_of_the_format():
    dates = '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>'
    cells = ('<row><c t="s"><v>0</v></c><c t="s"><v>9</v></c><c t="s"><v>-1</v></c><c t="e"><v>#DIV/0!</v></c><c t="str"><v>f</v></c></row><row/>'
             '<row><c r="C3"><v>0.10000000000000001</v></c><c><v>1E3</v></c><c s="1"><v>1</v></c><c s="1"><v>1e99</v></c><c s="7"><v>5</v></c></row>')
    strings = '<si><r><t>a</t></r><r><t>b</t></r><rPh><t>no</t></rPh></si>'
    assert xlsx.read(workbook(cells, strings, dates)) == [('S', [['ab', '', '', '', 'f'], ['', '', '0.1', '1000', '1899-12-31', '1e99', '5']])]
    assert xlsx.read(workbook(cells, strings, dates, '<workbookPr date1904="1"/>'))[0].rows[1][4] == '1904-01-02'


@pytest.mark.parametrize('data', [
    b'', b'hello', xlsx.zip_files([('a.txt', 'x')]), workbook('<row><c></row>'), workbook('<row><c><v>1</v></c></row>')[:-60]])
def test_files_that_are_no_workbooks(data):
    with pytest.raises(ValueError, match='not an .xlsx'):
        xlsx.read(data)


def test_damaged_content():
    data = bytearray(workbook('<row><c><v>1</v></c></row>'))
    at = data.index(b'xl/worksheets/one.xml') + 30
    data[at:at + 20] = b'\xff' * 20
    with pytest.raises(ValueError, match='not an .xlsx'):
        xlsx.read(bytes(data))


@pytest.mark.parametrize('encoding', ['utf-8', 'utf-16'])
def test_entities_are_refused(encoding):
    bomb = f'<?xml version="1.0" encoding="{encoding}"?><!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><x><row><c><v>&b;</v></c></row></x>'
    for name in ('xl/worksheets/one.xml', 'xl/sharedStrings.xml', 'xl/workbook.xml'):
        with pytest.raises(ValueError, match='document type'):
            xlsx.read(workbook('', **{name: bomb.encode(encoding)}))


def test_size_is_limited(monkeypatch):
    big = workbook('<row>' + ' ' * 3_000_000 + '</row>')
    assert len(big) < 20000 and xlsx.read(big) == []
    monkeypatch.setattr(xlsx, 'MAX_UNPACKED', 1_000_000)
    with pytest.raises(ValueError, match='too large'):
        xlsx.read(big)
    monkeypatch.setattr(xlsx, 'MAX_CELLS', 50000)
    with pytest.raises(ValueError, match='too large'):      # few bytes, but very wide rows
        xlsx.read(workbook('<row><c r="XFD1"><v>1</v></c></row>' * 5))
    with pytest.raises(ValueError, match='too large'):
        xlsx.read(workbook('<a/>' * 60000))
    for ref in ('XFE1', 'ZZZZZZZZZZZZZZZZZZ1'):
        with pytest.raises(ValueError, match='too large'):
            xlsx.read(workbook(f'<row><c r="{ref}"><v>1</v></c></row>'))


def test_zip_of_csv_files():
    z = zipfile.ZipFile(io.BytesIO(xlsx.zip_files([('şehir.csv', 'a,ş\r\n'), ('b.csv', b'\xef\xbb\xbfx')])))
    assert z.testzip() is None and z.namelist() == ['şehir.csv', 'b.csv'] and z.read('şehir.csv').decode() == 'a,ş\r\n' and z.read('b.csv') == b'\xef\xbb\xbfx'

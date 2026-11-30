from io import BytesIO
from zipfile import ZipFile
import pytest
from backend.app.materials.extract import extract, PdfRejected
from backend.tests.test_student import integration, students  # noqa: F401


def archive_bytes(parts):
    result = BytesIO()
    with ZipFile(result, 'w') as archive:
        for name, value in parts.items(): archive.writestr(name, value)
    return result.getvalue()


def word_bytes(text='Normalization reduces duplicate data.'):
    return archive_bytes({'word/document.xml': f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table content is retained.</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'})


def test_word_text_and_table_extraction(tmp_path):
    path=tmp_path/'source.docx'; path.write_bytes(word_bytes())
    result=extract(path)
    assert result['source_format']=='docx' and result['page_count']==1
    assert 'Normalization' in result['chunks'][0]['content']
    assert 'Table content' in result['chunks'][0]['content']
    assert result['chunks'][0]['splitter'].startswith('docx-section-')


@pytest.mark.parametrize('kind', ['txt','md','odt'])
def test_other_text_formats(tmp_path, kind):
    path=tmp_path/('source.'+kind)
    content='Transactions preserve consistency. తెలుగు'
    if kind=='odt':
        path.write_bytes(archive_bytes({'mimetype':'application/vnd.oasis.opendocument.text','content.xml':f'<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>{content}</text:p></office:text></office:body></office:document-content>'}))
    else: path.write_text(content,encoding='utf-8')
    assert content in extract(path)['chunks'][0]['content']


def test_powerpoint_uses_presentation_order(tmp_path):
    ns='http://schemas.openxmlformats.org'
    parts={
      'ppt/presentation.xml':f'<p:presentation xmlns:p="{ns}/presentationml/2006/main" xmlns:r="{ns}/officeDocument/2006/relationships"><p:sldIdLst><p:sldId r:id="b"/><p:sldId r:id="a"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels':f'<Relationships xmlns="{ns}/package/2006/relationships"><Relationship Id="a" Type="{ns}/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="b" Type="{ns}/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'}
    for i in (1,2): parts[f'ppt/slides/slide{i}.xml']=f'<p:sld xmlns:p="{ns}/presentationml/2006/main" xmlns:a="{ns}/drawingml/2006/main"><a:p><a:r><a:t>Slide {i}</a:t></a:r></a:p></p:sld>'
    path=tmp_path/'source.pptx'; path.write_bytes(archive_bytes(parts))
    data=extract(path)
    assert [c['content'] for c in data['chunks']]==['Slide 2','Slide 1']
    assert [c['page'] for c in data['chunks']]==[1,2]


@pytest.mark.parametrize('content', [b'not a zip', archive_bytes({'word/document.xml':'<!DOCTYPE x [<!ENTITY x "expanded">]><x>&x;</x>'}), archive_bytes({'word/document.xml':'<x/>','word/vbaProject.bin':b'x'})])
def test_bad_office_files_are_rejected(tmp_path,content):
    path=tmp_path/'source.docx'; path.write_bytes(content)
    with pytest.raises(PdfRejected,match='INVALID_DOCUMENT'): extract(path)


def test_text_limits_and_no_fake_pdf(tmp_path):
    path=tmp_path/'source.txt'
    for content,code in [('x'*200001,'DOCUMENT_TEXT_LIMIT'),('%PDF-invalid','INVALID_DOCUMENT'),('   ','DOCUMENT_NO_TEXT')]:
        path.write_text(content,encoding='utf-8')
        with pytest.raises(PdfRejected,match=code): extract(path)


def test_backup_integrity_accepts_new_document_extensions(tmp_path):
    from deployment.local import inspect_uploads, digest
    rows=[]
    for index,kind in enumerate(('pdf','docx','pptx','odt','txt','md')):
        path=tmp_path/(f'{index:032x}.'+kind);path.write_bytes(b'synthetic source')
        rows.append((path.name,digest(path),path.stat().st_size))
    assert inspect_uploads(rows,tmp_path)=={'referenced':6,'missing':[],'corrupt':[],'unreferenced':[]}


@integration
def test_upload_word_persists_private_sections_and_reuses_file(students,tmp_path):
    client,app,ids,tokens=students
    app.state.materials.root=tmp_path/'uploads'
    mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    content=word_bytes()
    response=client.post('/api/v1/materials?title=Word',content=content,headers={**tokens[0],'Content-Type':mime})
    assert response.status_code==201,response.text
    material=response.json()['id']
    preview=client.get('/api/v1/materials/'+material,headers=tokens[0])
    assert preview.json()['source_format']=='docx'
    assert 'Normalization' in preview.json()['chunks'][0]['content']
    assert client.get('/api/v1/materials/'+material,headers=tokens[1]).status_code==404
    repeated=client.post('/api/v1/materials?title=Again',content=content,headers={**tokens[0],'Content-Type':mime})
    assert repeated.json()=={'id':material,'reused':True}
    assert len(list(app.state.materials.root.glob('*.docx')))==1
    rejected=client.post('/api/v1/materials?title=Bad',content=b'broken zip',headers={**tokens[0],'Content-Type':mime})
    assert rejected.status_code==422 and rejected.json()['error']['code']=='INVALID_DOCUMENT'
    assert len(list(app.state.materials.root.glob('*.docx')))==1

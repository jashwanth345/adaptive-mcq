"""Bounded text extraction from Office/OpenDocument ZIPs and UTF text; no execution."""
from pathlib import Path
from zipfile import ZipFile, BadZipFile
from xml.etree import ElementTree as ET
import posixpath
import re

try:
    from .extract import PdfRejected, clean_text, text_chunks, MAX_BYTES
except ImportError:  # Standalone supervised worker.
    from extract import PdfRejected, clean_text, text_chunks, MAX_BYTES

MIME_FORMATS = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.oasis.opendocument.text': 'odt',
    'text/plain': 'txt', 'text/markdown': 'md',
}
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
O = '{urn:oasis:names:tc:opendocument:xmlns:office:1.0}'
T = '{urn:oasis:names:tc:opendocument:xmlns:text:1.0}'


def xml_part(archive, name):
    info = archive.getinfo(name)
    if info.file_size > 4 * 1024 * 1024:
        raise PdfRejected('DOCUMENT_TEXT_LIMIT')
    raw = archive.read(name)
    probe = raw.replace(b'\x00', b'').upper()
    if b'<!DOCTYPE' in probe or b'<!ENTITY' in probe:
        raise PdfRejected('INVALID_DOCUMENT')
    tree = ET.fromstring(raw)
    if sum(1 for _ in tree.iter()) > 100_000:
        raise PdfRejected('DOCUMENT_TEXT_LIMIT')
    return tree


def pack_units(units, kind):
    chunks, empty, total = [], [], 0
    for number, content in enumerate(units, 1):
        if number > 100:
            raise PdfRejected('DOCUMENT_PAGE_LIMIT')
        content = clean_text(content)
        total += len(content)
        if len(content) > 40000 or total > 200000:
            raise PdfRejected('DOCUMENT_TEXT_LIMIT')
        if not content:
            empty.append(number)
        chunks.extend({**c, 'splitter': f'{kind}-section-char-1200-overlap-120-v1'} for c in text_chunks(content, number))
    if not chunks:
        raise PdfRejected('DOCUMENT_NO_TEXT')
    return dict(page_count=len(units), empty_pages=empty, chunks=chunks, text_characters=total, source_format=kind)


def sections(paragraphs):
    value = clean_text('\n'.join(paragraphs))
    if len(value) > 200000:
        raise PdfRejected('DOCUMENT_TEXT_LIMIT')
    # Stable extracted sections, not fictitious original Word page numbers.
    return [value[n:n + 8000] for n in range(0, len(value), 8000)]


def extract_document(path):
    path = Path(path)
    kind = path.suffix.lower()[1:]
    if kind not in ('docx','pptx','odt','txt','md'):
        raise PdfRejected('DOCUMENT_FORMAT_UNSUPPORTED')
    if path.stat().st_size > MAX_BYTES:
        raise PdfRejected('PDF_TOO_LARGE')
    try:
        if kind in ('txt','md'):
            raw = path.read_bytes()
            if raw.startswith((b'%PDF-', b'PK\x03\x04', b'\xd0\xcf\x11\xe0')):
                raise PdfRejected('INVALID_DOCUMENT')
            value = raw.decode('utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig')
            if any(ord(c) < 32 and c not in '\n\r\t\f' for c in value):
                raise PdfRejected('INVALID_DOCUMENT')
            return pack_units(sections([value]), kind)
        with ZipFile(path) as archive:
            entries = archive.infolist()
            names = [e.filename for e in entries]
            if len(entries) > 2000 or len(set(names)) != len(names) or sum(e.file_size for e in entries) > 20 * 1024 * 1024:
                raise PdfRejected('DOCUMENT_TEXT_LIMIT')
            if any(e.flag_bits & 1 or e.file_size > 10 * 1024 * 1024 for e in entries):
                raise PdfRejected('INVALID_DOCUMENT')
            if any('vbaproject' in name.lower() or '/activex/' in name.lower() for name in names):
                raise PdfRejected('INVALID_DOCUMENT')
            if kind == 'docx':
                root = xml_part(archive, 'word/document.xml')
                if root.tag != W + 'document': raise PdfRejected('INVALID_DOCUMENT')
                paragraphs = []
                for p in root.iter(W + 'p'):
                    paragraphs.append(''.join(n.text or '' if n.tag == W + 't' else '\n' if n.tag in (W+'br', W+'cr') else '\t' if n.tag == W+'tab' else '' for n in p.iter()))
                return pack_units(sections(paragraphs), kind)
            if kind == 'odt':
                if archive.read('mimetype') != b'application/vnd.oasis.opendocument.text': raise PdfRejected('INVALID_DOCUMENT')
                root = xml_part(archive, 'content.xml')
                body = root.find(O + 'body')
                if body is None: raise PdfRejected('INVALID_DOCUMENT')
                paragraphs = [''.join(p.itertext()) for p in body.iter() if p.tag in (T+'p', T+'h')]
                return pack_units(sections(paragraphs), kind)
            root = xml_part(archive, 'ppt/presentation.xml')
            if root.tag != P+'presentation': raise PdfRejected('INVALID_DOCUMENT')
            rels = xml_part(archive, 'ppt/_rels/presentation.xml.rels')
            mapping = {r.get('Id'): r.get('Target', '') for r in rels if r.get('TargetMode') != 'External' and r.get('Type', '').endswith('/slide')}
            slides = []
            for slide in root.iter(P+'sldId'):
                target = mapping.get(slide.get(R+'id'), '')
                name = posixpath.normpath(posixpath.join('ppt', target))
                if not re.fullmatch(r'ppt/slides/[^/]+\.xml', name): raise PdfRejected('INVALID_DOCUMENT')
                content = xml_part(archive, name)
                slides.append('\n'.join(''.join(n.text or '' for n in p.iter(A+'t')) for p in content.iter(A+'p')))
            return pack_units(slides, kind)
    except PdfRejected:
        raise
    except (OSError, ValueError, KeyError, BadZipFile, ET.ParseError, RuntimeError, NotImplementedError):
        raise PdfRejected('INVALID_DOCUMENT') from None

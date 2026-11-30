"""Wikipedia-only topic sourcing with article selection and attribution."""
import hashlib
from html import unescape
import json
import re
from datetime import datetime, timezone
from threading import Lock
from urllib.parse import quote
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..auth.security import AuthError
from ..materials.formats import pack_units, sections

API = 'https://en.wikipedia.org/w/api.php'
SEARCH = 'https://en.wikipedia.org/w/rest.php/v1/search/page'
AGENT = 'AdaptiveMCQ/1.0 (https://github.com/jashwanth345/adaptive-mcq; Wikipedia topic practice)'
KIND = 'wikipedia-topic-v1'


def fail(code, status=422):
    return AuthError(status, 'WIKI_' + code, 'Wikipedia topic preparation could not complete.')


class TopicRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    topic: str = Field(min_length=2, max_length=100, pattern=r'^[^\x00-\x1f\x7f]+$')


class ArticleRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=250, pattern=r'^[^\x00-\x1f\x7f]+$')


class Candidate(BaseModel):
    title: str
    description: str = ''
    excerpt: str = ''
    url: str


class SearchResults(BaseModel):
    query: str
    candidates: list[Candidate] = Field(max_length=8)


class PreparedArticle(BaseModel):
    id: UUID
    title: str
    topic: str
    url: str
    revision_id: int
    provider: str = 'Wikipedia'
    license: str = 'Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)'
    attribution_url: str = 'https://en.wikipedia.org/wiki/Wikipedia:Text_of_Creative_Commons_Attribution-ShareAlike_4.0_International_License'
    retrieved_at: datetime
    reused: bool = False


def _plain(value):
    return re.sub(r'\s+', ' ', unescape(re.sub(r'<[^>]*>', ' ', str(value or '')))).strip()


class WikipediaService:
    def __init__(self, materials, *, transport=None):
        self.materials = materials
        self.transport = transport
        self.gate = Lock()

    @staticmethod
    def _client(transport=None):
        return httpx.Client(trust_env=False, follow_redirects=False, timeout=httpx.Timeout(12, connect=5),
                            headers={'User-Agent': AGENT, 'Accept': 'application/json'}, transport=transport)

    def search(self, owner, payload):
        try:
            with self._client(self.transport) as client:
                response = client.get(SEARCH, params={'q': payload.topic, 'limit': 8})
                if response.status_code != 200:
                    if response.status_code == 429:
                        raise fail('RATE_LIMITED', 429)
                    if response.status_code in (401, 403):
                        raise fail('ACCESS_DENIED', 503)
                    raise fail('UNAVAILABLE', 503)
                data = response.json()
            pages = data.get('pages', [])
            candidates = []
            for page in pages[:8] if isinstance(pages, list) else []:
                if not isinstance(page, dict) or not isinstance(page.get('title'), str):
                    continue
                title = page['title'][:250]
                candidates.append(Candidate(
                    title=title,
                    description=_plain(page.get('description'))[:300],
                    excerpt=_plain(page.get('excerpt'))[:700],
                    url='https://en.wikipedia.org/wiki/' + quote(title.replace(' ', '_'), safe='()_-'),
                ))
            return SearchResults(query=payload.topic, candidates=candidates)
        except AuthError:
            raise
        except httpx.TimeoutException:
            raise fail('TIMEOUT', 503) from None
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            raise fail('UNAVAILABLE', 503) from None

    def _fetch(self, title):
        try:
            with self._client(self.transport) as client:
                response = client.get(API, params={
                    'action': 'query', 'prop': 'extracts|info', 'inprop': 'url',
                    'explaintext': 1, 'redirects': 1,
                    'titles': title, 'format': 'json', 'formatversion': 2,
                })
                if response.status_code != 200 or len(response.content) > 512_000:
                    if response.status_code == 429:
                        raise fail('RATE_LIMITED', 429)
                    if response.status_code in (401, 403):
                        raise fail('ACCESS_DENIED', 503)
                    raise fail('UNAVAILABLE', 503)
                data = response.json()
            pages = data.get('query', {}).get('pages', [])
            if not pages or pages[0].get('missing') is not None:
                raise fail('ARTICLE_NOT_FOUND', 404)
            page = pages[0]
            body = re.sub(r'\n{3,}', '\n\n', str(page.get('extract') or '')).strip()
            canonical = str(page.get('fullurl') or '')
            if not body or len(body) > 180_000 or not re.fullmatch(r'https://en\.wikipedia\.org/wiki/[^\s]+', canonical):
                raise fail('INSUFFICIENT_CONTENT')
            if len(body) < 900 or len([p for p in body.split('\n') if len(p.strip()) >= 80]) < 5:
                raise fail('INSUFFICIENT_CONTENT')
            revision = int(page.get('lastrevid') or 0)
            if revision <= 0:
                raise fail('INVALID_RESPONSE', 503)
            canonical = canonical.split('#', 1)[0]
            canonical += '?oldid=' + str(revision)
            return page['title'], body, canonical, revision
        except AuthError:
            raise
        except httpx.TimeoutException:
            raise fail('TIMEOUT', 503) from None
        except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
            raise fail('UNAVAILABLE', 503) from None

    def saved(self, owner, material_id):
        with self.materials.database.session() as session:
            row = session.execute(text('''SELECT d.storage_key,d.sha256 FROM mcq.documents d
                JOIN mcq.materials m ON m.id=d.material_id AND m.owner_id=d.owner_id
                WHERE m.id=:id AND m.owner_id=:owner AND NOT m.archived'''), {'id': material_id, 'owner': owner}).mappings().one_or_none()
        if not row or not re.fullmatch(r'[a-f0-9]{32}\.txt', row['storage_key']):
            raise fail('SOURCE_NOT_FOUND', 404)
        try:
            path = self.materials.root / row['storage_key']
            if path.is_symlink() or path.resolve().parent != self.materials.root.resolve():
                raise ValueError()
            raw = path.read_bytes()
            if len(raw) > 100_000 or hashlib.sha256(raw).hexdigest() != row['sha256']:
                raise ValueError()
            data = json.loads(raw)
            if data.get('kind') != KIND:
                raise ValueError()
            return PreparedArticle(id=material_id, **data['article'], reused=True)
        except (OSError, ValueError, KeyError, TypeError):
            raise fail('SOURCE_NOT_FOUND', 404) from None

    def prepare(self, owner, payload):
        if not self.gate.acquire(blocking=False):
            raise fail('BUSY', 409)
        try:
            title, body, url, revision = self._fetch(payload.title)
            # Keep a revision-stable private source when this account already prepared it.
            material_title = 'Wikipedia: ' + title
            with self.materials.database.session() as session:
                ids = session.execute(text('''SELECT m.id FROM mcq.materials m
                    JOIN mcq.documents d ON d.material_id=m.id AND d.owner_id=m.owner_id
                    WHERE m.owner_id=:owner AND m.title=:title AND NOT m.archived
                    ORDER BY m.created_at DESC LIMIT 8'''), {'owner': owner, 'title': material_title}).scalars().all()
            for material_id in ids:
                try:
                    old = self.saved(owner, material_id)
                    if old.revision_id == revision:
                        return old
                except AuthError:
                    continue
            record = {
                'title': title, 'topic': title, 'url': url, 'revision_id': revision,
                'provider': 'Wikipedia', 'license': 'Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)',
                'attribution_url': 'https://en.wikipedia.org/wiki/Wikipedia:Text_of_Creative_Commons_Attribution-ShareAlike_4.0_International_License',
                'retrieved_at': datetime.now(timezone.utc).isoformat(),
            }
            raw = json.dumps({'kind': KIND, 'article': record}, ensure_ascii=False).encode()
            sourced_text = f'{title}\nSource: {url}\nWikipedia revision: {revision}\nLicense: CC BY-SA 4.0\n\n{body}'
            data = pack_units(sections([sourced_text]), 'txt')
            if not self.materials.gate.acquire(blocking=False):
                raise fail('BUSY', 409)
            path, retained = None, False
            try:
                path = self.materials.new_path('txt')
                with path.open('xb') as stream:
                    stream.write(raw)
                try:
                    result = self.materials.store(owner, material_title, path, hashlib.sha256(raw).hexdigest(), len(raw), data)
                except SQLAlchemyError:
                    retained = True
                    raise
                retained = not result['reused']
                return PreparedArticle(id=result['id'], **record, reused=result['reused'])
            except OSError:
                raise fail('STORAGE_UNAVAILABLE', 503) from None
            finally:
                try:
                    if path and not retained:
                        path.unlink(missing_ok=True)
                finally:
                    self.materials.gate.release()
        finally:
            self.gate.release()

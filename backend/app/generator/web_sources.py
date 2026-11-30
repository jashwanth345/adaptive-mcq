"""Topic research saved as private source material; document generation is unchanged."""
import hashlib
import html
import ipaddress
import json
import re
import socket
import ssl
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from html.parser import HTMLParser
from http.client import HTTPSConnection
from threading import Lock
from urllib.parse import urlsplit, urljoin
from urllib.robotparser import RobotFileParser
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..auth.security import AuthError
from ..materials.formats import pack_units

AGENT = 'AdaptiveMCQ/1.0 (educational topic research)'
SEARCH_PROVIDER = 'Google Search via Serper, topic-aware v2'
WEB_KIND = 'web-topic-v2'
SPORT_NAMES = {'cricket', 'kabaddi', 'football', 'soccer', 'basketball', 'volleyball', 'badminton', 'tennis', 'baseball', 'hockey', 'rugby'}
SPORT_CONTEXT = {'and', 'about', 'for', 'in', 'of', 'the', 'to', 'sport', 'sports', 'game', 'games', 'match', 'matches', 'rule', 'rules', 'player', 'players', 'team', 'teams', 'score', 'scores', 'scoring', 'innings', 'wicket', 'wickets', 'batting', 'bowling', 'fielding', 'raider', 'raiders', 'court', 'goal', 'goals', 'ball', 'tournament', 'tournaments', 'league', 'leagues', 'history', 'played', 'play', 'playing'}
COMMERCIAL_NOISE = {'wireless', 'phone', 'phones', 'mobile', 'carrier', 'unlimited', 'plans', 'plan', 'subscription', 'subscriptions', 'prepaid', 'affordable', 'cellular'}

def fail(code, status=422):
    return AuthError(status, 'WEB_' + code, 'Web topic research could not complete.')


class TopicRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    topic: str = Field(min_length=2, max_length=100, pattern=r'^[^\x00-\x1f\x7f]+$')


class WebSource(BaseModel):
    title: str = Field(min_length=1, max_length=250)
    url: str = Field(min_length=1, max_length=2048)
    excerpt: str = Field(min_length=200, max_length=6500)


class Research(BaseModel):
    id: UUID
    topic: str
    title: str
    provider: str
    retrieved_at: datetime
    sources: list[WebSource] = Field(min_length=1, max_length=5)
    reused: bool = False


def public_url(value):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) < 33 for c in value) or '\\' in value:
        raise ValueError('Invalid public URL')
    parts = urlsplit(value)
    if parts.scheme != 'https' or not parts.hostname or parts.username or parts.password or parts.port not in (None, 443):
        raise ValueError('HTTPS public URL required')
    host = parts.hostname.encode('idna').decode('ascii').lower().rstrip('.')
    if '.' not in host or host.endswith(('.localhost', '.local', '.internal', '.test', '.invalid')):
        raise ValueError('Public host required')
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise ValueError('Named public host required')
    if not re.fullmatch(r'[a-z0-9.-]+', host):
        raise ValueError('Invalid hostname')
    return parts, host


class PinnedHTTPS(HTTPSConnection):
    """Connect only to the validated address; TLS still verifies the actual hostname."""
    def __init__(self, host, address):
        super().__init__(host, timeout=6, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        raw = socket.create_connection((self.address, 443), timeout=self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def fetch_public(url, *, limit=512_000):
    started = time.monotonic()
    for _ in range(3):
        parts, host = public_url(url)
        addresses = {row[4][0] for row in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
        if not addresses or any(not ipaddress.ip_address(ip).is_global for ip in addresses):
            raise ValueError('Non-public destination')
        connection = PinnedHTTPS(host, sorted(addresses)[0])
        try:
            connection.request('GET', (parts.path or '/') + ('?' + parts.query if parts.query else ''),
                               headers={'User-Agent': AGENT, 'Accept': 'text/html,text/plain', 'Accept-Encoding': 'identity'})
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                url = urljoin(url, response.getheader('Location', ''))
                continue  # Every redirected hostname and address is validated again.
            if response.status != 200:
                return response.status, '', url
            content_type = response.getheader('Content-Type', '').lower()
            if not content_type.startswith(('text/html', 'text/plain')) or response.getheader('Content-Encoding', 'identity') != 'identity':
                raise ValueError('Unsupported web document')
            raw = bytearray()
            while True:
                chunk = response.read(16384)
                if not chunk:
                    break
                raw.extend(chunk)
                if len(raw) > limit or time.monotonic() - started > 18:
                    raise ValueError('Web response limit')
            return 200, raw.decode('utf-8', errors='replace'), url
        finally:
            connection.close()
    raise ValueError('Too many redirects')


class ArticleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden = []
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in {'script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside', 'form', 'svg'}:
            self.hidden.append(tag)
        if not self.hidden and tag in {'p', 'li', 'h1', 'h2', 'h3', 'div', 'br', 'tr'}:
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if self.hidden and tag == self.hidden[-1]:
            self.hidden.pop()
        if not self.hidden and tag in {'p', 'li', 'div', 'tr'}:
            self.parts.append('\n')

    def handle_data(self, value):
        if not self.hidden:
            self.parts.append(value)

    def content(self):
        lines = [' '.join(line.split()) for line in ''.join(self.parts).splitlines()]
        return '\n'.join(line for line in lines if len(line) >= 40)


def read_source(item, topic):
    # Keep the search provider's own excerpt as a safe fallback for sites that
    # block article fetching, redirect off-site, or disallow crawling in robots.txt.
    # This prevents a good search result from being discarded solely because its
    # publisher does not permit automated page retrieval.
    title = re.sub(r'\s+', ' ', str(item.get('title') or 'Public source')).strip()[:250]
    snippet = html.unescape(str(item.get('snippet') or ''))
    snippet = re.sub(r'<[^>]*>', ' ', snippet)
    snippet = re.sub(r'\s+', ' ', snippet).strip()
    terms = set(re.findall(r'\w{3,}', topic.casefold()))
    snippet_terms = set(re.findall(r'\w{3,}', snippet.casefold()))
    fallback = None
    search_excerpt = f"Search result title: {title}\n{snippet}"
    if len(snippet) >= 100 and len(search_excerpt) >= 200 and (terms & snippet_terms):
        fallback = WebSource(title=title, url=item.get('link', ''), excerpt=search_excerpt[:2000])
    try:
        url = item.get('link', '')
        parts, host = public_url(url)
        code, robots, _ = fetch_public(f'https://{host}/robots.txt', limit=100_000)
        if code == 200:
            rules = RobotFileParser(); rules.parse(robots.splitlines())
            if not rules.can_fetch(AGENT, url):
                return fallback
        elif code not in (404, 410):
            return fallback
        code, page_html, final_url = fetch_public(url)
        if code != 200:
            return fallback
        # Cross-site redirects need their own robots check; skip instead of crawling them.
        if public_url(final_url)[1] != host:
            return fallback
        parser = ArticleText(); parser.feed(page_html)
        paragraphs = parser.content().splitlines()
        ranked = sorted(enumerate(paragraphs), key=lambda row: -len(terms & set(re.findall(r'\w{3,}', row[1].casefold()))))
        selected, length = [], 0
        for index, paragraph in ranked:
            if len(paragraph) > 2000:
                paragraph = paragraph[:2000].rsplit(' ', 1)[0]
            if length + len(paragraph) > 6000:
                continue
            selected.append((index, paragraph)); length += len(paragraph) + 1
        excerpt = '\n\n'.join(p for _, p in sorted(selected))
        if len(excerpt) < 500 or not (terms & set(re.findall(r'\w{3,}', excerpt.casefold()))):
            return fallback
        return WebSource(title=title or host, url=final_url, excerpt=excerpt)
    except (OSError, ValueError, httpx.HTTPError):
        return fallback


class WebResearchService:
    def __init__(self, settings, materials, *, transport=None):
        self.settings, self.materials, self.transport = settings, materials, transport
        self.gate = Lock()

    def status(self):
        enabled = not self.settings.local_only and bool(self.settings.serper_api_key.get_secret_value().strip())
        return {'ready': enabled, 'provider': 'Google Search via Serper', 'error_code': None if enabled else 'WEB_SEARCH_NOT_CONFIGURED'}

    def search(self, topic):
        if not self.status()['ready']:
            raise fail('SEARCH_NOT_CONFIGURED', 503)
        topic_words = set(re.findall(r'\w+', topic.casefold()))
        sport_matches = topic_words & SPORT_NAMES
        sport_name = next(iter(sport_matches)) if len(sport_matches) == 1 else None
        sports_intent = bool(sport_name and (topic_words - {sport_name}) <= SPORT_CONTEXT)
        query = f'{topic} sport rules gameplay scoring' if sports_intent else topic
        try:
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=15, transport=self.transport) as client:
                with client.stream('POST', 'https://google.serper.dev/search',
                                   headers={'X-API-KEY': self.settings.serper_api_key.get_secret_value()},
                                   json={'q': query, 'num': 10, 'hl': 'en'}) as response:
                    if response.status_code != 200:
                        raise fail({401:'KEY_INVALID',403:'KEY_INVALID',429:'RATE_LIMITED'}.get(response.status_code, 'UNAVAILABLE'), 429 if response.status_code == 429 else 503)
                    raw = bytearray()
                    for chunk in response.iter_bytes():
                        raw.extend(chunk)
                        if len(raw) > 512_000:
                            raise fail('INVALID_RESPONSE')
                    data = json.loads(raw)
            items = data.get('organic', [])
            if not isinstance(items, list):
                raise ValueError()
            unique, hosts = [], set()
            for item in items[:10]:
                if not isinstance(item, dict):
                    continue
                if sports_intent:
                    context = set(re.findall(r'\w+', f"{item.get('title', '')} {item.get('snippet', '')}".casefold()))
                    if context & COMMERCIAL_NOISE or not context & SPORT_CONTEXT:
                        continue
                try:
                    _, host = public_url(item.get('link', ''))
                except ValueError:
                    continue
                if host not in hosts:
                    hosts.add(host); unique.append(item)
                if len(unique) == 5:
                    break
            return unique
        except httpx.TimeoutException:
            raise fail('TIMEOUT', 503) from None
        except httpx.HTTPError:
            raise fail('UNAVAILABLE', 503) from None
        except (ValueError, TypeError, AttributeError):
            raise fail('INVALID_RESPONSE') from None

    def saved(self, owner, material_id):
        with self.materials.database.session() as session:
            row = session.execute(text('''SELECT d.storage_key,d.sha256 FROM mcq.documents d
                JOIN mcq.materials m ON m.id=d.material_id AND m.owner_id=d.owner_id
                WHERE m.id=:id AND m.owner_id=:owner AND NOT m.archived'''), {'id':material_id,'owner':owner}).mappings().one_or_none()
        if not row or not re.fullmatch(r'[a-f0-9]{32}\.txt', row['storage_key']):
            raise fail('SOURCE_NOT_FOUND', 404)
        try:
            path = self.materials.root / row['storage_key']
            if path.is_symlink() or path.resolve().parent != self.materials.root.resolve():
                raise ValueError()
            with path.open('rb') as stream:
                raw = stream.read(100_001)
            if len(raw) > 100_000 or hashlib.sha256(raw).hexdigest() != row['sha256']:
                raise ValueError()
            record = json.loads(raw)
            if record.get('kind') not in {'web-topic-v1', WEB_KIND}:
                raise ValueError()
            return Research(id=material_id, **record['research'], reused=True)
        except (OSError, ValueError, KeyError, TypeError):
            raise fail('SOURCE_NOT_FOUND', 404) from None

    def prepare(self, owner, payload):
        if not self.status()['ready']:
            raise fail('SEARCH_NOT_CONFIGURED', 503)
        if not self.gate.acquire(blocking=False):
            raise fail('BUSY', 409)
        try:
            title = 'Web topic: ' + payload.topic
            # Reuse private sources for this topic for 24h, including after app restart.
            with self.materials.database.session() as session:
                ids = session.execute(text('''SELECT id FROM mcq.materials WHERE owner_id=:owner
                    AND title=:title AND NOT archived AND created_at>:after ORDER BY created_at DESC LIMIT 5'''),
                    {'owner':owner,'title':title,'after':datetime.now(timezone.utc)-timedelta(hours=24)}).scalars().all()
            for material_id in ids:
                try:
                    record = self.saved(owner, material_id)
                    if record.topic == payload.topic and record.provider == SEARCH_PROVIDER:
                        return record
                except AuthError:
                    continue
            items = self.search(payload.topic)
            with ThreadPoolExecutor(max_workers=3) as pool:
                sources = [result for result in pool.map(lambda item: read_source(item, payload.topic), items) if result]
            if len(sources) < 2 or sum(len(source.excerpt) for source in sources) < 400:
                raise fail('INSUFFICIENT_SOURCES')
            record = {'topic':payload.topic, 'title':title, 'provider':SEARCH_PROVIDER,
                      'retrieved_at':datetime.now(timezone.utc).isoformat(), 'sources':[s.model_dump() for s in sources]}
            raw = json.dumps({'kind':WEB_KIND,'research':record}, ensure_ascii=False).encode()
            data = pack_units([f'{source.title}\nSource: {source.url}\nRetrieved: {record["retrieved_at"]}\n\n{source.excerpt}' for source in sources], 'txt')
            if not self.materials.gate.acquire(blocking=False):
                raise fail('BUSY', 409)
            path, retained = None, False
            try:
                path = self.materials.new_path('txt')
                with path.open('xb') as stream:
                    stream.write(raw)
                try:
                    result = self.materials.store(owner, title, path, hashlib.sha256(raw).hexdigest(), len(raw), data)
                except SQLAlchemyError:
                    retained = True  # An uncertain commit must not lose a referenced file.
                    raise
                retained = not result['reused']
                return Research(id=result['id'], **record, reused=result['reused'])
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

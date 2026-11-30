import json
import httpx
import pytest
from pydantic import ValidationError
from backend.app.auth.security import AuthError
from backend.app.generator.gemini import GeminiGenerator
from backend.app.generator.pacing import RequestPacer
from backend.app.verifier.client import LocalVerifier
from backend.tests.test_gemini import config

class Clock:
    now = 0.0
    def read(self): return self.now
    def sleep(self, seconds): self.now += seconds


def test_generator_and_both_review_calls_share_model_quota(monkeypatch):
    clock = Clock()
    pacer = RequestPacer(clock=clock.read, sleep=clock.sleep)
    monkeypatch.setattr('backend.app.generator.gemini.shared_pacer', pacer)
    settings = config(generator_model='gemini-3.5-flash-lite', verifier_model='gemini-3.5-flash-lite')
    starts = []
    def handle(request):
        starts.append(clock.now)
        return httpx.Response(200, json={})
    generator = GeminiGenerator(settings, transport=httpx.MockTransport(handle))
    verifier = LocalVerifier(settings)
    verifier.transport.transport = httpx.MockTransport(handle)
    for _ in range(10):
        generator.request(':generateContent', {})
        verifier.transport.request(':generateContent', {})
        verifier.transport.request(':generateContent', {})
    assert starts == [n * 5.0 for n in range(30)]
    assert max(sum(start <= t < start + 60 for t in starts) for start in starts) <= 12
    assert 'test-only-private-key' not in repr(pacer.last_started)


def test_slow_responses_do_not_get_unnecessary_extra_delay():
    clock = Clock()
    pacer = RequestPacer(clock=clock.read, sleep=clock.sleep)
    pacer.wait('fixture', 'model-a', 12)
    clock.now += 8
    pacer.wait('fixture', 'model-a', 12)
    assert clock.now == 8
    pacer.wait('fixture', 'model-b', 12)
    assert clock.now == 8


def test_failed_requests_still_count_and_429_is_not_retried(monkeypatch):
    clock = Clock()
    pacer = RequestPacer(clock=clock.read, sleep=clock.sleep)
    monkeypatch.setattr('backend.app.generator.gemini.shared_pacer', pacer)
    starts = []
    def handle(request):
        starts.append(clock.now)
        return httpx.Response(429, json={'error': 'fixture'})
    client = GeminiGenerator(config(), transport=httpx.MockTransport(handle))
    for _ in range(2):
        with pytest.raises(AuthError) as error:
            client.request(':generateContent', {})
        assert error.value.code == 'GENERATOR_RATE_LIMITED'
    assert starts == [0, 5]


@pytest.mark.parametrize('rpm', [0, -1, 301])
def test_invalid_pacing_configuration_is_rejected(rpm):
    with pytest.raises(ValidationError):
        config(gemini_requests_per_minute=rpm)


def test_concurrent_adapters_still_share_one_request_clock():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    clock = Clock()
    pacer = RequestPacer(clock=clock.read, sleep=clock.sleep)
    barrier = Barrier(3)
    def request():
        barrier.wait(timeout=3)
        pacer.wait('fixture', 'shared-model', 12)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda _: request(), range(3)))
    assert clock.now == 10
    assert len(pacer.last_started) == 1

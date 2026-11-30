from contextlib import contextmanager
from types import SimpleNamespace
import socket

import pytest
from deployment import local


def test_ipv6_listener_is_detected_when_ipv4_localhost_is_free(settings):
    if not socket.has_ipv6:
        pytest.skip('IPv6 unavailable')
    with socket.socket(socket.AF_INET6) as listener:
        try:
            listener.bind(('::1', 0))
        except OSError:
            pytest.skip('IPv6 loopback unavailable')
        listener.listen()
        port = listener.getsockname()[1]
        with socket.socket(socket.AF_INET) as other:
            other.bind(('127.0.0.1', port))
        configured = settings.model_copy(update={'frontend_origin': f'http://localhost:{port}'})
        with pytest.raises(local.OperationError, match=f'Port {port} is occupied'):
            local.assert_ports_free(configured)


class Child:
    def __init__(self, *statuses):
        self.statuses = iter(statuses)

    def poll(self):
        return next(self.statuses)


class Opener:
    def __init__(self, *markers):
        self.markers = iter(markers)
        self.calls = 0

    @contextmanager
    def open(self, url, timeout):
        self.calls += 1
        yield SimpleNamespace(status=200, headers={'X-Adaptive-MCQ-Startup': next(self.markers)})


def own_response(response):
    return response.headers.get('X-Adaptive-MCQ-Startup') == 'this-launch'


def test_exited_child_cannot_be_hidden_by_existing_http_listener():
    opener = Opener('this-launch')
    with pytest.raises(local.OperationError, match='Frontend exited with code 1'):
        local.wait_for_service(Child(1), opener, 'http://localhost:5173', 20, own_response, 'Frontend', 'frontend.log')
    assert opener.calls == 0


def test_child_exit_during_successful_http_check_is_detected():
    with pytest.raises(local.OperationError, match='Frontend exited with code 1'):
        local.wait_for_service(Child(None, 1), Opener('this-launch'), 'http://localhost:5173', 20, own_response, 'Frontend', 'frontend.log')


def test_waits_for_own_frontend_response_not_another_server(monkeypatch):
    delays = []
    monkeypatch.setattr(local.time, 'sleep', delays.append)
    opener = Opener('earlier-launch', 'this-launch')
    local.wait_for_service(Child(None, None, None, None), opener, 'http://localhost:5173', 20, own_response, 'Frontend', 'frontend.log')
    assert opener.calls == 2
    assert delays == [0.2]


def test_wrong_frontend_times_out_with_its_log_path(monkeypatch):
    ticks = iter([0, 21])
    monkeypatch.setattr(local.time, 'monotonic', lambda: next(ticks))
    with pytest.raises(local.OperationError, match='Frontend did not become ready. See frontend.log'):
        local.wait_for_service(Child(None, None), Opener('wrong-launch'), 'http://localhost:5173', 20, own_response, 'Frontend', 'frontend.log')

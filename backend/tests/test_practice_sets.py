from uuid import uuid4
import pytest
from pydantic import ValidationError
from backend.app.attempts import PracticeSet, practice_set

def test_practice_set_preserves_all_ten_selected_versions():
    ids=[uuid4() for _ in range(10)]
    request=PracticeSet(idempotency_key=uuid4(),version_ids=ids)
    assert request.version_ids==ids

@pytest.mark.parametrize('ids',[[],[uuid4()]*2,[uuid4() for _ in range(31)]])
def test_invalid_sets_rejected(ids):
    with pytest.raises(ValidationError):
        PracticeSet(idempotency_key=uuid4(),version_ids=ids)

def test_endpoint_passes_complete_set_and_owner(monkeypatch):
    from types import SimpleNamespace
    ids=[uuid4() for _ in range(10)]; owner=uuid4()
    payload=PracticeSet(idempotency_key=uuid4(),version_ids=ids)
    class Service:
        def change(self, account, target, value, operation):
            assert account==owner and target==ids[0] and value.version_ids==ids
            assert operation=='practice_set'
            return {'id':'synthetic'}
    monkeypatch.setattr('backend.app.attempts.service',lambda request:Service())
    assert practice_set(payload,SimpleNamespace(user={'id':owner}),None)=={'id':'synthetic'}

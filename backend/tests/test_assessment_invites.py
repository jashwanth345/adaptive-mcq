"""Synthetic classroom evidence; no real user accounts, email or AI requests."""
import pytest
from pydantic import ValidationError
from sqlalchemy import text

from backend.app.assessments import Publish
from backend.tests.test_assessments import (
    ROOT, STUDENT, command, make_assessment, post, student_account,
)
from backend.tests.test_teacher import integration, owner, teachers  # noqa: F401
from backend.tests.test_teacher_review import decision, passing_checks, synthetic_ai_draft


def published(request, tmp_path, monkeypatch):
    client, app, _, tokens = request.getfixturevalue('teachers')
    version = synthetic_ai_draft(client, app, tokens, tmp_path, monkeypatch)
    passing_checks(client, version, tokens[0])
    assert client.post(f'/api/v1/teacher/reviews/{version}/decisions', json=decision(), headers=tokens[0]).status_code == 200
    detail, _ = make_assessment(client, tokens[0], version)
    target = detail['id']
    body = command(revision=1, expiry_hours=24, self_enroll=True)
    response = client.post(f'{ROOT}/{target}/publish', json=body, headers=tokens[0])
    assert response.status_code == 200, response.text
    return client, app, tokens, target, response.json()['issued_code'], body


def test_self_enrollment_is_explicit_and_strict():
    assert Publish(**command(revision=1)).self_enroll is False
    for invalid in ('true', 1, None):
        with pytest.raises(ValidationError):
            Publish(**command(revision=1, self_enroll=invalid))


@pytest.mark.integration
@integration
def test_invitation_enrolls_account_once_and_removed_students_stay_removed(request, tmp_path, monkeypatch):
    client, app, tokens, target, code, body = published(request, tmp_path, monkeypatch)
    student, sid = student_account(client)
    joined = client.post(STUDENT + '/join', json={'code': code}, headers=student)
    assert joined.status_code == 200, joined.text
    assert joined.json()['available']
    assert set(joined.json()) == {'id', 'title', 'question_count', 'available', 'time_limit_seconds', 'max_attempts', 'randomize_questions', 'randomize_options', 'release_policy'}
    assert client.post(STUDENT + '/join', json={'code': code}, headers=student).status_code == 200
    detail = client.get(f'{ROOT}/{target}', headers=tokens[0]).json()
    assert detail['issued_code'] is None
    assert detail['codes'][0]['self_enroll'] is True
    assert len(detail['participants']) == 1
    assert detail['participants'][0]['student_id'] == sid
    assert detail['participants'][0]['email'] == 'permitted@example.com'
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.attempts')).scalar_one() == 0
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_admissions')).scalar_one() == 1
        assert not session.execute(text("SELECT has_table_privilege(current_user,'mcq.assessment_invite_codes','INSERT,UPDATE,DELETE')")).scalar_one()
    assert client.post(f'{ROOT}/{target}/publish', json=body, headers=tokens[0]).json()['issued_code'] == code
    assert client.post(f'{ROOT}/{target}/publish', json={**body, 'self_enroll': False}, headers=tokens[0]).status_code == 409
    assert post(client, target, 'participants', tokens[0], email='permitted@example.com', active=False).status_code == 200
    assert client.post(STUDENT + '/join', json={'code': code}, headers=student).status_code == 404
    replacement = post(client, target, 'rotate', tokens[0], self_enroll=True).json()['issued_code']
    assert client.post(STUDENT + '/join', json={'code': replacement}, headers=student).status_code == 404
    assert post(client, target, 'participants', tokens[0], email='permitted@example.com', active=True).status_code == 200
    assert client.post(STUDENT + '/join', json={'code': replacement}, headers=student).status_code == 200


@pytest.mark.integration
@integration
def test_restricted_replacement_revocation_expiry_and_close_leave_no_enrollment(request, tmp_path, monkeypatch):
    client, app, tokens, target, code, _ = published(request, tmp_path, monkeypatch)
    student, _ = student_account(client)
    assert client.post(STUDENT + '/join', json={'code': code}).status_code == 401
    assert client.post(STUDENT + '/join', json={'code': code}, headers=tokens[0]).status_code == 403
    assert post(client, target, 'rotate', tokens[1], self_enroll=True).status_code == 404
    restricted = post(client, target, 'rotate', tokens[0], self_enroll=False).json()['issued_code']
    for invalid in (code, restricted, 'incorrect'):
        assert client.post(STUDENT + '/join', json={'code': invalid}, headers=student).status_code == 404
    fresh = post(client, target, 'rotate', tokens[0], self_enroll=True).json()['issued_code']
    with owner(app.state.database), app.state.database.session() as session, session.begin():
        session.execute(text("UPDATE mcq.reference_codes SET expires_at=created_at+interval '1 microsecond' WHERE revoked_at IS NULL"))
    assert client.post(STUDENT + '/join', json={'code': fresh}, headers=student).status_code == 404
    fresh = post(client, target, 'rotate', tokens[0], self_enroll=True).json()['issued_code']
    assert post(client, target, 'revoke', tokens[0]).status_code == 200
    assert client.post(STUDENT + '/join', json={'code': fresh}, headers=student).status_code == 404
    fresh = post(client, target, 'rotate', tokens[0], self_enroll=True).json()['issued_code']
    assert post(client, target, 'close', tokens[0]).status_code == 200
    assert client.post(STUDENT + '/join', json={'code': fresh}, headers=student).status_code == 404
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_participants')).scalar_one() == 0
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_admissions')).scalar_one() == 0
    for _ in range(5):
        result = client.post(STUDENT + '/join', json={'code': fresh}, headers=student)
    assert result.status_code == 429


@pytest.mark.integration
@integration
def test_failed_quality_check_rolls_back_auto_enrollment(request, tmp_path, monkeypatch):
    client, app, tokens, target, code, _ = published(request, tmp_path, monkeypatch)
    student, _ = student_account(client)
    with owner(app.state.database), app.state.database.session() as session, session.begin():
        session.execute(text('UPDATE mcq.questions SET archived=true'))
    assert client.post(STUDENT + '/join', json={'code': code}, headers=student).status_code == 404
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_participants')).scalar_one() == 0
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_admissions')).scalar_one() == 0


@pytest.mark.integration
@integration
def test_invitation_respects_participant_capacity(request, tmp_path, monkeypatch):
    client, app, tokens, target, code, _ = published(request, tmp_path, monkeypatch)
    student, _ = student_account(client)
    with owner(app.state.database), app.state.database.session() as session, session.begin():
        session.execute(text("""WITH added AS (
            INSERT INTO mcq.users(email,display_name,password_hash)
            SELECT 'capacity-'||n||'@example.com','Capacity fixture',(SELECT password_hash FROM mcq.users LIMIT 1)
            FROM generate_series(1,200) n RETURNING id)
            INSERT INTO mcq.assessment_participants(assessment_id,owner_id,student_id)
            SELECT a.id,a.owner_id,added.id FROM mcq.assessments a CROSS JOIN added WHERE a.id=:target"""), {'target': target})
    assert client.post(STUDENT + '/join', json={'code': code}, headers=student).status_code == 404
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.assessment_participants')).scalar_one() == 200

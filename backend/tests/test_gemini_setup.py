from pathlib import Path
import pytest

from backend.app.config import Settings
from deployment import configure_gemini, local


def prepare(tmp_path, monkeypatch, key):
    target = tmp_path / ".env"
    target.write_text("DATABASE_PASSWORD=existing-database-secret\nJWT_SECRET=existing-jwt-secret-longer-than-32-characters\nGENERATOR_MODE=mock\nVERIFIER_MODE=mock\nLOCAL_ONLY=true\n", encoding="utf-8")
    monkeypatch.setattr(configure_gemini, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(configure_gemini, "read_key", lambda: key)
    monkeypatch.setattr(configure_gemini, "operation_lock", lambda: local.operation_lock(tmp_path))
    monkeypatch.setattr("deployment.native.private_acl", lambda path: None)
    return target


@pytest.mark.parametrize("key", [
    "fixture-private-api-key-123456789",
    "AQ." + "synthetic-auth-key_" * 20 + ".fixture+/=",
])
def test_setup_preserves_database_settings_and_does_not_print_key(tmp_path, monkeypatch, capsys, key):
    target=prepare(tmp_path,monkeypatch,key)
    assert configure_gemini.main()==0
    settings=Settings(_env_file=target)
    assert settings.database_password.get_secret_value()=="existing-database-secret"
    assert settings.generator_mode==settings.verifier_mode=="gemini"
    assert settings.generator_model=="gemini-3.5-flash-lite"
    assert settings.verifier_model=="gemini-3.5-flash-lite"
    assert settings.gemini_api_key.get_secret_value()==key
    assert key not in capsys.readouterr().out
    assert not list(tmp_path.glob(".env.gemini-*"))


def test_invalid_key_does_not_change_configuration(tmp_path,monkeypatch):
    target=prepare(tmp_path,monkeypatch,"")
    original=target.read_bytes()
    assert configure_gemini.main()==1
    assert target.read_bytes()==original


def test_running_operation_prevents_key_change(tmp_path,monkeypatch):
    target=prepare(tmp_path,monkeypatch,"fixture-private-api-key-123456789")
    original=target.read_bytes()
    with local.operation_lock(tmp_path):
        assert configure_gemini.main()==1
    assert target.read_bytes()==original


@pytest.mark.parametrize("key", ["", "short", "x"*4097, "x"*25+"\nheader", "x"*25+" space", '"'+"x"*25+'"', "x"*25+"${SECRET}"])
def test_key_check_rejects_empty_whitespace_and_unsafe_input(key):
    assert not configure_gemini.valid_key(key)

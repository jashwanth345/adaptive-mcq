from contextlib import nullcontext
import smtplib
import socket
import ssl
import pytest
from deployment import configure_mail as setup

@pytest.mark.parametrize('error,expected',[
    (smtplib.SMTPAuthenticationError(535,b'private secret provider response'),'Gmail rejected authentication'),
    (TimeoutError('private secret'),'timed out'),
    (socket.gaierror('private secret'),'resolve smtp.gmail.com'),
    (ssl.SSLCertVerificationError('private secret'),'certificate could not be verified'),
    (smtplib.SMTPServerDisconnected('private secret'),'secure Gmail connection'),
])
def test_setup_errors_explain_failure_without_provider_details(error,expected):
    message=setup.connection_error(error)
    assert expected in message
    assert 'private secret' not in message

def test_rejected_authentication_preserves_configuration(tmp_path,monkeypatch):
    content='original private environment'
    (tmp_path/'.env').write_text(content)
    monkeypatch.setattr(setup,'PROJECT_ROOT',tmp_path)
    monkeypatch.setattr(setup,'operation_lock',nullcontext)
    monkeypatch.setattr(setup,'Settings',lambda **kwargs:object())
    def reject(settings): raise smtplib.SMTPAuthenticationError(535,b'private credential')
    monkeypatch.setattr(setup,'smtp_connection',reject)
    with pytest.raises(setup.MailSetupError,match='Gmail rejected authentication'):
        setup.save_mail('sender@example.com','abcdefghijklmnop')
    assert (tmp_path/'.env').read_text()==content
    assert not list(tmp_path.glob('.env.mail-*'))

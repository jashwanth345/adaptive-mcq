from pydantic import SecretStr, ValidationError
import pytest
from backend.app.auth import recovery

def test_starttls_before_authentication_and_delivery(settings,monkeypatch):
    events=[]; messages=[]
    class SMTP:
        def __init__(self,host,port,timeout): events.append(('connect',host,port,timeout))
        def ehlo(self): events.append('ehlo')
        def starttls(self,context):
            assert context.check_hostname
            events.append('tls')
        def login(self,user,password): events.append('login')
        def send_message(self,message): messages.append(message)
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def close(self): pass
    monkeypatch.setattr(recovery.smtplib,'SMTP',SMTP)
    config=settings.model_copy(update={'smtp_host':'smtp.example.com','smtp_username':'sender@example.com','smtp_password':SecretStr('secret'),'smtp_from':'sender@example.com'})
    recovery.send_reset(config,'recipient@example.com','a'*43)
    assert events[1:]==['ehlo','tls','ehlo','login']
    assert messages[0]['To']=='recipient@example.com'
    assert '/reset-password#token='+'a'*43 in messages[0].get_content()
    assert 'secret' not in messages[0].get_content()

def test_tls_failure_never_sends_credentials(settings,monkeypatch):
    events=[]
    class SMTP:
        def __init__(self,*args,**kwargs): pass
        def ehlo(self): pass
        def starttls(self,**kwargs): raise OSError('TLS unavailable')
        def login(self,*args): events.append('login')
        def close(self): events.append('closed')
    monkeypatch.setattr(recovery.smtplib,'SMTP',SMTP)
    with pytest.raises(OSError): recovery.smtp_connection(settings)
    assert events==['closed']

def test_sender_header_injection_rejected(settings):
    values=settings.model_dump(); values['smtp_from']='sender@example.com\r\nBcc: injected@example.com'
    with pytest.raises(ValidationError): type(settings)(_env_file=None,**values)

"""Configure a public Google OAuth Web Client ID without touching other settings."""
import os
from pathlib import Path
import re
import tempfile
from io import StringIO
from dotenv import dotenv_values
from backend.app.config import PROJECT_ROOT, Settings
from deployment.local import operation_lock, OperationError

def save_client_id(value):
    value=value.strip()
    if not re.fullmatch(r"[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com",value):
        raise ValueError("Use the Web application's Client ID ending in .apps.googleusercontent.com.")
    target=PROJECT_ROOT/".env"
    with operation_lock():
        content=target.read_text(encoding="utf-8")
        pattern=re.compile(r"^(?:export\s+)?GOOGLE_CLIENT_ID\s*=.*$",re.M|re.I)
        content=pattern.sub(lambda _:"GOOGLE_CLIENT_ID="+value,content) if pattern.search(content) else content.rstrip()+"\nGOOGLE_CLIENT_ID="+value+"\n"
        Settings(_env_file=None,**{k.lower():v for k,v in dotenv_values(stream=StringIO(content)).items()})
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=target.parent,prefix=".env.google-",delete=False) as stream:
                temporary=Path(stream.name); stream.write(content); stream.flush(); os.fsync(stream.fileno())
            if os.name=="nt":
                from deployment.native import private_acl
                private_acl(temporary)
            os.replace(temporary,target); temporary=None
        finally:
            if temporary is not None: temporary.unlink(missing_ok=True)

def main():
    print("Stop the project with Ctrl+C in its startup window before configuring Google sign-in.")
    print("Paste the OAuth Web Client ID, not the Gemini API key or OAuth client secret.")
    try:
        save_client_id(input("Google Web Client ID: "))
        print("Google sign-in configured. Run Start-Project.cmd and open http://localhost:5173/login.")
        return 0
    except (KeyboardInterrupt,EOFError):
        print("Cancelled. Configuration was not changed.")
    except OperationError as error:
        print(str(error))
    except Exception:
        print("Could not save configuration. Check the Client ID format and project settings.")
    return 1

if __name__=="__main__":
    raise SystemExit(main())

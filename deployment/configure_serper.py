"""Save Serper credentials into the installation's private .env, without echoing them."""
import getpass, os, re, tempfile
from pathlib import Path
from io import StringIO
from dotenv import dotenv_values
from backend.app.config import PROJECT_ROOT, Settings
from deployment.local import OperationError, operation_lock

def main():
    target=PROJECT_ROOT/".env"
    if not target.is_file():
        print("Project configuration is missing. No settings changed."); return 1
    print("Search key entry is hidden. The key is saved only in this installation's private .env.")
    key=getpass.getpass("Paste your Serper API key, then press Enter: ").strip()
    if not re.fullmatch(r"[A-Za-z0-9._~-]{12,512}",key):
        print("Key format invalid or empty. No changes made."); return 1
    temporary=None
    try:
        with operation_lock():
            content=target.read_text(encoding="utf-8")
            pattern=re.compile(r"^(?:export\s+)?SERPER_API_KEY\s*=.*$",re.M|re.I)
            line="SERPER_API_KEY="+key
            content=pattern.sub(lambda _:line,content) if pattern.search(content) else content.rstrip()+"\n"+line+"\n"
            Settings(_env_file=None,**{k.lower():v for k,v in dotenv_values(stream=StringIO(content)).items()})
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=target.parent,prefix=".env.serper-",delete=False) as stream:
                temporary=Path(stream.name); stream.write(content); stream.flush(); os.fsync(stream.fileno())
            if os.name=="nt":
                from deployment.native import private_acl
                private_acl(temporary)
            os.replace(temporary,target); temporary=None
        print("Search key saved privately. Restart Start-Project.cmd to activate it.")
        return 0
    except OperationError as error:
        print(str(error)); return 1
    except Exception:
        print("Could not save search configuration. Key not displayed; previous settings were kept."); return 1
    finally:
        if temporary is not None: temporary.unlink(missing_ok=True)

if __name__=="__main__": raise SystemExit(main())

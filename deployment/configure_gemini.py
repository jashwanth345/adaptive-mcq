"""Enter the Gemini key privately in a local terminal; never put it in command arguments."""
import getpass
import os
from pathlib import Path
import re
import tempfile
import sys

from backend.app.config import PROJECT_ROOT, Settings
from dotenv import dotenv_values
from deployment.local import OperationError, operation_lock


def valid_key(value):
    # Auth keys can contain dots and be longer than legacy traffic keys.
    # Check only transport-safe token characters here; Google verifies validity.
    return bool(re.fullmatch(r"[A-Za-z0-9._~+/=-]{20,4096}", value))


def read_key():
    if "--gui" not in sys.argv:
        return getpass.getpass("Paste your Gemini API key, then press Enter: ").strip()
    import tkinter as tk
    from tkinter import ttk

    result = []
    window = tk.Tk()
    window.title("Adaptive MCQ - Gemini API key (auth keys supported)")
    window.geometry("680x300")
    window.resizable(False, False)
    frame = ttk.Frame(window, padding=22)
    frame.pack(fill="both", expand=True)
    ttk.Label(frame, text="Paste your Gemini API key", font=("Segoe UI", 13, "bold")).pack(anchor="w")
    ttk.Label(frame, text="Copy the key from Google AI Studio, then click below and press Ctrl+V.").pack(anchor="w", pady=(10, 6))
    field = ttk.Entry(frame, show="*", width=72)
    field.pack(fill="x", pady=6)
    ttk.Label(frame, text="The key is masked and saved only in this project's private .env.").pack(anchor="w", pady=6)
    feedback = ttk.Label(frame, text="")
    feedback.pack(anchor="w")
    def accept(event=None):
        value = field.get().strip()
        if not valid_key(value):
            feedback.configure(text="Copy key in AI Studio, then Ctrl+A and Ctrl+V here. No spaces or quotes.")
            return
        result.append(value)
        field.delete(0, "end")
        window.destroy()
    buttons = ttk.Frame(frame)
    buttons.pack(fill="x", pady=8)
    ttk.Button(buttons, text="Save key", command=accept).pack(side="right")
    ttk.Button(buttons, text="Cancel", command=window.destroy).pack(side="right", padx=8)
    window.bind("<Return>", accept)
    window.bind("<Escape>", lambda event: window.destroy())
    window.after(100, field.focus_force)
    window.lift()
    window.mainloop()
    return result[0] if result else ""


def main():
    groq = "--groq" in sys.argv
    provider = "Groq" if groq else "Google Gemini"
    generator = "openai/gpt-oss-20b" if groq else "gemini-3.5-flash-lite"
    verifier = "openai/gpt-oss-120b" if groq else generator
    target = PROJECT_ROOT / ".env"
    if not target.is_file():
        print("Configure the database and application .env first. See docs/local-deployment.md.")
        return 1
    print(f"{provider}: generator {generator}; verifier {verifier}.")
    print("Internet and API quota are required. Model agreement does not guarantee correctness.")
    print("Selected source excerpts and question text will be sent to the configured provider when you request AI work.")
    print("Your key is stored only in this installation's private .env. Entry is hidden.")
    try:
        key = getpass.getpass("Paste your Groq API key, then press Enter: ").strip() if groq else read_key()
        if not valid_key(key):
            print("No changes: the key format is invalid or empty.")
            return 1
        with operation_lock():
            text = target.read_text(encoding="utf-8")
            updates = {
                "GENERATOR_MODE": "groq" if groq else "gemini", "VERIFIER_MODE": "groq" if groq else "gemini", "LOCAL_ONLY": "false",
                "GENERATOR_MODEL": generator, "VERIFIER_MODEL": verifier,
                ("GROQ_API_KEY" if groq else "GEMINI_API_KEY"): key,
            }
            for name, value in updates.items():
                pattern = re.compile(rf"^(?:export\s+)?{name}\s*=.*$", re.M | re.I)
                text = pattern.sub(lambda _: f"{name}={value}", text) if pattern.search(text) else text.rstrip() + f"\n{name}={value}\n"
            # Validate the complete candidate before replacing any configuration.
            from io import StringIO
            Settings(_env_file=None, **{k.lower(): v for k,v in dotenv_values(stream=StringIO(text)).items()})
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, prefix=".env.gemini-", delete=False) as stream:
                    temporary = Path(stream.name)
                    stream.write(text)
                    stream.flush()
                    os.fsync(stream.fileno())
                if os.name == "nt":
                    from deployment.native import private_acl
                    private_acl(temporary)
                os.replace(temporary, target)
                temporary = None
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
        print(f"{provider} configuration saved. Run Start-Project.cmd.")
        return 0
    except OperationError as error:
        print(str(error))
        return 1
    except (KeyboardInterrupt, EOFError):
        print("Cancelled; configuration was not changed.")
        return 1
    except Exception:
        print("Could not save Gemini configuration. Check .env settings and folder permissions. Key not displayed.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

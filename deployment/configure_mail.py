"""Private Gmail SMTP setup; performs an authentication check, sends no email."""
import os
import re
import smtplib
import socket
import ssl
import subprocess
import tempfile
from io import StringIO
from pathlib import Path
from dotenv import dotenv_values
from backend.app.config import PROJECT_ROOT, Settings
from backend.app.auth.recovery import smtp_connection
from deployment.local import operation_lock, OperationError

class MailSetupError(Exception):
    """Safe error text: never include a provider response or credential."""

def connection_error(error):
    if isinstance(error,smtplib.SMTPAuthenticationError):
        return "Gmail rejected authentication. Use the Gmail address that created this App Password, and paste its 16-letter App Password (not your Gmail or Adaptive MCQ password). If it was revoked, create a new App Password in that same Google account. No settings were saved."
    if isinstance(error,ssl.SSLCertVerificationError):
        return "Gmail's TLS certificate could not be verified. Check the computer date/time and trusted certificates. Do not disable certificate checking. No settings were saved."
    if isinstance(error,(TimeoutError,socket.timeout)):
        return "The Gmail connection timed out. Check your internet connection and whether your network allows outbound SMTP on port 587. No settings were saved."
    if isinstance(error,socket.gaierror):
        return "The computer could not resolve smtp.gmail.com. Check your internet connection and DNS. No settings were saved."
    if isinstance(error,smtplib.SMTPNotSupportedError):
        return "The mail connection did not support the required secure authentication. Check your network or mail provider. No settings were saved."
    return "Could not complete the secure Gmail connection. Check internet access and try again. No settings were saved."

def save_mail(email, password):
    email=email.strip()
    password=re.sub(r"\s+", "", password)
    if not re.fullmatch(r"[A-Za-z]{16}", password):
        raise ValueError("Enter the 16-letter Gmail App Password, not your normal Gmail password.")
    with operation_lock():
        target=PROJECT_ROOT/".env"
        content=target.read_text(encoding="utf-8")
        values={"SMTP_HOST":"smtp.gmail.com","SMTP_PORT":"587","SMTP_SECURITY":"starttls",
                "SMTP_USERNAME":email,"SMTP_FROM":email,"SMTP_PASSWORD":password}
        # Validate addresses/settings before serialization to prevent newline injection.
        current={k.lower():v for k,v in dotenv_values(stream=StringIO(content)).items()}
        settings=Settings(_env_file=None,**(current|{k.lower():v for k,v in values.items()}))
        try:
            with smtp_connection(settings):
                pass
        except Exception as error:
            raise MailSetupError(connection_error(error)) from None
        for key,value in values.items():
            pattern=re.compile(r"^(?:export\s+)?"+key+r"\s*=.*$",re.M|re.I)
            line=key+"="+value
            content=pattern.sub(lambda _:line,content) if pattern.search(content) else content.rstrip()+"\n"+line+"\n"
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=target.parent,prefix=".env.mail-",delete=False) as stream:
                temporary=Path(stream.name); stream.write(content); stream.flush(); os.fsync(stream.fileno())
            if os.name=="nt":
                from deployment.native import private_acl
                private_acl(temporary)
            os.replace(temporary,target); temporary=None
        except (OSError,subprocess.SubprocessError):
            raise MailSetupError("Gmail authentication succeeded, but Windows could not save the project's private .env file. Close other setup windows and check write permission for this installation. Your previous settings were kept.") from None
        finally:
            if temporary: temporary.unlink(missing_ok=True)

def main():
    import tkinter as tk
    from tkinter import ttk, messagebox
    window=tk.Tk(); window.title("Adaptive MCQ - Email recovery setup")
    window.geometry("620x345"); window.resizable(False,False)
    panel=ttk.Frame(window,padding=24); panel.pack(fill="both",expand=True)
    ttk.Label(panel,text="Email password recovery",font=("Segoe UI",15,"bold")).pack(anchor="w",pady=(0,12))
    ttk.Label(panel,text="Stop Start-Project.cmd first. Enter your Gmail and its App Password.").pack(anchor="w")
    ttk.Label(panel,text="Gmail sender address").pack(anchor="w",pady=(16,4))
    address=ttk.Entry(panel,width=70); address.pack(fill="x")
    ttk.Label(panel,text="Gmail App Password (16 letters; saved only in private .env)").pack(anchor="w",pady=(12,4))
    secret=ttk.Entry(panel,width=70,show="*"); secret.pack(fill="x")
    status=ttk.Label(panel,text="This checks Gmail authentication. It does not send a test email.")
    status.pack(anchor="w",pady=12)
    def save():
        saved=False
        button.configure(state="disabled"); status.configure(text="Checking Gmail connection…"); window.update_idletasks()
        try:
            save_mail(address.get(),secret.get())
            secret.delete(0,"end")
            messagebox.showinfo("Email recovery", "Email settings saved. Restart Start-Project.cmd to enable reset emails.",parent=window)
            saved=True
            print("Email recovery settings saved. No credentials displayed.")
        except OperationError as error:
            messagebox.showerror("Stop the app first",str(error),parent=window)
        except ValueError:
            messagebox.showerror("Check details","Enter a valid Gmail address and its 16-letter App Password.",parent=window)
        except MailSetupError as error:
            messagebox.showerror("Email setup",str(error),parent=window)
        except PermissionError:
            messagebox.showerror("File access denied","Windows could not read the project's configuration. Run this setup as the Windows user who owns this installation.",parent=window)
        except Exception:
            messagebox.showerror("Could not configure email","Gmail connection or save failed. Check internet, sender and App Password. Your previous settings were kept.",parent=window)
        finally:
            if not saved:
                button.configure(state="normal"); status.configure(text="Your App Password is never displayed or sent to this chat.")
        if saved: window.destroy()
    button=ttk.Button(panel,text="Verify and save",command=save); button.pack(anchor="e")
    address.focus_set(); window.mainloop()

if __name__=="__main__": main()

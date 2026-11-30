"""Process-wide Gemini request pacing shared by generator and verifier adapters."""
import hashlib
import threading
import time


class RequestPacer:
    def __init__(self, *, clock=time.monotonic, sleep=time.sleep):
        self.clock, self.sleep = clock, sleep
        self.lock = threading.Lock()
        self.last_started = {}

    def wait(self, api_key, model, requests_per_minute):
        # Never retain raw credentials. Same-key/model adapters share one clock.
        identity = (hashlib.sha256(api_key.encode()).digest(), model)
        interval = 60.0 / requests_per_minute
        with self.lock:
            previous = self.last_started.get(identity)
            if previous is not None:
                remaining = previous + interval - self.clock()
                while remaining > 0:
                    self.sleep(remaining)
                    remaining = previous + interval - self.clock()
            self.last_started[identity] = self.clock()


shared_pacer = RequestPacer()

"""Bound cloud work without holding the local model/memory lock over HTTP."""
from threading import BoundedSemaphore

# Shared by generation and review. RequestPacer separately controls start rate.
# Cloud work uses no resident generation model. Local Ollama stays serialized.
cloud_work_slots = BoundedSemaphore(3)

"""Restore whitespace-only model quotations to exact, bounded source substrings."""
import re


def exact_source_quote(quote, excerpt, *, max_length=300):
    if len(quote) < 5 or len(quote) > max_length or not quote.strip():
        return None
    if quote in excerpt:
        return quote
    # Match literal words/punctuation in order; only whitespace runs may vary.
    # Never case-fold, remove punctuation, fuzzy-match, or join separate passages.
    parts = re.split(r"\s+", quote.strip())
    pattern = r"\s+".join(re.escape(part) for part in parts)
    match = re.search(pattern, excerpt)
    if match and 5 <= len(match.group()) <= max_length:
        return match.group()
    return None


def bind_evidence(candidate, sources):
    if candidate is None:
        return False
    cited = next((source for source in sources if source["citation"] == candidate.citation), None)
    if cited is None:
        return False
    quote = exact_source_quote(candidate.evidence_quote, cited["excerpt"])
    if quote is None:
        return False
    candidate.evidence_quote = quote
    return True

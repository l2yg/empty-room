"""Shared redaction for persisted notes; patterns and replacement order are stable."""

import re


SECRET_PATTERNS = [
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1[마스킹]"),
    (re.compile(r"(?i)((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret|비밀번호|토큰)\s*[:=]\s*)[^\s,;]+"), r"\1[마스킹]"),
    (re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|ctx7sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,})\b"), "[마스킹]"),
]


def redact_secrets(body):
    for pattern, replacement in SECRET_PATTERNS:
        body = pattern.sub(replacement, body)
    return body

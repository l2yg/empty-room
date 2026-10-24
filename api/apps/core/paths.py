"""Stable project identity shared by the two note stores."""

from pathlib import Path


def project_identity(root, *, resolved_drive=False):
    source = Path(root)
    resolved = source.resolve()
    # The legacy stores differ for relative Windows paths; retain their DB keys.
    drive = resolved.drive if resolved_drive else source.drive
    return str(resolved).casefold() if drive else str(resolved)

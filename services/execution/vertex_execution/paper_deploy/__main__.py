"""Module entrypoint for ``python -m vertex_execution.paper_deploy``."""
from __future__ import annotations

import sys

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())

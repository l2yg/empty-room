import argparse
import asyncio
import sys
from pathlib import Path

from apps.transport.stdio import serve
from apps.pdf_text_worker import worker_main


def main():
    if sys.argv[1:] == ["--pdf-text-worker"]:
        worker_main()
        return
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", required=True)
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(serve(Path(args.data_dir)))


if __name__ == "__main__":
    main()

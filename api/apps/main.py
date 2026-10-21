import argparse
import asyncio
import json
import sys
from pathlib import Path

from apps.domains.orchestration.service import Room


def write(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


async def serve(directory):
    room = Room(directory, lambda event: write({"event": event}))
    tasks = set()

    async def dispatch(request):
        try:
            result = await room.call(request.get("method"), request.get("params", {}))
            write({"id": request.get("id"), "result": result})
        except Exception as error:
            write({"id": request.get("id"), "error": {"message": str(error)}})

    write({"event": {"type": "runtime.ready", "protocolVersion": 1}})
    try:
        while raw := await asyncio.to_thread(sys.stdin.buffer.readline, 1024 * 1024):
            request = json.loads(raw.decode("utf-8"))
            if request.get("method") == "runtime.shutdown":
                break
            task = asyncio.create_task(dispatch(request))
            tasks.add(task)
            task.add_done_callback(tasks.discard)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await room.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", required=True)
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(serve(Path(args.data_dir)))


if __name__ == "__main__":
    main()

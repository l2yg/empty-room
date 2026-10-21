import argparse
import asyncio
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from apps.domains.orchestration.service import Room


async def main(executable):
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="empty-room-live-") as directory:
        def event(value):
            if value.get("type") == "run.updated":
                run = value["run"]
                signature = (run["status"], tuple(w["status"] for w in run["workers"]), len(run["messages"]))
                if signature != event.previous:
                    print("Run:", signature, flush=True)
                    event.previous = signature
        event.previous = None
        room = Room(directory, event)
        try:
            status = await room.connect(executable)
            print("Connected:", status["connected"], "authenticated:", bool(status.get("account")), "models:", len(status["models"]), flush=True)
            run = room.start({
                "projectRoot": str(root / "api/tests/fixtures/sample"), "maxWorkers": 2, "allowWrite": False,
                "prompt": "이 작업은 실제 멀티 에이전트 연동 테스트입니다. 반드시 두 개의 독립적인 읽기 전용 조사 워커를 배정하세요. 첫 워커는 README.md의 목적을, 둘째 워커는 API.md의 요청·응답 계약을 각각 조사하세요. 두 워커 모두 room_send로 동료에게 조사 결과를 보내고 room_inbox를 확인하세요. 외부 도구·검색·셸·설치·파일 수정은 필요하지 않습니다. 각 결과는 3문장 이내로 보고하고 코디네이터는 실제 파일과 결과를 확인하여 간단히 종합하세요.",
            })
            await asyncio.wait_for(room.jobs[run["id"]], 600)
            if run["status"] != "completed":
                raise RuntimeError(run.get("error") or run.get("summary") or run["status"])
            if len(run["workers"]) != 2:
                raise AssertionError("Expected two real workers")
            peer = [m for m in run["messages"] if m["from"].startswith("worker-") and m["to"].startswith("worker-")]
            if not peer:
                raise AssertionError("No actual worker-to-worker message was observed")
            print("PASS: real plan, two workers, peer messaging, coordinator outcome. Messages:", len(peer), flush=True)
        finally:
            await room.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cli", required=True)
    args = parser.parse_args()
    asyncio.run(main(args.cli))

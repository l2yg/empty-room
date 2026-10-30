import asyncio
import json
import subprocess
import sys
from pathlib import Path


class WorkspacePdfText:
    def __init__(self):
        self.job = None

    async def read(self, params):
        if self.job is not None and not self.job.done():
            raise ValueError("다른 PDF를 읽는 중입니다. 완료 후 다시 읽어주세요.")
        job = asyncio.create_task(self.run(params))
        self.job = job
        job.add_done_callback(self.finished)
        return await asyncio.shield(job)

    def finished(self, job):
        if not job.cancelled():
            job.exception()
        if self.job is job:
            self.job = None

    @staticmethod
    async def run(params):
        payload = json.dumps(params, ensure_ascii=False).encode("utf-8")
        if len(payload) > 8192:
            raise ValueError("PDF 읽기 요청이 너무 큽니다.")
        command = [sys.executable, "--pdf-text-worker"] if getattr(sys, "frozen", False) else [sys.executable, "-m", "apps.pdf_text_worker"]
        process = None
        try:
            process = await asyncio.create_subprocess_exec(*command, cwd=str(Path(__file__).resolve().parents[2]), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, **({"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}))
            try:
                output, _ = await asyncio.wait_for(process.communicate(payload), timeout=20)
            except asyncio.TimeoutError:
                raise ValueError("PDF 읽기가 20초를 넘었습니다. 더 작은 파일로 나눠서 읽어주세요.") from None
            if process.returncode != 0 or len(output) > 1024 * 1024:
                raise ValueError("PDF 파서가 종료됐거나 결과 한도를 넘었습니다. 메모리·CPU 제한과 파일 손상 여부를 확인해주세요.")
            result = json.loads(output)
            if result.get("error"):
                raise ValueError(result["error"])
            if not isinstance(result.get("text"), str) or len(result["text"]) > 12000:
                raise ValueError("PDF 텍스트 응답의 형식을 확인할 수 없습니다.")
            return result
        finally:
            if process is not None and process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                await process.communicate()

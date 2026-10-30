from pathlib import Path, PureWindowsPath
from stat import S_ISREG


TERMINAL = {"completed", "failed", "stopped", "blocked"}
WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {prefix + suffix for prefix in ("COM", "LPT") for suffix in "123456789¹²³"}


def canonical_file(root, value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("빈 파일 경로는 사용할 수 없습니다.")
    value = value.replace("\\", "/")
    if Path(value).is_absolute() or PureWindowsPath(value).drive or ".." in value.split("/"):
        raise ValueError("소유 파일은 프로젝트 내부 상대 경로여야 합니다.")
    if PureWindowsPath(root).drive:
        for part in value.split("/"):
            if part in {"", "."}:
                continue
            if part.startswith(" ") or part.endswith((" ", ".")) or any(ord(char) < 32 or char in '<>:"|?*' for char in part) or part.split(".", 1)[0].upper() in WINDOWS_RESERVED:
                raise ValueError("Windows의 스트림·장치·경로 별칭은 파일 소유권에 사용할 수 없습니다. 일반 파일 이름을 지정해주세요.")
    target = (Path(root) / value).resolve()
    if not target.is_relative_to(Path(root).resolve()) or target == Path(root).resolve():
        raise ValueError("프로젝트 밖의 경로를 사용할 수 없습니다.")
    if target.is_dir():
        raise ValueError("소유권은 폴더가 아닌 개별 파일로 지정합니다.")
    return target.relative_to(Path(root).resolve()).as_posix()


def file_identity(root, value):
    target = Path(root).resolve() / canonical_file(root, value)
    try:
        info = target.stat()
    except FileNotFoundError:
        return None
    except OSError:
        raise ValueError("파일 식별자를 읽지 못했습니다. 기존 배정과 파일 권한을 확인해주세요.") from None
    if not S_ISREG(info.st_mode):
        raise ValueError("일반 파일만 소유권으로 배정할 수 있습니다.")
    if not info.st_ino:
        if info.st_nlink > 1:
            raise ValueError("하드링크의 파일 식별자를 확인하지 못해 배정하지 않습니다.")
        return None
    return info.st_dev, info.st_ino


def validate_plan(root, plan, limit):
    if not isinstance(plan, dict) or not isinstance(plan.get("workers"), list):
        raise ValueError("코디네이터 계획 형식이 올바르지 않습니다.")
    workers = plan["workers"]
    if len(workers) > limit:
        raise ValueError("워커 수가 설정 상한을 초과했습니다.")
    owners, identities, roles = set(), set(), set()
    for index, worker in enumerate(workers):
        role = worker.get("role", "").strip()
        if not role or role.casefold() in roles or not worker.get("spec", "").strip():
            raise ValueError("워커 이름은 고유해야 하고 구체적인 작업이 필요합니다.")
        roles.add(role.casefold())
        if worker.get("power", "off") not in {"on", "off"}:
            raise ValueError("워커 운영 상태는 on 또는 off여야 합니다.")
        if any(key in worker and not isinstance(worker[key], str) for key in ("model", "effort")):
            raise ValueError("워커 모델과 추론 강도는 문자열이어야 합니다.")
        files = [canonical_file(root, value) for value in worker.get("ownedFiles", [])]
        for value in files:
            if value.casefold() in owners:
                raise ValueError("여러 워커가 같은 파일을 소유할 수 없습니다: " + value)
            identity = file_identity(root, value)
            if identity is not None and identity in identities:
                raise ValueError("이름이 달라도 같은 실제 파일을 여러 번 배정할 수 없습니다: " + value)
            if identity is not None:
                identities.add(identity)
            owners.add(value.casefold())
        worker["ownedFiles"] = files
        deps = worker.get("dependencies", [])
        if any(not isinstance(dep, int) or isinstance(dep, bool) or dep < 0 or dep >= index for dep in deps):
            raise ValueError("의존성은 앞서 정의된 워커만 참조할 수 있습니다.")
        if worker.get("kind") not in {"implementation", "review"}:
            raise ValueError("지원하지 않는 워커 역할입니다.")
        if worker["kind"] == "review" and files:
            raise ValueError("리뷰 워커는 소스 파일을 소유하지 않습니다.")
    return workers

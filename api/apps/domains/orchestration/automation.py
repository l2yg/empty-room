import copy
import json
from pathlib import Path


PROFILES = {
    "research": {"keywords": ["조사", "분석", "탐색", "research", "investigate"], "instruction": "관련 파일과 근거를 조사하고 불확실한 내용은 구분하세요."},
    "implementation": {"keywords": ["구현", "개발", "추가", "implement", "feature", "code"], "instruction": "기존 구현을 재사용하고 맡은 파일 범위에서 필요한 변경만 구현하세요."},
    "debugging": {"keywords": ["오류", "버그", "수정", "실패", "debug", "fix", "error"], "instruction": "증상보다 원인을 추적하고 재현 조건과 수정 근거를 보고하세요."},
    "review": {"keywords": ["리뷰", "검토", "review", "security"], "instruction": "실제 변경과 호출 경로를 읽고 오류·누락·회귀 위험을 우선 검토하세요."},
    "documentation": {"keywords": ["문서", "설명", "documentation", "readme"], "instruction": "프로젝트 문서 규칙을 따르고 구현에서 확인한 사실과 미정을 구분하세요."},
}
WORKFLOWS = {
    "investigate": {"description": "독립 조사 후 근거 통합", "steps": ["구조·실행 경로 조사", "관련 기능·제약 조사", "결과 대조와 종합"]},
    "implement": {"description": "파일 소유권을 나눈 병렬 구현과 리뷰", "steps": ["요구·기존 구현 확인", "겹치지 않는 파일로 구현 분담", "구현 이후 읽기 전용 리뷰", "필수 수정과 실제 결과 확인"]},
    "debug": {"description": "원인 조사·수정·회귀 검토", "steps": ["증상과 재현 조건 확인", "관련 경로의 원인 조사", "최소 수정", "사용자가 선택한 검증과 결과 검토"]},
    "review": {"description": "소스 변경 없는 코드 검토", "steps": ["변경과 영향 범위 확인", "독립적인 결함 조사", "근거 대조와 우선순위 정리"]},
}


def load_config(root):
    file = Path(root) / ".empty-room.json"
    value = {}
    if file.exists():
        if not file.is_file() or file.stat().st_size > 65536:
            raise ValueError(".empty-room.json은 64KB 이하 파일이어야 합니다.")
        value = json.loads(file.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(".empty-room.json의 최상위 값은 객체여야 합니다.")
    config = {"memory": True, "routing": True, "maxParallel": 4, "perProviderLimit": 2, "context7": False, "chromeDevtools": False, "agentBrowser": False, "designSkills": False, "profiles": {}, "workflow": "auto"}
    supplied = value.get("automation", {})
    if not isinstance(supplied, dict):
        raise ValueError("automation 설정은 객체여야 합니다.")
    config.update({key: supplied[key] for key in config if key in supplied})
    for key in ("memory", "routing", "context7", "chromeDevtools", "agentBrowser", "designSkills"):
        if not isinstance(config[key], bool):
            raise ValueError(key + " 설정은 참/거짓이어야 합니다.")
    for key in ("maxParallel", "perProviderLimit"):
        if type(config[key]) is not int or not 1 <= config[key] <= 4:
            raise ValueError(key + " 설정은 1~4입니다.")
    if not isinstance(config["workflow"], str) or config["workflow"] not in {"auto", *WORKFLOWS}:
        raise ValueError("지원하지 않는 workflow입니다.")
    if not isinstance(config["profiles"], dict) or set(config["profiles"]) - set(PROFILES):
        raise ValueError("지원하지 않는 작업 프로필입니다.")
    for profile in config["profiles"].values():
        if not isinstance(profile, dict) or set(profile) - {"providers"} or not isinstance(profile.get("providers", []), list) or any(not isinstance(provider, str) or provider not in {"codex", "claude", "gemini"} for provider in profile.get("providers", [])):
            raise ValueError("프로필에는 codex·claude·gemini의 providers 목록을 설정하세요.")
    return config


def tool_instructions(run, worker):
    config = run.get("automation", {})
    lines = []
    if config.get("context7"):
        lines.append("라이브러리 문서는 Context7 MCP에서 해당 버전으로 확인하세요. 연결 실패를 성공으로 보고하지 마세요.")
    if config.get("chromeDevtools"):
        lines.append("Chrome DevTools MCP는 콘솔·네트워크·성능 원인 조사에 사용하세요. 브라우저가 필요한 워커만 직접 도구를 호출해 여세요. 연결 확인만을 위한 호출이나 다른 워커를 위한 선제 실행은 하지 마세요. 열린 창은 사용자도 볼 수 있습니다.")
    if config.get("agentBrowser"):
        session = worker.get("threadId") or run["id"] + "-" + worker["id"]
        lines.append("반복 탐색·클릭·입력에는 CLI `npx --yes agent-browser@0.39.1 --session " + session + " <command>`를 사용하세요. 앱이 제공한 내장 Chromium CDP 주소를 --cdp로 지정하세요. 새 화면에서 snapshot으로 참조를 갱신하세요. 다른 워커의 세션은 조작하지 말고 Chrome DevTools MCP와 동일 페이지를 동시에 조작하지 마세요. 브라우저 종료는 앱이 관리합니다.")
    skills = []
    if config.get("agentBrowser"):
        skills.append(("agent-browser", "브라우저 조작"))
    if config.get("designSkills"):
        skills.extend([("impeccable", "기존 UI 다듬기·접근성·디자인 검토"), ("taste-skill", "새 UI의 시각 방향·레이아웃 설계")])
    for name, purpose in skills:
        file = Path(run["projectRoot"]) / ".agents" / "skills" / name / "SKILL.md"
        if file.is_file():
            lines.append(purpose + " 작업일 때만 스킬 " + str(file) + "을 읽고 적용하세요.")
    if lines:
        lines.append("디자인 스킬은 작업에 맞게 하나부터 선택하세요. 기존 디자인·담당 파일·사용자 지시가 우선하며, 스킬이 요구해도 미선택 테스트·빌드·감사·외부 게시는 실행하지 마세요.")
    return "\n프로젝트 도구 사용 안내:\n" + "\n".join(lines) if lines else ""


def profile_for(spec):
    if spec.get("kind") == "review":
        return "review"
    text = (spec.get("role", "") + " " + spec.get("spec", "")).casefold()
    scores = {key: sum(word in text for word in profile["keywords"]) for key, profile in PROFILES.items()}
    best = max(scores, key=scores.get)
    return best if scores[best] else "implementation"


def workflow_for(prompt, configured="auto"):
    if configured != "auto":
        return configured
    profile = profile_for({"spec": prompt})
    return {"research": "investigate", "debugging": "debug", "review": "review"}.get(profile, "implement")


def route_workers(specs, configs, available, config, memory, root):
    result = []
    for index, spec in enumerate(specs):
        selected = copy.deepcopy(configs[index])
        profile = profile_for(spec)
        if selected["provider"] not in available:
            raise ValueError("설정한 워커 CLI가 연결되어 있지 않습니다.")
        if selected.get("mode") != "manual" and config.get("routing", True):
            selected["routing"] = {"profile": profile, "reason": "지정한 CLI 유지·코디네이터가 작업별 모델과 추론 강도 선택"}
        result.append(selected)
    return result

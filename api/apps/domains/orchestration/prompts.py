PLAN_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "response": {"type": "string"},
        "workers": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "role": {"type": "string"}, "kind": {"type": "string", "enum": ["implementation", "review"]},
                "spec": {"type": "string"}, "ownedFiles": {"type": "array", "items": {"type": "string"}},
                "dependencies": {"type": "array", "items": {"type": "integer"}},
                "completionCriteria": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["role", "kind", "spec", "ownedFiles", "dependencies", "completionCriteria"],
        }},
    }, "required": ["response", "workers"],
}
REVIEW_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "action": {"type": "string", "enum": ["accept", "retry", "fail"]},
        "workerId": {"type": "string"}, "message": {"type": "string"}, "summary": {"type": "string"},
    }, "required": ["action", "workerId", "message", "summary"],
}
MAIL_TOOLS = [
    {"type": "function", "name": "room_send", "description": "같은 작업실의 다른 워커 또는 coordinator에게 메시지·인계 요청을 보냅니다.",
     "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "body": {"type": "string"}}, "required": ["to", "body"], "additionalProperties": False}},
    {"type": "function", "name": "room_inbox", "description": "내게 도착한 메시지와 작업실 구성원을 확인합니다. 작업 전과 최종 응답 전에 확인하세요.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
]
ASSIGN_TOOL = {"type": "function", "name": "room_assign", "description": "코디네이터가 초기 워커 역할과 작업 계획을 런타임에 배정합니다. 사용자 화면에 즉시 반영됩니다.", "inputSchema": PLAN_SCHEMA}
COORDINATOR = """당신은 empty-room의 코디네이터입니다. 요청·저장소를 필요한 만큼 읽고 작업을 계획·평가합니다.
파일 수정, 설치, 외부 게시를 하지 마세요. 다른 에이전트를 직접 생성하지 마세요.
사용자 요청과 기존 AGENTS.md를 따르세요. 실제 파일 내용·산출물을 확인하고 완료를 판단하세요.
선택적 정리나 추가 기능 때문에 작업을 늘리지 마세요. 답변과 역할명은 한국어로 작성하세요.
처음 계획을 확정할 때 room_assign을 호출해 워커 역할과 업무를 배정하세요. 최종 계획 응답은 배정한 내용과 일치해야 합니다.
사용자가 진행 중에 보낸 의견은 room_inbox로 확인하고 다음 판단에 반영하세요.
"""

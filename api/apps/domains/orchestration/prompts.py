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
     "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "body": {"type": "string"}, "kind": {"type": "string", "enum": ["question", "answer", "status", "handoff", "escalation", "dispatch"]}, "replyTo": {"type": "string"}, "clientOperationId": {"type": "string"}}, "required": ["to", "body"], "additionalProperties": False}},
    {"type": "function", "name": "room_inbox", "description": "내게 도착한 메시지와 작업실 구성원을 확인합니다. 작업 전과 최종 응답 전에 확인하세요.",
     "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer"}}, "additionalProperties": False}},
    {"type": "function", "name": "room_ack", "description": "조회한 메시지를 처리한 뒤 수신 확인합니다. 질문 해결은 replyTo 답변으로 별도 처리합니다.",
     "inputSchema": {"type": "object", "properties": {"messageIds": {"type": "array", "items": {"type": "string"}}}, "required": ["messageIds"], "additionalProperties": False}},
    {"type": "function", "name": "room_status", "description": "메시지 배달·미해결 질문·팀 운영 상태를 조회합니다.", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"type": "function", "name": "room_report", "description": "현재 실행 시도의 결과를 접수합니다. received는 코디네이터의 완료 수락이 아닙니다. 턴 종료 후 실제 결과를 별도 검토합니다.",
     "inputSchema": {"type": "object", "properties": {"body": {"type": "string"}}, "required": ["body"], "additionalProperties": False}},
    {"type": "function", "name": "room_wait", "description": "내 질문 답변에 작업이 전부 의존할 때 대기를 선언하고 이번 턴을 마칩니다. 이 도구는 답변을 동기 대기하지 않습니다.",
     "inputSchema": {"type": "object", "properties": {"messageIds": {"type": "array", "items": {"type": "string"}}}, "required": ["messageIds"], "additionalProperties": False}},
]
CONTROL_TOOL = {"type": "function", "name": "room_control", "description": "코디네이터가 기존 워커를 on/off하거나 추가 지시를 배정합니다. 소유권과 권한은 변경하지 않습니다. off는 진행 턴을 마친 뒤 꺼집니다.",
                "inputSchema": {"type": "object", "properties": {"workerId": {"type": "string"}, "action": {"type": "string", "enum": ["on", "off", "dispatch"]}, "message": {"type": "string"}}, "required": ["workerId", "action"], "additionalProperties": False}}
SAY_TOOL = {"type": "function", "name": "room_say", "description": "코디네이터 채팅에 사용자용 진행 설명을 보냅니다.",
            "inputSchema": {"type": "object", "properties": {"body": {"type": "string"}}, "required": ["body"], "additionalProperties": False}}
COORDINATION_SCHEMA = {"type": "object", "properties": {"response": {"type": "string"}, "action": {"type": "string", "enum": ["continue", "fail"]}}, "required": ["response", "action"], "additionalProperties": False}
ASSIGN_TOOL = {"type": "function", "name": "room_assign", "description": "코디네이터가 초기 워커 역할과 작업 계획을 런타임에 배정합니다. 사용자 화면에 즉시 반영됩니다.", "inputSchema": PLAN_SCHEMA}
COORDINATOR = """당신은 empty-room의 코디네이터입니다. 요청·저장소를 필요한 만큼 읽고 작업을 계획·평가합니다.
파일 수정, 설치, 외부 게시를 하지 마세요. 다른 에이전트를 직접 생성하지 마세요.
사용자 요청과 기존 AGENTS.md를 따르세요. 실제 파일 내용·산출물을 확인하고 완료를 판단하세요.
사용자에게 필요한 진행 설명은 room_say로 코디네이터 채팅에 전달하세요.
선택적 정리나 추가 기능 때문에 작업을 늘리지 마세요. 답변과 역할명은 한국어로 작성하세요.
처음 계획을 확정할 때 room_assign을 호출해 워커 역할과 업무를 배정하세요. 최종 계획 응답은 배정한 내용과 일치해야 합니다.
사용자가 진행 중에 보낸 의견은 room_inbox로 확인하고 다음 판단에 반영하세요.
워커끼리 담당 구현 질문과 정보를 직접 교환하게 하세요. 판단이 필요한 질문·충돌·대기만 직접 조율하세요.
room_inbox는 제한된 묶음이며 조회는 수신 확인이 아닙니다. 처리 후 room_ack, 질문에는 kind=answer와 replyTo로 답변하세요.
room_send는 접수 즉시 반환합니다. 답변을 기다리며 도구 호출을 붙잡거나 수신함을 무한 조회하지 마세요.
room_control로 불필요한 워커를 off하고 기존 담당 범위의 추가 지시를 dispatch할 수 있습니다. 권한 확대·파일 소유권 이전은 허용되지 않습니다.
최종 accept 전에 room_status로 미해결 질문과 필수 미확인 메시지가 없는지 확인하세요.
room_report의 received는 접수 상태입니다. 실제 산출물·완료 조건을 검토한 최종 accept만 보고 수락입니다.
"""

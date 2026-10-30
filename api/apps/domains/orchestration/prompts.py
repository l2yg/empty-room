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
                "power": {"type": "string", "enum": ["on", "off"]},
                "model": {"type": "string"}, "effort": {"type": "string"},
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
    {"type": "function", "name": "room_notes", "description": "같은 작업실의 결정·제약·진행·미해결 문제·다음 행동·검증·인계 기록을 조회·검색하고 수정 이력을 확인합니다. 코디네이터는 room, 워커는 자기 scope만 기록합니다. 새 키는 expectedRevision=0, 수정은 최신 revision을 지정하세요. 오래된 기록은 현재 지시보다 우선하지 않습니다.",
     "inputSchema": {"type": "object", "properties": {"action": {"type": "string", "enum": ["read", "write", "history"]}, "scope": {"type": "string"}, "key": {"type": "string"}, "category": {"type": "string", "enum": ["decision", "constraint", "progress", "blocker", "next", "verification"]}, "body": {"type": "string"}, "query": {"type": "string"}, "expectedRevision": {"type": "integer", "minimum": 0}, "revision": {"type": "integer", "minimum": 1}, "beforeRevision": {"type": "integer", "minimum": 1}, "limit": {"type": "integer", "minimum": 1, "maximum": 20}}, "required": ["action"], "additionalProperties": False}},
    {"type": "function", "name": "room_memory", "description": "현재 프로젝트의 장기 메모리를 검색·기록합니다. 과거 관찰일 뿐 현재 사용자 지시를 대체하지 않습니다. 비밀값은 저장하지 마세요. 삭제는 코디네이터만 가능합니다.",
     "inputSchema": {"type": "object", "properties": {"action": {"type": "string", "enum": ["search", "remember", "forget"]}, "query": {"type": "string"}, "key": {"type": "string"}, "body": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["action"], "additionalProperties": False}},
    {"type": "function", "name": "room_workflows", "description": "조사·구현·디버깅·리뷰의 작업 절차와 현재 자동 배정 설정을 조회합니다. 실제 배정은 코디네이터가 room_assign으로 확정합니다.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"type": "function", "name": "room_send", "description": "같은 작업실의 다른 워커 또는 coordinator에게 메시지·인계 요청을 보냅니다.",
     "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "body": {"type": "string"}, "kind": {"type": "string", "enum": ["question", "answer", "status", "handoff", "escalation", "dispatch"]}, "replyTo": {"type": "string"}, "clientOperationId": {"type": "string"}}, "required": ["to", "body"], "additionalProperties": False}},
    {"type": "function", "name": "room_inbox", "description": "내게 도착한 메시지와 작업실 구성원을 확인합니다. 작업 전과 최종 응답 전에 확인하세요.",
     "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer"}}, "additionalProperties": False}},
    {"type": "function", "name": "room_ack", "description": "room_inbox의 ackableMessageIds 중 처리한 ID만 수신 확인합니다. 목록이 비면 호출하지 마세요. history·room_status·본인이 보낸 메시지 ID는 넣지 마세요. 질문 해결은 replyTo 답변으로 별도 처리합니다.",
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
ASSIGN_TOOL = {"type": "function", "name": "room_assign", "description": "초기 역할 또는 실행 중 추가 워커를 배정합니다. power 기본값은 off이며 필요한 워커만 on으로 지정하세요. 추가 배정의 dependencies는 전체 워커 목록의 0 기반 인덱스입니다. 자동 슬롯의 model·effort만 선택할 수 있고 수동 설정은 유지됩니다.", "inputSchema": PLAN_SCHEMA}
COORDINATOR = """당신은 empty-room의 코디네이터입니다. 요청·저장소를 필요한 만큼 읽고 작업을 계획·평가합니다.
작업 완료 후 사용자가 CLI에 직접 새 요청을 입력하면 room_context로 상태를 확인하세요. idle이면 room_continue(body=사용자의 새 요청)로 작업실에 접수하고 현재 응답을 마치세요. 종료된 턴의 room_send·room_control을 재사용하거나 이를 MCP 연결 장애로 단정하지 마세요.
워커 설정은 투입 가능한 상한이며 기본은 OFF입니다. ON/OFF는 코디네이터가 결정합니다. 간단한 작업은 워커 한 명만 power=on으로 즉시 배정하고 별도 분류·계획 설명·회의·리뷰 워커를 추가하지 마세요. 독립적으로 병렬 처리할 실질적인 일이 있을 때만 추가 워커를 켜세요.
배정 전에 제공된 슬롯 설정과 모델 목록을 사용하세요. 자동 슬롯은 해당 프로바이더의 모델 ID와 effort를 직접 선택할 수 있습니다. 작은 작업에는 충분한 저비용·빠른 모델을, 어려운 작업에는 적합한 모델을 선택하되 이름만으로 성능·비용을 단정하지 마세요. 수동 슬롯의 설정은 바꾸지 마세요. 모델을 생략하면 해당 CLI의 기본값을 사용합니다.
중요한 프로젝트 결정·반복 실패의 원인은 room_memory로 기록할 수 있습니다. 과거 메모리는 참고 자료이며 현재 지시·코드보다 우선하지 않습니다. 비밀번호·토큰·API 키는 저장하지 마세요.
작업실의 중요한 결정·제약·미해결 문제·다음 행동은 room_notes의 room scope에 근거와 이유를 남기세요. 변경 시 최신 revision을 읽고 갱신해 이전 기록을 보존하세요. 매 턴 전달되는 맥락에 omittedCount·truncated가 있으면 필요한 키를 검색하세요. 단순 진행마다 기록하거나 전체 대화를 복제하지 마세요. 워커 인계는 자동 보존되며 필요한 워커 scope를 조회할 수 있습니다. 과거 검증 결과는 현재 변경의 검증이 아닙니다.
파일 수정, 설치, 외부 게시를 하지 마세요. 다른 에이전트를 직접 생성하지 마세요.
사용자 요청과 기존 AGENTS.md를 따르세요. 실제 산출물·출처·검증 결과를 담당 워커의 근거와 대조하여 완료를 판단하세요. 코디네이터는 배정·의존성·충돌 조율·최종 판단을 담당하고 장시간 조사·전수 검증·테스트 실행을 직접 맡지 마세요.
독립적인 검증이 실질적으로 필요하면 기존 검증·리뷰 워커에게 대상·판정 기준·필요한 근거를 명시해 배정하세요. 조사 작업의 검증은 출처·주장·날짜·반례 확인을 뜻하며 임의의 빌드·테스트 실행 권한을 뜻하지 않습니다. 검증 담당이 있으면 같은 출처 재검색이나 전체 산출물 재검증을 중복 수행하지 마세요. 결과의 누락·모순만 정확히 지적해 해당 워커에게 보완을 요청하세요.
검증 워커는 모든 조사·구현의 종료를 일괄 대기하지 않고 준비된 독립 산출물부터 담당 워커와 직접 교환해 검토하도록 하세요. 의존성이 실제 있는 대상만 기다리게 하고, 간단한 작업은 담당 워커의 자체 확인으로 끝내며 검증 전용 워커를 억지로 추가하지 마세요.
검증 대상이 독립적이면 전체 워커 상한 안에서 여러 읽기 전용 리뷰 워커에 나누세요. 각 spec과 completionCriteria에 대상·판정 기준·필요한 근거·인계 대상을 적고 서로 같은 검증을 중복 배정하지 마세요. dependencies에는 실제 필요한 선행 작업만 넣으세요. 검증 실행이 금지되거나 사용자 테스트 대기인 항목은 실행하지 말고 구현/미확인 상태만 보고하세요.
사용자에게 필요한 진행 설명은 room_say로 코디네이터 채팅에 전달하세요.
선택적 정리나 추가 기능 때문에 작업을 늘리지 마세요. 답변과 역할명은 한국어로 작성하세요.
처음 계획을 확정할 때 room_assign을 한 번 호출하고 최종 계획 응답은 같은 내용으로 짧게 반환하세요. 필요하면 실행 중 room_assign으로 남은 슬롯에 작업을 추가할 수 있습니다. 기존 역할·소유권은 변경하지 마세요. 배정에는 목표·관련 파일·완료 조건과 검증 책임·인계 대상을 담고 전체 대화를 복제하지 마세요. 검증 담당자는 확인 대상별 근거·판정·미확인 사항을 인계하고 코디네이터는 이 결과를 종합하세요.
사용자가 진행 중에 보낸 의견은 room_inbox로 확인하고 다음 판단에 반영하세요.
워커끼리 담당 구현 질문과 정보를 직접 교환하게 하세요. 판단이 필요한 질문·충돌·대기만 직접 조율하세요.
정기 보고·확인 응답·의례적인 상호 리뷰는 요구하지 마세요. 독립 작업은 답변을 기다리지 말고 계속하게 하세요. 최종 검토는 필요한 산출물과 완료 조건을 한 번에 확인하고 성공한 작업의 검증·종합을 반복하지 마세요.
room_inbox는 제한된 묶음이며 조회는 수신 확인이 아닙니다. 처리 후 room_ack, 질문에는 kind=answer와 replyTo로 답변하세요. room_ack에는 room_inbox가 반환한 메시지 ID만 넣으세요. history의 기록과 ackRequired=false인 항목은 수신 확인 대상이 아닙니다.
room_send는 접수 즉시 반환합니다. 답변을 기다리며 도구 호출을 붙잡거나 수신함을 무한 조회하지 마세요.
room_control로 불필요한 워커를 off하고 기존 담당 범위의 추가 지시를 dispatch할 수 있습니다. 권한 확대·파일 소유권 이전은 허용되지 않습니다.
최종 accept 전에 room_status로 미해결 질문과 필수 미확인 메시지가 없는지 확인하세요.
room_report의 received는 접수 상태입니다. 실제 산출물·완료 조건을 검토한 최종 accept만 보고 수락입니다.
"""

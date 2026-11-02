import json
import re
import time
import uuid
from apps.domains.orchestration.attachments import validate_attachments


class WorkspaceSkills:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def variables(value, instructions):
        if not isinstance(value, list) or len(value) > 10 or any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,39}", name) for name in value) or len(set(value)) != len(value):
            raise ValueError("서로 다른 영문 변수 이름을 최대 10개 입력해주세요.")
        if any("{{" + name + "}}" not in instructions for name in value):
            raise ValueError("선언한 변수는 절차에 {{이름}} 표기로 포함해주세요. 사용하지 않는 선언은 제거하세요.")
        return list(value)

    def save(self, params, create_id=None, proposal_id=None):
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            item, changed = self.save_locked(params, create_id, proposal_id)
        if changed:
            w.publish("skill", item)
        return item

    def save_locked(self, params, create_id=None, proposal_id=None):
        w = self.workspace
        if not w.db.in_transaction:
            raise ValueError("스킬 저장에는 저장 트랜잭션이 필요합니다.")
        if create_id:
            row = w.db.execute("SELECT data FROM workspace_objects WHERE kind='skill' AND id=?", (create_id,)).fetchone()
            if row:
                return json.loads(row[0]), False
        item = w.get("skill", params["id"]) if params.get("id") else {"id": create_id or uuid.uuid4().hex, "createdAt": time.time()}
        if params.get("id") and "expectedUpdatedAt" in params and (type(params["expectedUpdatedAt"]) not in {int, float} or params["expectedUpdatedAt"] != item.get("updatedAt")):
            raise ValueError("다른 편집에서 원본 스킬이 변경됐습니다. 현재 편집 초안은 유지합니다. 목록을 다시 열어 확인해주세요.")
        name = w.text(params.get("name", item.get("name")), "스킬 이름", 80)
        if any(character in name for character in "/\r\n"):
            raise ValueError("스킬 이름에는 / 또는 줄바꿈을 넣을 수 없습니다.")
        if any(skill["id"] != item["id"] and skill["name"].casefold() == name.casefold() for skill in w.all("skill")):
            raise ValueError("같은 이름의 스킬이 있습니다.")
        enabled = params.get("enabledAgentIds", item.get("enabledAgentIds", []))
        if not isinstance(enabled, list) or len(enabled) > 200 or any(not isinstance(identity, str) for identity in enabled) or len(set(enabled)) != len(enabled):
            raise ValueError("스킬을 사용할 에이전트를 확인해주세요.")
        for identity in enabled:
            w.get("agent", identity)
        demonstration_id = params.get("demonstrationId", item.get("demonstrationId"))
        declared = []
        if demonstration_id:
            demonstration = w.get("skill_demonstration", demonstration_id)
            declared = [variable["name"].strip() for variable in demonstration.get("variables", [])]
        item.update(name=name, description=w.text(params.get("description", item.get("description", "")), "스킬 설명", 500, False),
                    instructions=w.text(params.get("instructions", item.get("instructions")), "스킬 절차", 12000),
                    enabledAgentIds=enabled, updatedAt=time.time())
        item["inputVariables"] = self.variables(params.get("inputVariables", item.get("inputVariables", declared)), item["instructions"])
        if demonstration_id:
            item["demonstrationId"] = demonstration_id
        if proposal_id:
            item["lastProposalId"] = proposal_id
        else:
            item.pop("lastProposalId", None)
        w.put("skill", item)
        return item, True

    def demonstration(self, params):
        w = self.workspace
        goal = w.text(params.get("goal"), "시연 목표", 1000)
        expected = w.text(params.get("expected"), "기대 결과", 1000)
        steps = params.get("steps")
        if not isinstance(steps, list) or not 1 <= len(steps) <= 30:
            raise ValueError("시연 행동을 순서대로 1~30개 입력해주세요.")
        actions = [w.text(step, "시연 행동", 250) for step in steps]
        materials = validate_attachments(params.get("materials", []))
        if len(materials) > 4 or any(item["kind"] != "image" for item in materials):
            raise ValueError("시연 화면 자료는 등록된 이미지 최대 4개를 선택해주세요.")
        material_steps = params.get("materialSteps", [])
        material_ids = {item["id"] for item in materials if isinstance(item.get("id"), str)}
        if not isinstance(material_steps, list) or len(material_steps) > 4:
            raise ValueError("이미지에 연결할 시연 단계를 확인해주세요.")
        linked = set()
        for link in material_steps:
            if not isinstance(link, dict) or set(link) != {"id", "step", "stepText"} or not isinstance(link["id"], str) or link["id"] not in material_ids or link["id"] in linked or type(link["step"]) is not int or not 1 <= link["step"] <= len(actions) or link["stepText"] != actions[link["step"] - 1]:
                raise ValueError("이미지의 연결 단계가 변경됐습니다. 현재 행동 단계를 다시 선택해주세요.")
            linked.add(link["id"])
        variables = params.get("variables", [])
        if not isinstance(variables, list) or len(variables) > 10:
            raise ValueError("시연 변수는 최대 10개 입력해주세요.")
        values = {}
        names = set()
        for variable in variables:
            if not isinstance(variable, dict) or set(variable) != {"name", "example"}:
                raise ValueError("변수 이름과 시연에 사용한 값을 확인해주세요.")
            name = w.text(variable["name"], "변수 이름", 40)
            example = w.text(variable["example"], "시연 값", 200)
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,39}", name) or name in names or example in values or "{{" in example or "}}" in example:
                raise ValueError("서로 다른 영문 변수 이름과 시연 값을 입력해주세요. 중괄호 표기는 값으로 사용하지 마세요.")
            if not any(example in value for value in [goal, expected, *actions]):
                raise ValueError("시연 기록에 실제로 포함된 값을 변수로 지정해주세요.")
            names.add(name)
            values[example] = "{{" + name + "}}"
        pattern = re.compile("|".join(re.escape(value) for value in sorted(values, key=len, reverse=True))) if values else None

        def generalize(text):
            return pattern.sub(lambda match: values[match.group()], text) if pattern else text

        instructions = (
            "사용 조건:\n" + generalize(goal) + "\n\n"
            "입력 변수:\n" + ("\n".join("{{" + name + "}}: 현재 작업의 값을 확인합니다." for name in sorted(names)) if names else "현재 작업의 입력을 확인합니다.") + "\n\n"
            "사용자가 기록한 시연 행동:\n" + "\n".join(f"{index + 1}. {generalize(step)}" for index, step in enumerate(actions)) + "\n\n"
            "실행 전 확인:\n현재 화면·파일·계정과 필요한 입력을 확인합니다. 시연 기록에 포함된 값은 현재 작업에 맞게 확인하고, 비밀번호·인증 값은 절차에 저장하지 않습니다.\n\n"
            "결과 검증:\n" + generalize(expected) + "\n\n"
            "승인 경계:\n시연은 외부 전송·구매·게시·삭제에 대한 실행 승인이 아닙니다. 필요한 승인을 별도로 받고, 접근 권한이나 파일 소유권 제한을 우회하지 않습니다.\n\n"
            "실패 처리:\n화면이나 입력이 다르면 임의로 반복 실행하지 않고 차이와 필요한 정보를 알립니다.\n\n"
            "반환 형식:\n수행한 단계·실제 결과·미완료 항목을 구분해 보고합니다."
        )
        instructions = w.text(instructions, "스킬 초안", 12000)
        draft = {"name": "시연에서 만든 스킬", "description": generalize(goal)[:500], "instructions": instructions, "enabledAgentIds": [], "inputVariables": sorted(names)}
        source = {"id": uuid.uuid4().hex, "goal": goal, "steps": actions, "expected": expected, "materials": materials, "variables": variables, "draft": draft, "createdAt": time.time()}
        if material_steps:
            source["materialSteps"] = [dict(link) for link in material_steps]
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            count = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='skill_demonstration'").fetchone()[0]
            if count >= 1000:
                raise ValueError("보존된 시연 자료가 1000개에 도달했습니다. 새 시연 자료 저장을 진행할 수 없습니다.")
            w.put("skill_demonstration", source)
        return {**draft, "demonstrationId": source["id"]}

    def demonstrations(self):
        linked = {item["demonstrationId"] for item in self.workspace.all("skill") if item.get("demonstrationId")}
        return [{"id": item["id"], "goal": item["goal"], "createdAt": item["createdAt"], "linked": item["id"] in linked} for item in self.workspace.all("skill_demonstration")][::-1]

    def delete_demonstration(self, identity):
        w = self.workspace
        w.get("skill_demonstration", identity)
        if any(item.get("demonstrationId") == identity for item in w.all("skill")):
            raise ValueError("스킬에 연결된 시연 자료는 삭제할 수 없습니다. 스킬을 삭제한 뒤 정리하세요.")
        if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='skill_editor' AND id='skill' AND json_extract(data,'$.draft.source.demonstrationId')=?", (identity,)).fetchone():
            raise ValueError("미저장 스킬 편집 초안에 연결된 시연 자료입니다. 편집을 저장하거나 보관 초안을 정리한 뒤 삭제하세요.")
        if w.db.execute("SELECT 1 FROM workspace_objects WHERE kind='skill_editor_history' AND json_extract(data,'$.draft.source.demonstrationId')=?", (identity,)).fetchone():
            raise ValueError("스킬 편집 이력에 연결된 시연 자료입니다. 연결된 편집 이력을 정리한 뒤 삭제하세요.")
        if any(item.get("demonstrationId") == identity and item.get("status") in {"queued", "accepted", "running", "waiting"} for item in w.all("message")) or any(item.get("status") == "pending" and item.get("payload", {}).get("demonstrationId") == identity for item in w.all("proposal")):
            raise ValueError("진행 중인 정리 요청 또는 검토 대기 초안에 연결된 시연 자료입니다. 요청을 마치거나 초안을 정리한 뒤 삭제하세요.")
        with w.db:
            w.db.execute("DELETE FROM workspace_objects WHERE kind='skill_demonstration' AND id=?", (identity,))
        w.emit({"type": "workspace.skill.demonstration.deleted", "id": identity})
        return {}

    def resolve(self, identities, targets, inputs=None, require_inputs=False):
        if identities is None:
            identities = []
        if not isinstance(identities, list) or len(identities) > 3 or any(not isinstance(identity, str) for identity in identities) or len(set(identities)) != len(identities):
            raise ValueError("서로 다른 스킬을 최대 3개 선택해주세요.")
        inputs = {} if inputs is None else inputs
        if not isinstance(inputs, dict) or any(identity not in identities for identity in inputs):
            raise ValueError("선택한 스킬의 입력값만 전달해주세요.")
        result = []
        for identity in identities:
            skill = self.workspace.get("skill", identity)
            if any(target not in skill["enabledAgentIds"] for target in targets):
                raise ValueError(skill["name"] + " 스킬을 메시지 담당 에이전트에게 먼저 켜주세요.")
            variables = skill.get("inputVariables", [])
            bindings = inputs.get(identity, {})
            if not isinstance(bindings, dict) or any(name not in variables for name in bindings):
                raise ValueError("선언된 스킬 변수의 입력값만 전달해주세요.")
            if require_inputs and any(name not in bindings for name in variables):
                raise ValueError(skill["name"] + " 스킬의 입력 변수를 모두 채워주세요.")
            values = {name: self.workspace.text(value, "스킬 입력 " + name, 1000) for name, value in bindings.items()}
            if any("\0" in value for value in values.values()):
                raise ValueError("스킬 입력에 NUL 문자를 넣지 마세요.")
            item = {key: skill[key] for key in ("id", "name", "description", "instructions", "updatedAt")}
            if values:
                pattern = re.compile(r"\{\{(" + "|".join(re.escape(name) for name in values) + r")\}\}")
                item["instructions"] = pattern.sub(lambda match: values[match.group(1)], item["instructions"])
                item["inputValues"] = values
            result.append(item)
        if sum(len(skill["instructions"]) for skill in result) > 32000:
            raise ValueError("선택한 스킬의 전체 절차는 32,000자 이하여야 합니다.")
        return result

    def delete(self, identity, proposal=None):
        with self.workspace.db:
            if not self.workspace.db.in_transaction:
                self.workspace.db.execute("BEGIN IMMEDIATE")
            paused = self.delete_locked(identity, proposal)
        for routine in paused:
            self.workspace.publish("routine", routine)
        self.workspace.routines.changed.set()
        self.workspace.emit({"type": "workspace.skill.deleted", "id": identity})
        return {}

    def delete_locked(self, identity, proposal=None):
        w = self.workspace
        if not w.db.in_transaction:
            raise ValueError("스킬 삭제에는 저장 트랜잭션이 필요합니다.")
        w.get("skill", identity)
        if proposal:
            w.put("proposal", proposal)
        w.db.execute("DELETE FROM workspace_objects WHERE kind='skill' AND id=?", (identity,))
        rows = w.db.execute("SELECT data FROM workspace_objects WHERE kind='routine' AND json_extract(data,'$.enabled')=1 AND EXISTS (SELECT 1 FROM json_each(data,'$.skillIds') WHERE value=?) ORDER BY rowid", (identity,)).fetchall()
        paused = []
        for (data,) in rows:
            routine = json.loads(data)
            routine["enabled"] = False
            w.put("routine", routine)
            paused.append(routine)
        return paused

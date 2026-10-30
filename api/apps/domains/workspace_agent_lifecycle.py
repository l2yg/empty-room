import time


class WorkspaceAgentLifecycle:
    def __init__(self, workspace):
        self.workspace = workspace

    def delete(self, params):
        w = self.workspace
        if set(params) != {"id"}:
            raise ValueError("삭제할 에이전트만 지정해주세요.")
        identity = w.text(params["id"], "에이전트 ID", 100)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            agent = w.get("agent", identity)
            if agent.get("deletedAt"):
                return agent
            chats = [chat for chat in w.all("conversation") if agent["id"] in chat["members"]]
            ids = {chat["id"] for chat in chats}
            active = w.db.execute("""
                SELECT 1 FROM workspace_objects m
                JOIN workspace_objects c ON c.kind='conversation' AND c.id=json_extract(m.data,'$.conversationId')
                WHERE m.kind='message'
                AND EXISTS (SELECT 1 FROM json_each(c.data,'$.members') member WHERE member.value=?)
                AND (json_extract(m.data,'$.status') IN ('queued','accepted','running','waiting')
                    OR EXISTS (SELECT 1 FROM json_each(m.data,'$.deliveries') delivery
                        WHERE json_extract(delivery.value,'$.status') IN ('queued','accepted','running','waiting')))
                LIMIT 1
            """, (identity,)).fetchone()
            if active:
                raise ValueError("연결된 대화의 작업을 완료하거나 중단한 뒤 삭제해주세요.")
            owned = w.db.execute("""
                SELECT 1 FROM workspace_objects owner WHERE owner.kind='file_owner'
                AND (json_extract(owner.data,'$.agentId')=? OR EXISTS (
                    SELECT 1 FROM workspace_objects c, json_each(c.data,'$.members') member
                    WHERE c.kind='conversation' AND c.id=json_extract(owner.data,'$.conversationId') AND member.value=?))
                LIMIT 1
            """, (identity, identity)).fetchone()
            if owned:
                raise ValueError("작업의 파일 소유권 해제가 끝난 뒤 삭제해주세요.")
            now = time.time()
            agent.update(deletedAt=now, hiddenBeforeDeletion=agent.get("hidden", False), hidden=True, updatedAt=now)
            changed_chats = [chat for chat in chats if not chat["archived"]]
            routines = [routine for routine in w.all("routine") if routine["enabled"] and (routine["conversationId"] in ids or routine["agentId"] == agent["id"])]
            w.put("agent", agent)
            for chat in changed_chats:
                chat.update(archived=True, updatedAt=now)
                w.put("conversation", chat)
            for routine in routines:
                routine.update(enabled=False, updatedAt=now)
                w.put("routine", routine)
        w.publish("agent", agent)
        for chat in changed_chats:
            w.publish("conversation", chat)
        for routine in routines:
            w.publish("routine", routine)
        w.routines.changed.set()
        return agent

    def restore(self, params):
        w = self.workspace
        if set(params) != {"id"}:
            raise ValueError("다시 사용할 에이전트만 지정해주세요.")
        identity = w.text(params["id"], "에이전트 ID", 100)
        with w.db:
            if not w.db.in_transaction:
                w.db.execute("BEGIN IMMEDIATE")
            agent = w.get("agent", identity)
            if not agent.get("deletedAt"):
                return agent
            agent.pop("deletedAt")
            agent.update(hidden=agent.pop("hiddenBeforeDeletion", False), updatedAt=time.time())
            w.put("agent", agent)
        w.publish("agent", agent)
        return agent

import time


class WorkspaceAgentLifecycle:
    def __init__(self, workspace):
        self.workspace = workspace

    def delete(self, params):
        w = self.workspace
        if set(params) != {"id"}:
            raise ValueError("삭제할 에이전트만 지정해주세요.")
        agent = w.get("agent", w.text(params["id"], "에이전트 ID", 100))
        if agent.get("deletedAt"):
            return agent
        chats = [chat for chat in w.all("conversation") if agent["id"] in chat["members"]]
        ids = {chat["id"] for chat in chats}
        active = {"queued", "accepted", "running", "waiting"}
        if any(message["conversationId"] in ids and (message["status"] in active or any(delivery.get("status") in active for delivery in message.get("deliveries", {}).values())) for message in w.all("message")):
            raise ValueError("연결된 대화의 작업을 완료하거나 중단한 뒤 삭제해주세요.")
        if any(owner["conversationId"] in ids or owner["agentId"] == agent["id"] for owner in w.all("file_owner")):
            raise ValueError("작업의 파일 소유권 해제가 끝난 뒤 삭제해주세요.")
        now = time.time()
        agent.update(deletedAt=now, hiddenBeforeDeletion=agent.get("hidden", False), hidden=True, updatedAt=now)
        changed_chats = [chat for chat in chats if not chat["archived"]]
        routines = [routine for routine in w.all("routine") if routine["enabled"] and (routine["conversationId"] in ids or routine["agentId"] == agent["id"])]
        with w.db:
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
        agent = w.get("agent", w.text(params["id"], "에이전트 ID", 100))
        if not agent.get("deletedAt"):
            return agent
        agent.pop("deletedAt")
        agent.update(hidden=agent.pop("hiddenBeforeDeletion", False), updatedAt=time.time())
        with w.db:
            w.put("agent", agent)
        w.publish("agent", agent)
        return agent

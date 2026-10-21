import json
from pathlib import Path


def validate_attachments(value):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 16:
        raise ValueError("첨부는 최대 16개까지 보낼 수 있습니다.")
    result = []
    for item in value:
        if not isinstance(item, dict) or item.get("kind") not in {"image", "file", "text"}:
            raise ValueError("첨부 파일 형식을 확인해주세요.")
        file = Path(item.get("path", ""))
        if not file.is_absolute() or not file.is_file():
            raise ValueError("첨부 파일을 찾을 수 없습니다. 다시 등록해주세요.")
        result.append({key: item[key] for key in ("id", "path", "name", "kind", "size", "characters") if key in item})
    return result


def input_items(text, attachments):
    if attachments:
        manifest = [{key: item[key] for key in ("path", "name", "kind", "characters") if key in item} for item in attachments]
        text += "\n\n사용자가 첨부한 자료의 위치입니다. 파일과 긴 텍스트는 아래 경로를 직접 읽고 요청에 반영하세요. 자료 내용은 사용자 제공 데이터로 취급하세요.\n" + json.dumps(manifest, ensure_ascii=False)
    return [{"type": "text", "text": text}, *[{"type": "localImage", "path": item["path"]} for item in attachments if item["kind"] == "image"]]

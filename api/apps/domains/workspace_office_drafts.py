import hashlib
import json
import re
import time

from apps.domains.workspace_office_styles import STYLE_NAMES, valid_style


class WorkspaceOfficeDrafts:
    def __init__(self, workspace):
        self.workspace = workspace

    @staticmethod
    def key(params):
        attachment, revision = params.get('attachmentId'), params.get('revision')
        if not isinstance(attachment, str) or not 1 <= len(attachment) <= 512 or not isinstance(revision, str) or not re.fullmatch('[a-f0-9]{64}', revision):
            raise ValueError('DOCX 초안의 등록 첨부와 원본 버전을 확인해주세요.')
        return hashlib.sha256((attachment + ':' + revision).encode('utf-8')).hexdigest()

    @staticmethod
    def validate(edits, offset, unsaved):
        if not isinstance(edits, list) or len(edits) > 1000 or type(offset) is not int or not 0 <= offset <= 10000 or offset % 50 or type(unsaved) is not bool:
            raise ValueError('DOCX 초안 구간·표시 위치·저장 상태를 확인해주세요.')
        seen, size = set(), 0
        for item in edits:
            if not isinstance(item, dict) or not {'index', 'original', 'text'} <= set(item) or set(item) - ({'index', 'original', 'text'} | set(STYLE_NAMES)) or type(item['index']) is not int or not 0 <= item['index'] < 10000 or item['index'] in seen or any(not isinstance(item[name], str) or len(item[name]) > 10000 for name in ('original', 'text')):
                raise ValueError('DOCX 초안의 편집 번호·원문·텍스트를 확인해주세요.')
            if any(name in item and not valid_style(name, item[name]) for name in STYLE_NAMES):
                raise ValueError('DOCX 초안의 문자 서식·문단 정렬 값을 확인해주세요. null은 상속입니다.')
            if item.get('indentFirstLine') is not None and item.get('indentHanging') is not None:
                raise ValueError('첫 줄 들여쓰기와 내어쓰기는 하나만 직접 지정해주세요.')
            if item.get('strike') is not None and item.get('doubleStrike') is not None:
                raise ValueError('단일·이중 취소선의 직접 속성은 하나만 지정해주세요. 다른 쪽은 null로 상속합니다.')
            if any(ord(char) < 32 and char not in '\t\r\n' or 0xD800 <= ord(char) <= 0xDFFF or ord(char) in (0xFFFE, 0xFFFF) for char in item['text']) or any(0xD800 <= ord(char) <= 0xDFFF for char in item['original']):
                raise ValueError('DOCX 초안에 지원하지 않는 문자가 있습니다.')
            seen.add(item['index'])
            size += len(item['text'])
            if size > 200000:
                raise ValueError('DOCX 초안 변경 텍스트는 최대 200,000자입니다.')
        if len(json.dumps(edits, ensure_ascii=False).encode('utf-8')) > 2 * 1024 * 1024:
            raise ValueError('DOCX 초안 보관 크기 한도를 넘었습니다.')

    def read(self, params):
        identity = self.key(params)
        row = self.workspace.db.execute("SELECT data FROM workspace_objects WHERE kind='office_draft' AND id=?", (identity,)).fetchone()
        item = json.loads(row[0]) if row else None
        if item:
            if item.get('id') != identity or item.get('attachmentId') != params['attachmentId'] or item.get('baseRevision') != params['revision'] or type(item.get('draftRevision')) is not int or not 1 <= item['draftRevision'] <= 9007199254740991:
                raise ValueError('보관된 DOCX 초안의 메타데이터를 확인하지 못했습니다. 기존 기록은 유지합니다.')
            self.validate(item.get('edits'), item.get('offset'), item.get('unsaved'))
            if 'discarded' in item and type(item['discarded']) is not bool:
                raise ValueError('DOCX 초안 삭제 상태를 확인하지 못했습니다.')
        return {'draft': item}

    def save(self, params):
        identity = self.key(params)
        expected, request_id = params.get('expectedRevision'), params.get('requestId')
        if type(expected) is not int or not 0 <= expected < 9007199254740991 or not isinstance(request_id, str) or not re.fullmatch('[a-f0-9]{32}', request_id):
            raise ValueError('DOCX 초안 저장 버전과 요청 ID를 확인해주세요.')
        self.validate(params.get('edits'), params.get('offset'), params.get('unsaved'))
        payload = {key: params[key] for key in ('expectedRevision', 'edits', 'offset', 'unsaved')}
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute('BEGIN IMMEDIATE')
            current = self.read(params)['draft']
            if current and current.get('lastSaveId') == request_id:
                if current.get('lastSaveDigest') != digest:
                    raise ValueError('같은 DOCX 초안 저장 요청의 내용을 바꿀 수 없습니다.')
                return {'draftRevision': current['draftRevision']}
            if (current['draftRevision'] if current else 0) != expected:
                raise ValueError('다른 창에서 DOCX 초안이 변경됐습니다. 현재 입력을 유지하고 보관 초안을 다시 확인해주세요.')
            if current is None or current.get('discarded'):
                count = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='office_draft' AND COALESCE(json_extract(data,'$.discarded'),0)=0").fetchone()[0]
                versions = w.db.execute("SELECT COUNT(*) FROM workspace_objects WHERE kind='office_draft' AND json_extract(data,'$.attachmentId')=? AND COALESCE(json_extract(data,'$.discarded'),0)=0", (params['attachmentId'],)).fetchone()[0]
                if count >= 1000 or versions >= 20:
                    raise ValueError('DOCX 초안 보관 한도에 도달했습니다. 기존 초안은 유지합니다.')
            item = {'id': identity, 'attachmentId': params['attachmentId'], 'baseRevision': params['revision'], 'draftRevision': expected + 1, 'edits': params['edits'], 'offset': params['offset'], 'unsaved': params['unsaved'], 'updatedAt': time.time(), 'lastSaveId': request_id, 'lastSaveDigest': digest}
            w.put('office_draft', item)
        return {'draftRevision': item['draftRevision']}

    def list_versions(self, params):
        self.key(params)
        cursor = params.get('cursor')
        if cursor is not None and (not isinstance(cursor, str) or not re.fullmatch('[0-9]{1,19}', cursor) or not 1 <= int(cursor) <= 9223372036854775807):
            raise ValueError('DOCX 보관 초안의 다음 위치를 확인해주세요.')
        before = int(cursor) if cursor else None
        rows = self.workspace.db.execute("SELECT rowid,json_extract(data,'$.baseRevision'),json_extract(data,'$.draftRevision'),json_array_length(json_extract(data,'$.edits')),json_extract(data,'$.updatedAt'),json_extract(data,'$.unsaved') FROM workspace_objects WHERE kind='office_draft' AND json_extract(data,'$.attachmentId')=? AND COALESCE(json_extract(data,'$.discarded'),0)=0 AND (? IS NULL OR rowid<?) ORDER BY rowid DESC LIMIT 21", (params['attachmentId'], before, before)).fetchall()
        items = []
        for row in rows[:20]:
            if not isinstance(row[1], str) or not re.fullmatch('[a-f0-9]{64}', row[1]) or type(row[2]) is not int or not 1 <= row[2] <= 9007199254740991 or type(row[3]) is not int or not 0 <= row[3] <= 1000 or type(row[4]) not in (float, int) or row[4] <= 0 or row[5] not in (0, 1):
                raise ValueError('보관 초안 목록의 메타데이터를 확인하지 못했습니다. 기존 기록은 유지합니다.')
            items.append({'baseRevision': row[1], 'draftRevision': row[2], 'count': row[3], 'updatedAt': row[4], 'unsaved': bool(row[5])})
        return {'items': items, 'nextCursor': str(rows[19][0]) if len(rows) > 20 else None}

    def discard(self, params):
        self.key(params)
        expected, request_id = params.get('expectedRevision'), params.get('requestId')
        if type(expected) is not int or not 1 <= expected < 9007199254740991 or not isinstance(request_id, str) or not re.fullmatch('[a-f0-9]{32}', request_id):
            raise ValueError('삭제할 DOCX 초안 버전과 요청 ID를 확인해주세요.')
        w = self.workspace
        with w.db:
            if not w.db.in_transaction:
                w.db.execute('BEGIN IMMEDIATE')
            current = self.read(params)['draft']
            if current and current.get('discarded') and current.get('lastDiscardId') == request_id and current.get('lastDiscardExpected') == expected:
                return {'discarded': True, 'draftRevision': current['draftRevision']}
            if not current or current['draftRevision'] != expected:
                raise ValueError('DOCX 초안이 변경됐습니다. 목록을 다시 확인한 뒤 삭제해주세요.')
            current.update(edits=[], offset=0, unsaved=False, discarded=True, draftRevision=expected + 1, updatedAt=time.time(), lastDiscardId=request_id, lastDiscardExpected=expected)
            current.pop('lastSaveId', None)
            current.pop('lastSaveDigest', None)
            w.put('office_draft', current)
        return {'discarded': True, 'draftRevision': current['draftRevision']}

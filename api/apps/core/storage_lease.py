import os
import stat
from pathlib import Path

if os.name == "nt":
    import msvcrt
else:
    import fcntl


class StorageLease:
    def __init__(self, directory):
        self.fd = None
        filename = Path(directory) / ".runtime-owner.lock"
        descriptor = os.open(filename, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            os.set_inheritable(descriptor, False)
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                raise ValueError("저장소 잠금은 일반 파일이어야 합니다.")
            os.lseek(descriptor, 0, os.SEEK_SET)
            if os.name == "nt":
                msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException as error:
            os.close(descriptor)
            raise ValueError("다른 백엔드가 이 저장소를 사용 중이거나 저장소 잠금을 얻지 못했습니다. 기존 실행과 데이터는 변경하지 않습니다.") from error
        self.fd = descriptor

    def close(self):
        if self.fd is None:
            return
        descriptor, self.fd = self.fd, None
        try:
            os.lseek(descriptor, 0, os.SEEK_SET)
            if os.name == "nt":
                msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(descriptor, fcntl.LOCK_UN)
        finally:
            os.close(descriptor)

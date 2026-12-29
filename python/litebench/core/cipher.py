"""Reads and writes SQLCipher files. Every page is encrypted with AES-256-CBC and signed. The end of each page holds
its IV and its signature. Format: https://www.zetetic.net/sqlcipher/design/"""
import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass, replace
from typing import Union

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from .i18n import T

PAGE_SIZES = [512, 1024, 2048, 4096, 8192, 16384, 32768, 65536]
HASHES = ['sha512', 'sha256', 'sha1']       # names of hashlib
MAGIC = b'SQLite format 3\0'


@dataclass(frozen=True)
class Settings:
    """How a file is encrypted. version is 4, 3, 2 or 'custom'."""
    version: Union[int, str]
    page_size: int
    iterations: int             # of the key derivation (PBKDF2)
    hash: str                   # of the key derivation
    mac_hash: str               # of the page signatures
    header: int = 0             # bytes at the start of the file that stay readable

    @property
    def mac(self):
        return hashlib.new(self.mac_hash).digest_size

    @property
    def reserve(self):
        """Bytes at the end of a page: IV and signature, in whole blocks. See Database.with_reserve."""
        return -(-(16 + self.mac) // 16) * 16


VERSIONS = {
    4: Settings(4, 4096, 256000, 'sha512', 'sha512'),
    3: Settings(3, 1024, 64000, 'sha1', 'sha1'),
    2: Settings(2, 1024, 4000, 'sha1', 'sha1'),
}


def custom(page_size, iterations, hash, mac_hash=None, header=0):
    """Settings chosen by the user. Raises ValueError when SQLCipher has no such setting."""
    if page_size not in PAGE_SIZES:
        raise ValueError(T('This page size does not exist.'))
    if type(iterations) is not int or not 1 <= iterations <= 10_000_000:
        raise ValueError(T('KDF iterations must be a whole number from 1 to 10,000,000.'))
    if hash not in HASHES or (mac_hash or hash) not in HASHES:
        raise ValueError(T('This algorithm does not exist.'))
    if type(header) is not int or header not in range(0, 97, 16):
        raise ValueError(T('The plaintext header must be 0, 16, 32, 48, 64, 80 or 96 bytes.'))
    return Settings('custom', page_size, iterations, hash, mac_hash or hash, header)


def is_plain(data):
    """With a plaintext header a file begins like a plain database. Then the rest of page 1 shows it: what follows the
    header makes no sense."""
    if not data:
        return True
    if data[:16] != MAGIC:
        return False
    if len(data) < 512:
        return True
    cells, start = int.from_bytes(data[103:105], 'big'), int.from_bytes(data[105:107], 'big') or 65536
    return (data[21:24] == b'\x40\x20\x20' and not any(data[72:92]) and data[100] in (2, 5, 10, 13)
            and start <= _page_size(data) - data[20] and 108 + 2 * cells <= start)


def _page_size(data):
    size = int.from_bytes(data[16:18], 'big')
    return 65536 if size == 1 else size


_RAW_KEY = re.compile(r"x'([0-9a-f]{64})([0-9a-f]{32})?'", re.I)


def _salt_in(password, header):
    """A key may bring its own salt: 64 hex digits for the key and 32 for the salt. A file with a plaintext header needs
    that, because it has no place for the salt."""
    raw = _RAW_KEY.fullmatch(password)
    own = bytes.fromhex(raw[2]) if raw and raw[2] else None
    if header and not own:
        raise ValueError(T("With a plaintext header the file cannot store the salt. Use a key with a salt instead of a password: x'96 hex digits'."))
    return own


class _Pages:
    """The keys of a file, and what is done with them to one page."""

    def __init__(self, password, salt, s):
        raw = _RAW_KEY.fullmatch(password)                  # a ready-made key instead of a password
        key = bytes.fromhex(raw[1]) if raw else hashlib.pbkdf2_hmac(s.hash, password.encode(), salt, s.iterations, 32)
        self.aes = algorithms.AES(key)
        self.mac = hmac.new(hashlib.pbkdf2_hmac(s.hash, key, bytes(b ^ 0x3a for b in salt), 2, 32), digestmod=s.mac_hash)

    def sign(self, content, number):
        """What is signed: the encrypted content with its IV, and the page number."""
        mac = self.mac.copy()
        mac.update(content)
        mac.update(number.to_bytes(4, 'little'))
        return mac.digest()

    def crypt(self, data, iv, encrypt=False):
        cipher = Cipher(self.aes, modes.CBC(iv))
        run = cipher.encryptor() if encrypt else cipher.decryptor()
        return run.update(data) + run.finalize()


def decrypt(file, password, custom=None):
    """Returns (bytes of the plain database, Settings). Finds the version and page size by checking the signature of
    page 1. custom: settings of the user, tried alone. The Settings can be given to encrypt() again."""
    file = bytes(file)
    for s in [custom] if custom else VERSIONS.values():
        first = s.header or 16
        pages = _Pages(password, _salt_in(password, s.header) or file[:16], s)
        for size in [s.page_size] if custom else dict.fromkeys([s.page_size, 4096, 1024, 2048, 8192, 16384, 32768, 65536, 512]):
            end = size - s.reserve

            def good(at, start, number):
                signature = file[at + end + 16:at + end + 16 + s.mac]
                return hmac.compare_digest(signature, pages.sign(file[at + start:at + end + 16], number))

            if len(file) < size or len(file) % size or not good(0, first, 1):
                continue
            out = [file[:first] if s.header else MAGIC]
            for number, at in enumerate(range(0, len(file), size), 1):
                start = first if number == 1 else 0
                if not good(at, start, number):
                    raise ValueError(T('Page {0} of the encrypted file is damaged.', number))
                out += [pages.crypt(file[at + start:at + end], file[at + end:at + end + 16]), bytes(s.reserve)]
            return b''.join(out), replace(s, page_size=size)
    raise ValueError(T('Wrong password, or other encryption settings.') if custom else T('Wrong password, or not an SQLite database.'))


def encrypt(data, password, settings=VERSIONS[4]):
    """data: a plain database whose pages keep settings.reserve free bytes, see Database.with_reserve."""
    data, s = bytes(data), settings
    if data[20] < s.reserve:
        raise ValueError(T('The database pages have no room for encryption.'))
    salt = _salt_in(password, s.header) or secrets.token_bytes(16)
    pages, size, first = _Pages(password, salt, s), _page_size(data), s.header or 16
    end, out = size - s.reserve, [data[:first] if s.header else salt]
    for number, at in enumerate(range(0, len(data), size), 1):
        iv = secrets.token_bytes(16)
        content = pages.crypt(data[at + (first if number == 1 else 0):at + end], iv, encrypt=True) + iv
        out.append((content + pages.sign(content, number)).ljust(len(content) + s.reserve - 16, b'\0'))
    return b''.join(out)

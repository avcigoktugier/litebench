"""The SQLCipher file format. The JavaScript version is the other side: it was tested with the real SQLCipher."""
import json
import subprocess
from pathlib import Path

import pytest

from litebench.core import cipher
from litebench.core.database import Database

ROOT = Path(__file__).resolve().parent.parent.parent
KEY = "x'" + '0123456789abcdef' * 6 + "'"

CASES = {
    'version 4': ('şifre 1', cipher.VERSIONS[4]),
    'version 3': ('abc', cipher.VERSIONS[3]),
    'version 2': ('abc', cipher.VERSIONS[2]),
    'custom': ('gizli', cipher.custom(8192, 12345, 'sha1', 'sha256')),
    'custom, 65536': ('gizli', cipher.custom(65536, 1000, 'sha256', 'sha1')),
    'plaintext header': (KEY, cipher.custom(4096, 256000, 'sha512', header=32)),
}

JS = """const C=require('./js/cipher.js'),fs=require('fs');
(async()=>{const seen=[];for(const c of JSON.parse(process.argv[1])){
  const {bytes,options}=await C.decrypt(new Uint8Array(fs.readFileSync(c.ours)),c.password,c.options.version==='custom'?c.options:null);
  fs.writeFileSync(c.opened,bytes);
  fs.writeFileSync(c.theirs,await C.encrypt(new Uint8Array(fs.readFileSync(c.plain)),c.password,c.options));
  seen.push([options.version,options.pageSize]);}
process.stdout.write(JSON.stringify(seen))})().catch(e=>{console.error(e);process.exit(1)})"""


@pytest.fixture
def ready(library):
    library.set_pragma('user_version', 5)
    return lambda s: library.with_reserve(s.reserve, s.page_size)


def test_files_travel_both_ways_between_python_and_javascript(library, ready, tmp_path):
    jobs, dump, web = [], library.dump(), {'sha1': 'SHA-1', 'sha256': 'SHA-256', 'sha512': 'SHA-512'}
    for i, (password, s) in enumerate(CASES.values()):
        files = {k: str(tmp_path / f'{i}-{k}.db') for k in ('plain', 'ours', 'opened', 'theirs')}
        plain = ready(s)
        Path(files['plain']).write_bytes(plain)
        Path(files['ours']).write_bytes(cipher.encrypt(plain, password, s))
        options = {'version': s.version}
        if s.version == 'custom':
            options.update(pageSize=s.page_size, iterations=s.iterations, hash=web[s.hash], macHash=web[s.mac_hash], header=s.header)
        jobs.append({**files, 'password': password, 'options': options})
    run = subprocess.run(['node', '-e', JS, json.dumps(jobs)], cwd=ROOT, capture_output=True)
    assert run.returncode == 0, run.stderr.decode()
    assert json.loads(run.stdout) == [[s.version, s.page_size] for _, s in CASES.values()]
    for job, (password, s) in zip(jobs, CASES.values()):
        theirs = Path(job['theirs']).read_bytes()
        assert not cipher.is_plain(theirs) and theirs != Path(job['ours']).read_bytes()
        data, found = cipher.decrypt(theirs, password, s if s.version == 'custom' else None)
        assert found == s
        for content in (data, Path(job['opened']).read_bytes()):
            db = Database(content)
            assert db.dump() == dump and db.value('PRAGMA integrity_check') == 'ok' and db.pragma('user_version') == 5


@pytest.mark.parametrize('case', CASES)
def test_round_trip(case, ready):
    password, s = CASES[case]
    plain, chosen = ready(s), s if s.version == 'custom' else None
    file = cipher.encrypt(plain, password, s)
    assert len(file) == len(plain) and cipher.is_plain(plain) and not cipher.is_plain(file)
    assert (file[:s.header] == plain[:s.header]) and b'CREATE TABLE' not in file
    data, found = cipher.decrypt(file, password, chosen)
    assert data == plain and found == s
    assert cipher.decrypt(cipher.encrypt(data, password, found), password, chosen)[0] == plain
    with pytest.raises(ValueError, match='Wrong password'):
        cipher.decrypt(file, KEY.replace('0', '1') if s.header else 'wrong', chosen)


def test_other_page_size_is_found(library):
    s = cipher.VERSIONS[2]
    data, found = cipher.decrypt(cipher.encrypt(library.with_reserve(s.reserve, 2048), 'abc', s), 'abc')
    assert (found.version, found.page_size) == (2, 2048) and Database(data).value('SELECT count(*) FROM loans') == 420


def test_key_with_its_own_salt(ready):
    file = cipher.encrypt(ready(cipher.VERSIONS[4]), KEY)
    assert file[:16] == bytes.fromhex(KEY[66:98])
    assert cipher.decrypt(file, KEY[:66] + "'")[1].version == 4         # the same key without a salt: it is in the file


def test_damage_and_wrong_input(ready):
    s = cipher.VERSIONS[2]
    file = bytearray(cipher.encrypt(ready(s), 'abc', s))
    file[2 * 1024 + 5] ^= 1
    with pytest.raises(ValueError, match='Page 3 of'):
        cipher.decrypt(file, 'abc')
    for junk in (b'x', b'x' * 100, b'x' * 1024):
        with pytest.raises(ValueError, match='Wrong password'):
            cipher.decrypt(junk, 'abc', cipher.custom(1024, 1, 'sha1'))
    with pytest.raises(ValueError, match='no room'):
        cipher.encrypt(Database().to_bytes(), 'abc')
    with pytest.raises(ValueError, match='salt'):
        cipher.encrypt(b'P' * 4096, 'gizli', cipher.custom(4096, 10, 'sha512', header=32))


@pytest.mark.parametrize('values, message', [
    ((4096, 10, 'sha512', None, 20), 'plaintext header'), ((5000, 10, 'sha512'), 'page size'), ((4096, 0, 'sha512'), 'KDF'),
    ((4096, 1.5, 'sha512'), 'KDF'), ((4096, 10, 'md5'), 'algorithm'), ((4096, 10, 'sha1', 'md5'), 'algorithm')])
def test_settings_that_do_not_exist(values, message):
    with pytest.raises(ValueError, match=message):
        cipher.custom(*values)


def test_plain_files_are_recognised(library):
    assert cipher.is_plain(b'') and cipher.is_plain(library.to_bytes()) and cipher.is_plain(Database().to_bytes())
    assert not cipher.is_plain(b'hello') and not cipher.is_plain(b'SQLite format 3\0' + b'\x55' * 1008)

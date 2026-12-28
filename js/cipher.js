/* cipher.js - reads and writes SQLCipher files with the browser's own cryptography (WebCrypto). No DOM.
   Every page is encrypted with AES-256-CBC and signed. The end of each page holds its IV and its signature.
   Format: https://www.zetetic.net/sqlcipher/design/ */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
const Cipher = (() => {
  const VERSIONS = {
    4: { hash: 'SHA-512', iterations: 256000, mac: 64, reserve: 80, pageSize: 4096 },
    3: { hash: 'SHA-1', iterations: 64000, mac: 20, reserve: 48, pageSize: 1024 },
    2: { hash: 'SHA-1', iterations: 4000, mac: 20, reserve: 48, pageSize: 1024 }
  };
  const MACS = { 'SHA-1': 20, 'SHA-256': 32, 'SHA-512': 64 }, PAGES = [512, 1024, 2048, 4096, 8192, 16384, 32768, 65536];

  /** The numbers for a version, or for settings of the user: {version: 'custom', pageSize, iterations, hash, macHash, header}. */
  function settings(o) {
    if (o.version !== 'custom') return VERSIONS[o.version];
    const { pageSize, iterations, hash, macHash = hash, header = 0 } = o, mac = MACS[macHash];
    if (!PAGES.includes(pageSize)) throw new Error(T('This page size does not exist.'));
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10000000) throw new Error(T('KDF iterations must be a whole number from 1 to 10,000,000.'));
    if (!MACS[hash] || !mac) throw new Error(T('This algorithm does not exist.'));
    if (!Number.isInteger(header) || header < 0 || header > 96 || header % 16) throw new Error(T('The plaintext header must be 0, 16, 32, 48, 64, 80 or 96 bytes.'));
    return { hash, macHash, iterations, mac, reserve: Math.ceil((16 + mac) / 16) * 16, pageSize, header };      // IV and signature, in whole blocks
  }
  const subtle = () => {
    if (!globalThis.crypto?.subtle) throw new Error(T('This browser offers no encryption for this page.'));
    return crypto.subtle;
  };
  const MAGIC = new TextEncoder().encode('SQLite format 3\0');
  /** With a plaintext header a file begins like a plain database. Then the rest of page 1 shows it: what follows the header makes no sense. */
  const isPlain = bytes => {
    if (!bytes.length) return true;
    if (!MAGIC.every((b, i) => bytes[i] === b)) return false;
    if (bytes.length < 512) return true;
    const two = at => bytes[at] << 8 | bytes[at + 1], size = two(16) === 1 ? 65536 : two(16), cells = two(103), start = two(105) || 65536;
    return bytes[21] === 64 && bytes[22] === 32 && bytes[23] === 32 && bytes.subarray(72, 92).every(b => !b) && [2, 5, 10, 13].includes(bytes[100])
      && start <= size - bytes[20] && 108 + 2 * cells <= start;
  };

  async function keys(password, salt, { hash, macHash = hash, iterations }) {
    const derive = async (secret, s, n) => new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash, salt: s, iterations: n },
      await subtle().importKey('raw', secret, 'PBKDF2', false, ['deriveBits']), 256));
    const raw = password.match(/^x'([0-9a-f]{64})([0-9a-f]{32})?'$/i);          // a ready-made key instead of a password
    const key = raw ? Uint8Array.from(raw[1].match(/../g), h => parseInt(h, 16)) : await derive(new TextEncoder().encode(password), salt, iterations);
    const macKey = await derive(key, salt.map(b => b ^ 0x3a), 2);
    return {
      aes: await subtle().importKey('raw', key, 'AES-CBC', false, ['encrypt', 'decrypt']),
      mac: await subtle().importKey('raw', macKey, { name: 'HMAC', hash: macHash }, false, ['sign', 'verify'])
    };
  }

  /** What is signed: the encrypted content, the IV and the page number. */
  function signed(page, start, end, number) {
    const data = new Uint8Array(end - start + 20);
    data.set(page.subarray(start, end + 16));
    new DataView(data.buffer).setUint32(data.length - 4, number, true);
    return data;
  }

  /** WebCrypto insists on padding, SQLCipher has none. So one block of valid padding is added before decrypting. */
  async function decryptBlocks(aes, iv, data) {
    const last = data.slice(-16);
    const padding = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: last }, aes, new Uint8Array(0)));
    const all = new Uint8Array(data.length + 16);
    all.set(data); all.set(padding, data.length);
    return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv }, aes, all));
  }

  /** A key may bring its own salt: 64 hex digits for the key and 32 for the salt. A file with a plaintext header needs that, because it has no place for the salt. */
  function saltIn(password, header) {
    const own = password.match(/^x'[0-9a-f]{64}([0-9a-f]{32})'$/i);
    if (header && !own) throw new Error(T("With a plaintext header the file cannot store the salt. Use a key with a salt instead of a password: x'96 hex digits'."));
    return own && Uint8Array.from(own[1].match(/../g), h => parseInt(h, 16));
  }

  /** Returns {bytes, options}. Finds the version and page size by checking the signature of page 1. custom: settings of the user, tried alone. */
  async function decrypt(file, password, custom = null) {
    for (const version of custom ? ['custom'] : [4, 3, 2]) {
      const v = custom ? settings(custom) : VERSIONS[version], { header = 0 } = v, first = header || 16;
      const k = await keys(password, saltIn(password, header) || file.slice(0, 16), v);
      for (const pageSize of custom ? [v.pageSize] : [v.pageSize, 4096, 1024, 2048, 8192, 16384, 32768, 65536, 512]) {
        if (file.length % pageSize || file.length < pageSize) continue;
        const end = pageSize - v.reserve;
        const good = (page, n) => subtle().verify('HMAC', k.mac, page.subarray(end + 16, end + 16 + v.mac), signed(page, n === 1 ? first : 0, end, n));
        if (!await good(file.subarray(0, pageSize), 1)) continue;
        const out = new Uint8Array(file.length);
        for (let n = 1, at = 0; at < file.length; n++, at += pageSize) {
          const page = file.subarray(at, at + pageSize), start = n === 1 ? first : 0;
          if (!await good(page, n)) throw new Error(T`Page ${n} of the encrypted file is damaged.`);
          out.set(await decryptBlocks(k.aes, page.slice(end, end + 16), page.slice(start, end)), at + start);
        }
        out.set(header ? file.subarray(0, header) : MAGIC);
        return { bytes: out, options: { ...custom, version, pageSize, reserve: v.reserve } };
      }
    }
    throw new Error(custom ? T('Wrong password, or other encryption settings.') : T('Wrong password, or not an SQLite database.'));
  }

  /** bytes: a plain database whose pages keep `reserve` free bytes (see Database.withReserve). */
  async function encrypt(bytes, password, options = { version: 4 }) {
    const v = settings(options), { header = 0 } = v, pageSize = (bytes[16] << 8 | bytes[17]) === 1 ? 65536 : bytes[16] << 8 | bytes[17];
    if (bytes[20] < v.reserve) throw new Error(T('The database pages have no room for encryption.'));
    const salt = saltIn(password, header) || crypto.getRandomValues(new Uint8Array(16)), k = await keys(password, salt, v), end = pageSize - v.reserve;
    const out = new Uint8Array(bytes.length);
    for (let n = 1, at = 0; at < bytes.length; n++, at += pageSize) {
      const start = n === 1 ? header || 16 : 0, page = out.subarray(at, at + pageSize), iv = crypto.getRandomValues(new Uint8Array(16));
      const data = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, k.aes, bytes.slice(at + start, at + end)));
      page.set(data.subarray(0, end - start), start);
      page.set(iv, end);
      page.set(new Uint8Array(await subtle().sign('HMAC', k.mac, signed(page, start, end, n))), end + 16);
    }
    out.set(header ? bytes.subarray(0, header) : salt);
    return out;
  }

  return { VERSIONS, settings, isPlain, decrypt, encrypt };
})();
if (typeof module !== 'undefined') module.exports = Cipher;

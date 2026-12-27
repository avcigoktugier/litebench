/* cipher.js - reads and writes SQLCipher files with the browser's own cryptography (WebCrypto). No DOM.
   Every page is encrypted with AES-256-CBC and signed. The end of each page holds its IV and its signature.
   Format: https://www.zetetic.net/sqlcipher/design/ */
const Cipher = (() => {
  const VERSIONS = {
    4: { hash: 'SHA-512', iterations: 256000, mac: 64, reserve: 80, pageSize: 4096 },
    3: { hash: 'SHA-1', iterations: 64000, mac: 20, reserve: 48, pageSize: 1024 }
  };
  const subtle = () => {
    if (!globalThis.crypto?.subtle) throw new Error('This browser offers no encryption for this page.');
    return crypto.subtle;
  };
  const MAGIC = new TextEncoder().encode('SQLite format 3\0');
  const isPlain = bytes => bytes.length === 0 || MAGIC.every((b, i) => bytes[i] === b);

  async function keys(password, salt, { hash, iterations }) {
    const derive = async (secret, s, n) => new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash, salt: s, iterations: n },
      await subtle().importKey('raw', secret, 'PBKDF2', false, ['deriveBits']), 256));
    const raw = password.match(/^x'([0-9a-f]{64})'$/i);          // a ready-made key instead of a password
    const key = raw ? Uint8Array.from(raw[1].match(/../g), h => parseInt(h, 16)) : await derive(new TextEncoder().encode(password), salt, iterations);
    const macKey = await derive(key, salt.map(b => b ^ 0x3a), 2);
    return {
      aes: await subtle().importKey('raw', key, 'AES-CBC', false, ['encrypt', 'decrypt']),
      mac: await subtle().importKey('raw', macKey, { name: 'HMAC', hash }, false, ['sign', 'verify'])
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

  /** Returns {bytes, options}. Finds the version and page size by checking the signature of page 1. */
  async function decrypt(file, password) {
    const salt = file.slice(0, 16);
    for (const version of [4, 3]) {
      const v = VERSIONS[version], k = await keys(password, salt, v);
      for (const pageSize of [v.pageSize, 4096, 1024, 2048, 8192, 16384, 32768, 65536, 512]) {
        if (file.length % pageSize || file.length < pageSize) continue;
        const end = pageSize - v.reserve;
        const good = (page, n) => subtle().verify('HMAC', k.mac, page.subarray(end + 16, end + 16 + v.mac), signed(page, n === 1 ? 16 : 0, end, n));
        if (!await good(file.subarray(0, pageSize), 1)) continue;
        const out = new Uint8Array(file.length);
        for (let n = 1, at = 0; at < file.length; n++, at += pageSize) {
          const page = file.subarray(at, at + pageSize), start = n === 1 ? 16 : 0;
          if (!await good(page, n)) throw new Error(`Page ${n} of the encrypted file is damaged.`);
          out.set(await decryptBlocks(k.aes, page.slice(end, end + 16), page.slice(start, end)), at + start);
        }
        out.set(MAGIC);
        return { bytes: out, options: { version, pageSize, reserve: v.reserve } };
      }
    }
    throw new Error('Wrong password, or not an SQLite database.');
  }

  /** bytes: a plain database whose pages keep `reserve` free bytes (see Database.withReserve). */
  async function encrypt(bytes, password, { version = 4 } = {}) {
    const v = VERSIONS[version], pageSize = (bytes[16] << 8 | bytes[17]) === 1 ? 65536 : bytes[16] << 8 | bytes[17];
    if (bytes[20] < v.reserve) throw new Error('The database pages have no room for encryption.');
    const salt = crypto.getRandomValues(new Uint8Array(16)), k = await keys(password, salt, v), end = pageSize - v.reserve;
    const out = new Uint8Array(bytes.length);
    for (let n = 1, at = 0; at < bytes.length; n++, at += pageSize) {
      const start = n === 1 ? 16 : 0, page = out.subarray(at, at + pageSize), iv = crypto.getRandomValues(new Uint8Array(16));
      const data = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, k.aes, bytes.slice(at + start, at + end)));
      page.set(data.subarray(0, end - start), start);
      page.set(iv, end);
      page.set(new Uint8Array(await subtle().sign('HMAC', k.mac, signed(page, start, end, n))), end + 16);
    }
    out.set(salt);
    return out;
  }

  return { VERSIONS, isPlain, decrypt, encrypt };
})();
if (typeof module !== 'undefined') module.exports = Cipher;

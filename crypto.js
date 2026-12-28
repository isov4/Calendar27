// Client-side AES-GCM 256 + PBKDF2 encryption for JSON & binary photos
const CryptoBox = (() => {
  const MAGIC = new Uint8Array([0x44, 0x5A, 0x32, 0x37]); // "DZ27"
  const ITERATIONS = 150000;

  async function deriveKey(password, salt) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptBytes(plainBuffer, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBuffer)
    );
    const out = new Uint8Array(MAGIC.length + salt.length + iv.length + cipher.length);
    let offset = 0;
    out.set(MAGIC, offset); offset += MAGIC.length;
    out.set(salt, offset); offset += salt.length;
    out.set(iv, offset); offset += iv.length;
    out.set(cipher, offset);
    return out.buffer;
  }

  async function decryptBytes(encBuffer, password) {
    const data = new Uint8Array(encBuffer);
    if (data.length < 33) throw new Error('Uszkodzony plik zaszyfrowany');
    for (let i = 0; i < MAGIC.length; i++) {
      if (data[i] !== MAGIC[i]) throw new Error('Nieznany format pliku');
    }
    const salt = data.slice(4, 20);
    const iv = data.slice(20, 32);
    const cipher = data.slice(32);
    const key = await deriveKey(password, salt);
    try {
      return await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    } catch {
      throw new Error('Nieprawidłowe hasło szyfrowania');
    }
  }

  async function encryptJSON(obj, password) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    return encryptBytes(bytes.buffer, password);
  }

  async function decryptJSON(encBuffer, password) {
    const plain = await decryptBytes(encBuffer, password);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  return { encryptBytes, decryptBytes, encryptJSON, decryptJSON };
})();

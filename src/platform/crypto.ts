import { gcm } from '@noble/ciphers/aes.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const ARCHIVE_MAGIC = 'BABY_TRACKER_HOUSEHOLD_ARCHIVE';
export const ARCHIVE_ENVELOPE_VERSION = 1;
const PBKDF2_ITERATIONS = 60_000;
const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const KEY_LENGTH = 32;

export class ArchiveDecryptionError extends Error {
  readonly code: 'INVALID_FORMAT' | 'INVALID_PASSPHRASE_OR_CORRUPT';

  constructor(code: 'INVALID_FORMAT' | 'INVALID_PASSPHRASE_OR_CORRUPT', message: string) {
    super(message);
    this.name = 'ArchiveDecryptionError';
    this.code = code;
  }
}

export interface EncryptedArchiveEnvelope {
  magic: typeof ARCHIVE_MAGIC;
  envelopeVersion: number;
  kdf: 'pbkdf2-sha256';
  iterations: number;
  salt: string;
  cipher: 'aes-256-gcm';
  nonce: string;
  ciphertext: string;
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  // Fallback for React Native environments without global crypto.getRandomValues
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const expoCrypto = require('expo-crypto') as { getRandomBytes: (n: number) => Uint8Array };
  return expoCrypto.getRandomBytes(length);
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triplet >> 18) & 0x3f];
    out += BASE64_CHARS[(triplet >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triplet & 0x3f] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (clean.length % 4 !== 0) {
    throw new ArchiveDecryptionError('INVALID_FORMAT', 'Codificação inválida no arquivo de backup.');
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const outLen = (clean.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[i]);
    const c1 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 3]);

    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new ArchiveDecryptionError('INVALID_FORMAT', 'O arquivo de backup contém dados corrompidos.');
    }

    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < outLen) out[outIdx++] = (triplet >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triplet >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triplet & 0xff;
  }
  return out;
}

export async function encryptArchiveJson(
  plaintextJson: string,
  passphrase: string,
): Promise<string> {
  if (!passphrase) {
    throw new Error('Digite uma senha para criptografar o backup.');
  }
  const encoder = new TextEncoder();
  const salt = getRandomBytes(SALT_LENGTH);
  const nonce = getRandomBytes(NONCE_LENGTH);

  const key = await pbkdf2Async(sha256, encoder.encode(passphrase), salt, {
    c: PBKDF2_ITERATIONS,
    dkLen: KEY_LENGTH,
  });

  const cipher = gcm(key, nonce);
  const ciphertext = cipher.encrypt(encoder.encode(plaintextJson));

  const envelope: EncryptedArchiveEnvelope = {
    magic: ARCHIVE_MAGIC,
    envelopeVersion: ARCHIVE_ENVELOPE_VERSION,
    kdf: 'pbkdf2-sha256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    cipher: 'aes-256-gcm',
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
  };

  return JSON.stringify(envelope);
}

export async function decryptArchiveJson(
  encryptedJson: string,
  passphrase: string,
): Promise<string> {
  let parsed: Partial<EncryptedArchiveEnvelope>;
  try {
    parsed = JSON.parse(encryptedJson) as Partial<EncryptedArchiveEnvelope>;
  } catch {
    throw new ArchiveDecryptionError('INVALID_FORMAT', 'O arquivo selecionado não é um backup válido.');
  }

  if (
    !parsed ||
    parsed.magic !== ARCHIVE_MAGIC ||
    parsed.envelopeVersion !== ARCHIVE_ENVELOPE_VERSION ||
    parsed.kdf !== 'pbkdf2-sha256' ||
    parsed.cipher !== 'aes-256-gcm' ||
    typeof parsed.iterations !== 'number' ||
    !Number.isSafeInteger(parsed.iterations) ||
    parsed.iterations < 10_000 ||
    parsed.iterations > 1_000_000 ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  ) {
    throw new ArchiveDecryptionError('INVALID_FORMAT', 'Formato de backup desconhecido.');
  }

  const salt = base64ToBytes(parsed.salt);
  const nonce = base64ToBytes(parsed.nonce);
  const ciphertext = base64ToBytes(parsed.ciphertext);
  if (salt.length !== SALT_LENGTH || nonce.length !== NONCE_LENGTH || ciphertext.length < 16) {
    throw new ArchiveDecryptionError('INVALID_FORMAT', 'O tamanho dos dados do backup é inválido.');
  }

  const encoder = new TextEncoder();
  const key = await pbkdf2Async(sha256, encoder.encode(passphrase), salt, {
    c: parsed.iterations,
    dkLen: KEY_LENGTH,
  });

  try {
    const cipher = gcm(key, nonce);
    const plaintextBytes = cipher.decrypt(ciphertext);
    return new TextDecoder().decode(plaintextBytes);
  } catch {
    throw new ArchiveDecryptionError(
      'INVALID_PASSPHRASE_OR_CORRUPT',
      'Senha incorreta ou arquivo de backup danificado.',
    );
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDefaultDataDir } from '../data/repository';
import { isProductionEnvironment } from '../middleware/auth';
import { AIProviderError } from './providers/errors';

export const CURRENT_ENCRYPTION_KEY_VERSION = 'v1';

export interface EncryptedSecretPayload {
  alg: 'aes-256-gcm';
  keyVersion?: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

function providersDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDefaultDataDir(env), 'ai-providers');
}

/**
 * Resolves the 32-byte AES-256-GCM encryption master key.
 * - In production, the master key MUST come from environment configuration
 *   (e.g. AI_CREDENTIALS_SECRET injected via Secrets Manager / container env).
 *   Local keyring files are strictly forbidden in production and master keys
 *   are NEVER stored in PostgreSQL.
 * - In non-production dev/test, falls back to a local 0600 `.keyring` file.
 */
export function resolveEncryptionKey(
  env: NodeJS.ProcessEnv = process.env
): Buffer {
  const configuredSecret =
    env.AI_CREDENTIALS_SECRET?.trim() ||
    env.SKILLFORGE_ENCRYPTION_KEY?.trim();
  if (configuredSecret) {
    return crypto.createHash('sha256').update(configuredSecret).digest();
  }

  if (isProductionEnvironment(env)) {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'Server encryption secret (AI_CREDENTIALS_SECRET) must be configured in production before storing or decrypting user API keys.',
    });
  }

  const dir = providersDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const keyringPath = path.join(dir, '.keyring');
  if (fs.existsSync(keyringPath)) {
    const rawHex = fs.readFileSync(keyringPath, 'utf-8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(rawHex)) {
      return Buffer.from(rawHex, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyringPath, generated.toString('hex'), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  return generated;
}

export function isValidEncryptedSecretPayload(
  value: unknown
): value is EncryptedSecretPayload {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.alg === 'aes-256-gcm' &&
    typeof v.iv === 'string' &&
    v.iv.length > 0 &&
    typeof v.tag === 'string' &&
    v.tag.length > 0 &&
    typeof v.ciphertext === 'string' &&
    v.ciphertext.length > 0
  );
}

export function encryptApiKey(
  plainKey: string,
  env: NodeJS.ProcessEnv = process.env
): EncryptedSecretPayload {
  const key = resolveEncryptionKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plainKey, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const keyVersion =
    env.AI_CREDENTIALS_KEY_VERSION?.trim() || CURRENT_ENCRYPTION_KEY_VERSION;
  return {
    alg: 'aes-256-gcm',
    keyVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

/**
 * Decrypts an AES-256-GCM secret payload without ever exposing plaintext,
 * ciphertext, IV, tag, or master secret in thrown error messages.
 */
export function decryptApiKey(
  payload: EncryptedSecretPayload,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!isValidEncryptedSecretPayload(payload)) {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'Stored AI provider credential payload is malformed or corrupted. Re-save your API key in Settings > AI Providers.',
    });
  }
  const key = resolveEncryptionKey(env);
  try {
    const iv = Buffer.from(payload.iv, 'base64');
    const tag = Buffer.from(payload.tag, 'base64');
    const ciphertext = Buffer.from(payload.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      'utf8'
    );
  } catch {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'Failed to decrypt stored AI provider API key. Verify AI_CREDENTIALS_SECRET matches the key used to encrypt it or re-save your API key in Settings > AI Providers.',
    });
  }
}

export function maskApiKeyFingerprint(rawKey?: string): string {
  const trimmed = (rawKey ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

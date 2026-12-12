import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { getEnvironment } from '@/lib/environment';
import { BadRequestError } from '@/lib/errors/bad-request-error';
import { pagesTreeCursorSchema, type PagesTreeCursor } from '@/types/api';

async function cursorKey() {
  const { BETTER_AUTH_SECRET } = await getEnvironment();
  return createHmac('sha256', BETTER_AUTH_SECRET).update('page-tree-cursor:v1').digest();
}

export async function encodePageTreeCursor(cursor: PagesTreeCursor, context: string, confidential: boolean) {
  const payload = JSON.stringify(cursor);
  if (!confidential) return Buffer.from(payload).toString('base64url');

  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await cursorKey(), nonce);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url')}`;
}

export async function decodePageTreeCursor(raw: string, context: string): Promise<PagesTreeCursor> {
  try {
    let payload: string;
    if (raw.startsWith('v1.')) {
      const encrypted = Buffer.from(raw.slice(3), 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', await cursorKey(), encrypted.subarray(0, 12));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      payload = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8');
    } else {
      payload = Buffer.from(raw, 'base64url').toString('utf8');
    }
    return pagesTreeCursorSchema.parse(JSON.parse(payload));
  } catch {
    throw new BadRequestError('Invalid cursor');
  }
}

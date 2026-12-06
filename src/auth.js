import { createHmac, randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const cookie = '__Host-ypm-session';
const maxAge = 60 * 60 * 24 * 365;

export function makeCredential(key) {
  const salt = randomBytes(16).toString('hex');
  return {
    salt,
    hash: scryptSync(key, salt, 32).toString('hex'),
    signingKey: randomBytes(32).toString('hex'),
  };
}

export function createAuth(readCredential) {
  function sign(value, credential) {
    return createHmac('sha256', Buffer.from(credential.signingKey, 'hex')).update(value).digest();
  }

  return {
    async login(key) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 256) return null;
      const credential = readCredential();
      const hash = await scrypt(key, credential.salt, 32);
      if (!timingSafeEqual(hash, Buffer.from(credential.hash, 'hex'))) return null;
      if (credential.signingKey !== readCredential().signingKey) return null;
      const value = randomBytes(24).toString('hex') + '.' + (Math.floor(Date.now() / 1000) + maxAge);
      return cookie + '=' + value + '.' + sign(value, credential).toString('hex')
        + '; Path=/; Max-Age=' + maxAge + '; Secure; HttpOnly; SameSite=Strict';
    },
    authorized(header = '') {
      const token = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(cookie + '='));
      const match = token?.slice(cookie.length + 1).match(/^([a-f0-9]{48}\.[0-9]{1,12})\.([a-f0-9]{64})$/);
      if (!match || Number(match[1].split('.')[1]) <= Date.now() / 1000) return false;
      try {
        return timingSafeEqual(Buffer.from(match[2], 'hex'), sign(match[1], readCredential()));
      } catch {
        return false;
      }
    },
  };
}

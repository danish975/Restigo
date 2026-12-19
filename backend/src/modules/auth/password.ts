import argon2 from 'argon2';
import bcrypt from 'bcryptjs';

// Argon2id parameters (OWASP baseline: 19 MiB memory, 2 iterations, 1 lane) — plan §11.1
const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

const isArgon2Hash = (hash: string) => hash.startsWith('$argon2');

export const hashPassword = (password: string): Promise<string> => argon2.hash(password, ARGON2_OPTIONS);

/** Verifies Argon2id hashes, and legacy bcrypt hashes so older accounts can still log in. */
export const verifyPassword = async (hash: string | null | undefined, password: string): Promise<boolean> => {
  if (!hash) return false;
  if (isArgon2Hash(hash)) return argon2.verify(hash, password);
  return bcrypt.compare(password, hash);
};

/** True when the hash should be upgraded (legacy bcrypt or outdated Argon2 parameters). */
export const needsRehash = (hash: string | null | undefined): boolean =>
  !!hash && (!isArgon2Hash(hash) || argon2.needsRehash(hash, ARGON2_OPTIONS));

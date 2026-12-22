// R-11a: reading a login during a planned change of JWT_SECRET (the rule: core loginkeys.ts). Signing never comes here:
// `signAsync` everywhere uses config.jwtSecret, the new key.
import type { JwtService } from '@nestjs/jwt';
import { loginKeysAt } from '@pilotix/core';
import { config } from './config';

/** The keys that may read now, for one kind of token (`:pick`, `:platform`, `:mcp`…; '' = a shop's session). */
export const readKeys = (kind = ''): [string, ...string[]] => loginKeysAt(config.jwtSecret, config.oldLoginKey.key, Date.now()).map((k) => `${k}${kind}`) as [string, ...string[]];

/** What a token says, read with the current key, else with the old one before its end. Throws like `verifyAsync`. */
export async function readLogin<T extends object>(jwt: Pick<JwtService, 'verifyAsync'>, token: string, kind = ''): Promise<T> {
  const [current, ...old] = readKeys(kind);
  try {
    return await jwt.verifyAsync<T>(token, { secret: current });
  } catch (e) {
    for (const secret of old) {
      try {
        return await jwt.verifyAsync<T>(token, { secret });
      } catch {
        // not the old key's either: the first answer stands
      }
    }
    throw e;
  }
}

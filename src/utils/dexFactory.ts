import { DEX } from '../interfaces/DEX';
import { PairInfo } from '../models/PairInfo';
import { RateLimiter } from './rateLimiter';

export function createDEX(
  name: string,
  fetchFunction: () => Promise<PairInfo[]>,
  rateLimiter: RateLimiter
): DEX {
  return {
    name,
    getPairs: async () => {
      await rateLimiter.waitForToken();
      const pairs = await fetchFunction();
      return pairs.map(pair => ({ ...pair, dex: name }));
    }
  };
}
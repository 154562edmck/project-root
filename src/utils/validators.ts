import { PairInfo } from '../models/PairInfo';

export function validatePairInfo(data: any): data is PairInfo {
  return (
    typeof data === 'object' &&
    typeof data.id === 'string' &&
    typeof data.dex === 'string' &&
    typeof data.type === 'string' &&
    typeof data.tokenA === 'object' &&
    typeof data.tokenA.symbol === 'string' &&
    typeof data.tokenA.address === 'string' &&
    typeof data.tokenB === 'object' &&
    typeof data.tokenB.symbol === 'string' &&
    typeof data.tokenB.address === 'string' &&
    typeof data.poolAddress === 'string' &&
    typeof data.price === 'number' &&
    typeof data.liquidity === 'number' &&
    typeof data.volume24h === 'number' &&
    typeof data.fee24h === 'number' &&
    data.lastUpdated instanceof Date
  );
}

export function validateRaydiumApiResponse(data: any): boolean {
  return typeof data === 'object' && data !== null && Array.isArray(data.data?.data);
}

export function validateOrcaApiResponse(data: any): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    Array.isArray(data.whirlpools) &&
    data.whirlpools.every(
      (pool: any) =>
        typeof pool === 'object' &&
        pool !== null &&
        typeof pool.address === 'string' &&
        typeof pool.tokenA === 'object' &&
        typeof pool.tokenB === 'object'
    )
  );
}

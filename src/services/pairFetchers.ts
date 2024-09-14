import axios from 'axios';
import { PairInfo } from '../models/PairInfo';
import { config } from '../config/config';
import { retry } from '../utils/retry';
import logger from '../utils/logger';
import {
  validatePairInfo,
  validateRaydiumApiResponse,
  validateOrcaApiResponse,
} from '../utils/validators';
import { RateLimiter } from '../utils/rateLimiter';

// 创建 Raydium 和 Orca 的限流器
const raydiumLimiter = new RateLimiter(
  config.raydiumRateLimit.maxTokens,
  config.raydiumRateLimit.refillRate
);

const orcaLimiter = new RateLimiter(
  config.orcaRateLimit.maxTokens,
  config.orcaRateLimit.refillRate
);

// 获取 Raydium 单页数据的函数
async function fetchRaydiumPage(page: number, pageSize: number): Promise<any> {
  await raydiumLimiter.waitForToken(); // 等待可用的令牌
  return retry(async () => {
    logger.debug(`正在获取 Raydium 第 ${page} 页，每页 ${pageSize} 条数据`);
    const response = await axios.get(config.raydiumApiUrl, {
      params: {
        poolType: 'all',
        poolSortField: 'liquidity',
        sortType: 'desc',
        pageSize: pageSize,
        page: page,
      },
    });
    if (!validateRaydiumApiResponse(response.data)) {
      throw new Error('Raydium API 响应结构无效');
    }
    return response.data;
  });
}

// 获取所有 Raydium 交易对数据的函数
export async function getRaydiumPairs(): Promise<PairInfo[]> {
  const pageSize = 1000;
  let page = 1;
  const maxPages = 100;
  let allPairs: PairInfo[] = [];
  const seenIds = new Set<string>();

  try {
    while (page <= maxPages) {
      logger.info(`正在获取 Raydium 交易对数据，第 ${page} 页...`);
      const data = await fetchRaydiumPage(page, pageSize);

      if (data && data.data && Array.isArray(data.data.data)) {
        const newPairs = data.data.data
          .map(
            (pool: any): PairInfo => ({
              id: pool.id,
              dex: 'Raydium',
              type: pool.type,
              tokenA: {
                symbol: pool.mintA.symbol,
                address: pool.mintA.address,
              },
              tokenB: {
                symbol: pool.mintB.symbol,
                address: pool.mintB.address,
              },
              poolAddress: pool.id,
              price: pool.price,
              liquidity: pool.tvl,
              volume24h: pool.day.volume,
              fee24h: pool.day.volumeFee,
              lastUpdated: new Date(),
              lpFeeRate: pool.feeRate,
              apr24h: pool.day.apr,
            })
          )
          .filter(
            (pair: PairInfo) =>
              validatePairInfo(pair) &&
              pair.liquidity >= config.liquidityThreshold &&
              !seenIds.has(pair.id)
          );

        newPairs.forEach((pair: PairInfo) => seenIds.add(pair.id));
        allPairs = allPairs.concat(newPairs);

        logger.debug(`从第 ${page} 页获取了 ${newPairs.length} 个新的 Raydium 交易对`);

        if (newPairs.length === 0 || newPairs.length < pageSize) {
          logger.info(`在第 ${page} 页到达了 Raydium 数据的末尾`);
          break;
        }

        page++;
      } else {
        logger.warn(`从 Raydium API 获取的第 ${page} 页数据结构无效`);
        break;
      }
    }

    return allPairs;
  } catch (error) {
    logger.error('获取 Raydium 交易对时出错:', error);
    return allPairs;
  }
}

// 获取所有 Orca 交易对数据的函数
export async function getOrcaPairs(): Promise<PairInfo[]> {
  try {
    logger.info('正在获取 Orca 交易对...');
    await orcaLimiter.waitForToken();
    const response = await retry(() => axios.get(config.orcaApiUrl));

    if (!validateOrcaApiResponse(response.data)) {
      throw new Error('Orca API 响应结构无效');
    }

    const whirlpools: any[] = response.data.whirlpools;

    const pairs = whirlpools
      .filter((pool) => pool.tvl > 0)
      .map((pool): PairInfo | null => {
        try {
          // 添加额外的数据验证
          if (
            !pool.address ||
            !pool.tokenA ||
            !pool.tokenB ||
            !pool.tvl ||
            pool.price === undefined
          ) {
            logger.warn(`Orca 交易对数据不完整: ${JSON.stringify(pool)}`);
            return null;
          }

          return {
            id: pool.address,
            dex: 'Orca',
            type: 'Whirlpool',
            tokenA: {
              symbol: pool.tokenA.symbol || 'Unknown',
              address: pool.tokenA.mint || 'Unknown',
            },
            tokenB: {
              symbol: pool.tokenB.symbol || 'Unknown',
              address: pool.tokenB.mint || 'Unknown',
            },
            poolAddress: pool.address,
            price: pool.price,
            liquidity: pool.tvl,
            volume24h: pool.volume?.day || 0, // 使用可选链操作符
            fee24h: (pool.volume?.day || 0) * ((pool.lpFeeRate || 0) + (pool.protocolFeeRate || 0)),
            lastUpdated: new Date(),
            tickSpacing: pool.tickSpacing || 0,
            lpFeeRate: pool.lpFeeRate || 0,
            protocolFeeRate: pool.protocolFeeRate || 0,
            apr24h: pool.feeApr?.day || 0, // 使用可选链操作符
          };
        } catch (error) {
          logger.error(`处理 Orca 交易对时出错: ${error}`);
          return null;
        }
      })
      .filter(
        (pair): pair is PairInfo =>
          pair !== null && validatePairInfo(pair) && pair.liquidity >= config.liquidityThreshold
      );

    logger.info(`获取到 ${pairs.length} 个 Orca 交易对`);
    return pairs;
  } catch (error) {
    logger.error('获取 Orca 交易对时出错:', error);
    return [];
  }
}

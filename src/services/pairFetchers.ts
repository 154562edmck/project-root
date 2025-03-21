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
import { createDEX } from '../utils/dexFactory';
import { DEX } from '../interfaces/DEX';

// 创建 Raydium 和 Orca 的限流器
const raydiumLimiter = new RateLimiter(
  config.raydiumRateLimit.maxTokens,
  config.raydiumRateLimit.refillRate
);

const orcaLimiter = new RateLimiter(
  config.orcaRateLimit.maxTokens,
  config.orcaRateLimit.refillRate
);

// Raydium 获取函数
async function fetchRaydiumPairs(): Promise<PairInfo[]> {
  const pageSize = 1000;
  let page = 1;
  const maxPages = 100;
  let allPairs: PairInfo[] = [];
  const seenIds = new Set<string>();

  while (page <= maxPages) {
    logger.info(`正在获取 Raydium 交易对数据，第 ${page} 页...`);
    const data = await fetchRaydiumPage(page, pageSize);

    if (data && data.data && Array.isArray(data.data.data)) {
      const newPairs = data.data.data
        .map((pool: any): PairInfo => ({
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
        }))
        .filter(
          (pair: PairInfo) =>
            validatePairInfo(pair) &&
            pair.liquidity >= config.liquidityThreshold &&
            !seenIds.has(pair.id)
        );

      newPairs.forEach((pair: PairInfo) => seenIds.add(pair.id));
      allPairs = allPairs.concat(newPairs);

      if (newPairs.length === 0 || newPairs.length < pageSize) {
        break;
      }

      page++;
    } else {
      logger.warn(`从 Raydium API 获取的第 ${page} 页数据结构无效`);
      break;
    }
  }

  return allPairs;
}

// Orca 获取函数
async function fetchOrcaPairs(): Promise<PairInfo[]> {
  let allPairs: PairInfo[] = [];
  let cursor: string | null = null;
  let page = 1;
  const maxPages = 20; // 设置最大页数限制
  const seenPoolAddresses = new Set<string>();
  
  logger.info('开始获取 Orca 交易对数据...');

  while (page <= maxPages) {
    try {
      // 构建 API URL，添加分页参数
      let url = config.orcaApiUrl;
      const params = new URLSearchParams();
      if (cursor) {
        params.append('cursor', cursor);
      }
      params.append('size', '1000'); // 尝试每页获取1000条数据
      
      // 添加参数到URL
      if (params.toString()) {
        url += `?${params.toString()}`;
      }
      
      logger.info(`获取 Orca 交易对数据，第 ${page} 页，请求大小: 1000...`);
      const response = await retry(() => axios.get(url));
      
      // 验证响应格式
      if (!validateOrcaApiResponse(response.data)) {
        logger.warn('Orca API 响应格式无效');
        break;
      }
      
      const pools = response.data.data;
      if (pools.length === 0) {
        logger.info('Orca API 返回空数据，分页结束');
        break;
      }
      
      logger.info(`Orca API 第 ${page} 页返回了 ${pools.length} 个池子，请求大小为1000`);
      
      // 统计实际有效的池子数量
      let validPoolCount = 0;
      let duplicateCount = 0;
      
      // 转换数据为 PairInfo 格式
      const newPairs = pools
        .filter((pool: any) => {
          // 过滤已处理的池子
          if (!pool.address) return false;
          if (seenPoolAddresses.has(pool.address)) {
            duplicateCount++;
            return false;
          }
          seenPoolAddresses.add(pool.address);
          validPoolCount++;
          return true;
        })
        .map((pool: any) => {
          try {
            // 提取代币信息
            const tokenA = pool.tokenA || {};
            const tokenB = pool.tokenB || {};
            
            // 提取价格和交易统计
            const stats = pool.stats && pool.stats['24h'] ? pool.stats['24h'] : {};
            
            return {
              id: pool.address,
              dex: 'Orca',
              type: 'Whirlpool',
              tokenA: {
                symbol: tokenA.symbol || 'Unknown',
                address: tokenA.address || tokenA.mint || '',
              },
              tokenB: {
                symbol: tokenB.symbol || 'Unknown',
                address: tokenB.address || tokenB.mint || '',
              },
              poolAddress: pool.address,
              price: parseFloat(pool.price) || 0,
              liquidity: parseFloat(pool.liquidity) || 0,
              volume24h: parseFloat(stats.volume) || 0,
              fee24h: parseFloat(stats.fees) || 0,
              lastUpdated: new Date(),
              tickSpacing: pool.tickSpacing || 0,
              lpFeeRate: (pool.feeRate || 0) / 1_000_000, // 转换为小数
              protocolFeeRate: (pool.protocolFeeRate || 0) / 1_000_000,
              apr24h: 0, // 可根据需要计算
            };
          } catch (error) {
            logger.error(`处理 Orca 池子数据出错: ${error}`);
            return null;
          }
        })
        .filter((pair: any): pair is PairInfo => 
          pair !== null && 
          validatePairInfo(pair) && 
          pair.liquidity >= config.liquidityThreshold
        );
      
      allPairs = allPairs.concat(newPairs);
      logger.info(`第 ${page} 页获取了 ${newPairs.length} 个有效 Orca 交易对，已去重。有效池子: ${validPoolCount}，重复池子: ${duplicateCount}`);
      
      // 如果已经获取了足够多的交易对，可以提前结束
      if (allPairs.length >= 1000) {
        logger.info(`已获取${allPairs.length}个交易对，达到目标数量，停止请求`);
        break;
      }
      
      // 如果这一页没有新的有效池子，考虑提前结束
      if (validPoolCount === 0) {
        logger.info('当前页面没有新的有效池子，提前结束分页');
        break;
      }
      
      // 检查是否有下一页
      cursor = response.data.meta?.cursor?.next;
      if (!cursor) {
        logger.info('Orca API 分页结束，没有下一页');
        break;
      }
      
      page++;
    } catch (error) {
      logger.error(`获取 Orca 第 ${page} 页数据出错: ${error}`);
      break;
    }
  }

  logger.info(`总共获取了 ${allPairs.length} 个 Orca 交易对`);
  return allPairs;
}

// 创建 DEX 对象
export const raydiumDEX: DEX = createDEX('Raydium', fetchRaydiumPairs, raydiumLimiter);
export const orcaDEX: DEX = createDEX('Orca', fetchOrcaPairs, orcaLimiter);

// 保留原有的函数以保持向后兼容性
export async function getRaydiumPairs(): Promise<PairInfo[]> {
  return raydiumDEX.getPairs();
}

export async function getOrcaPairs(): Promise<PairInfo[]> {
  return orcaDEX.getPairs();
}

// 辅助函数
async function fetchRaydiumPage(page: number, pageSize: number): Promise<any> {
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
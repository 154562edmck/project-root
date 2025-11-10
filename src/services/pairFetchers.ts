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
  let allPairs: PairInfo[] = [];
  let page = 1;
  const maxPages = 100; // 最大页数限制
  const seenPoolAddresses = new Set<string>();
  
  logger.info('开始获取 Raydium 交易对数据...');
  
  while (page <= maxPages) {
    try {
      logger.info(`正在获取 Raydium 交易对数据，第 ${page} 页...`);
      
      // 使用速率限制器控制请求频率
      await raydiumLimiter.waitForToken();
      
      // 构建API请求参数
      const params = new URLSearchParams({
        poolType: "all",
        poolSortField: "volume24h",
        sortType: "desc",
        pageSize: "1000",
        page: page + "",
      });

      // API请求URL
      const url = `https://api-v3.raydium.io/pools/info/list?${params.toString()}`;
      
      // 发送API请求，按流动性降序排序
      const response = await retry(() => axios.get(url));
      
      if (!validateRaydiumApiResponse(response.data)) {
        logger.warn('Raydium API 响应格式无效');
        break;
      }
      
      const pools = response.data.data.data;
      if (!pools || pools.length === 0) {
        logger.info('Raydium API 返回空数据，分页结束');
        break;
      }
      
      logger.info(`Raydium API 第 ${page} 页返回了 ${pools.length} 个池子，请求大小为1000`);
      
      // 检查该页最后一个池子的流动性，如果低于阈值则可以停止后续请求
      if (pools.length > 0) {
        // 删除流动性检查，因为现在API是按交易量排序的
        
        // 检查最后一个池子的24小时交易量，如果低于阈值则停止请求
        const lastPool = pools[pools.length - 1];
        const lastPoolVolume = parseFloat(lastPool.day?.volume || '0');
        logger.info(`Raydium 第 ${page} 页最后一个池子24小时交易量: ${lastPoolVolume}`);
        
        // 使用环境变量中的MIN_VOLUME而非硬编码值
        const volumeThreshold = parseInt(process.env.MIN_VOLUME || '1000', 10);
        if (lastPoolVolume < volumeThreshold) { // 使用环境变量定义的交易量阈值
          logger.info(`Raydium 第 ${page} 页最后一个池子24小时交易量(${lastPoolVolume})低于阈值(${volumeThreshold})，后续页面可以停止请求`);
          // 仍然处理当前页面，但后续页面不再获取
          page = maxPages;
        }
      }
      
      // 检查分页信息并记录日志
      const paginationInfo = response.data.data.pagination;
      if (paginationInfo) {
        logger.info(`Raydium 分页信息: 当前页 ${paginationInfo.currentPage}，总页数 ${paginationInfo.totalPages}，总记录数 ${paginationInfo.totalItems || '未知'}`);
      }
      
      let validPoolCount = 0;
      let duplicateCount = 0;
      
      const newPairs = pools
        .filter((pool: any) => {
          if (!pool.id) return false;
          if (seenPoolAddresses.has(pool.id)) {
            duplicateCount++;
            return false;
          }
          seenPoolAddresses.add(pool.id);
          validPoolCount++;
          return true;
        })
        .map((pool: any) => convertRaydiumPoolData(pool))
        .filter((pair: any): pair is PairInfo => 
          pair !== null && 
          validatePairInfo(pair)
        );
      
      allPairs = allPairs.concat(newPairs);
      logger.info(`第 ${page} 页获取了 ${newPairs.length} 个有效 Raydium 交易对，已去重。有效池子: ${validPoolCount}，重复池子: ${duplicateCount}`);
      
      // 基于有效池子比例判断是否到达最后一页
      const validPoolRatio = newPairs.length / 1000; // 请求大小为1000
      logger.info(`Raydium 第 ${page} 页有效池子比例: ${(validPoolRatio * 100).toFixed(2)}%`);
      
      // 使用环境变量中的配置，默认为10%
      const validPoolRatioThreshold = parseFloat(process.env.VALID_POOL_RATIO_THRESHOLD || '0.1');
      if (validPoolRatio < validPoolRatioThreshold) { // 有效池子比例小于阈值
        logger.info(`Raydium 当前页有效池子比例低于${validPoolRatioThreshold * 100}%，可能已到达最后一页，停止请求`);
        break;
      }
      
      // 继续下一页
      page++;
      
    } catch (error) {
      logger.error(`获取 Raydium 第 ${page} 页数据出错: ${error}`);
      break;
    }
  }
  
  logger.info(`获取到 ${allPairs.length} 个 Raydium 交易对`);
  return allPairs;
}

// Orca 获取函数
async function fetchOrcaPairs(): Promise<PairInfo[]> {
  let allPairs: PairInfo[] = [];
  let cursor: string | null = null;
  let page = 1;
  const maxPages = 100; // 设置更大的最大页数限制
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
            
            // 使用tvlUsdc作为流动性指标，而非虚拟流动性
            const liquidityValue = parseFloat(pool.tvlUsdc) || 0; 
            
            return {
              id: pool.address,
              dex: 'Orca',
              type: 'whirlpool', // 所有Orca池子都是whirlpool协议
              protocolId: 'whirlpoolprogramID', // Orca数据中不含programId，使用固定值标识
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
              liquidity: liquidityValue,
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
          validatePairInfo(pair)
        );
      
      allPairs = allPairs.concat(newPairs);
      logger.info(`第 ${page} 页获取了 ${newPairs.length} 个有效 Orca 交易对，已去重。有效池子: ${validPoolCount}，重复池子: ${duplicateCount}`);
      
      // 基于有效池子比例判断是否到达最后一页
      const validPoolRatio = newPairs.length / pools.length; // 使用实际返回的池子数量
      logger.info(`Orca 第 ${page} 页有效池子比例: ${(validPoolRatio * 100).toFixed(2)}%`);
      
      // 使用环境变量中的配置，默认为10%
      const validPoolRatioThreshold = parseFloat(process.env.VALID_POOL_RATIO_THRESHOLD || '0.1');
      if (validPoolRatio < validPoolRatioThreshold && pools.length > 0) { // 有效池子比例小于阈值且有返回数据
        logger.info(`Orca 当前页有效池子比例低于${validPoolRatioThreshold * 100}%，可能已到达最后一页，停止请求`);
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
        poolSortField: 'volume',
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

// Raydium 转换函数
function convertRaydiumPoolData(poolData: any): PairInfo | null {
  try {
    if (!poolData.id || !poolData.price || !poolData.tvl) {
      return null;
    }
    
    // 根据programId确定协议类型
    let protocolType = 'unknown';
    const programId = poolData.programId;
    
    if (programId === 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK') {
      protocolType = 'clmm';
    } else if (programId === '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8') {
      protocolType = 'amm';
    } else if (programId === 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C') {
      protocolType = 'cpmm';
    }
    
    // 获取正确的流动性值
    // 对于所有类型，都使用tvl作为流动性衡量标准
    const liquidityValue = poolData.tvl;
    
    return {
      id: poolData.id,
      dex: 'Raydium',
      type: protocolType,
      protocolId: programId,
      tokenA: {
        symbol: poolData.mintA?.symbol || 'Unknown',
        address: poolData.mintA?.address || '',
      },
      tokenB: {
        symbol: poolData.mintB?.symbol || 'Unknown',
        address: poolData.mintB?.address || '',
      },
      poolAddress: poolData.id,
      price: poolData.price,
      liquidity: liquidityValue,
      volume24h: poolData.day?.volume || 0,
      fee24h: poolData.day?.volumeFee || 0,
      lastUpdated: new Date(),
      apr24h: poolData.day?.apr || 0,
      lpFeeRate: poolData.feeRate || 0,
      protocolFeeRate: poolData.config?.protocolFeeRate ? poolData.config.protocolFeeRate / 1000000 : 0,
      // 保存token储备量信息
      mintAmountA: poolData.mintAmountA || 0,
      mintAmountB: poolData.mintAmountB || 0,
    };
  } catch (error) {
    logger.error(`转换 Raydium 池子数据出错: ${error}`);
    return null;
  }
}
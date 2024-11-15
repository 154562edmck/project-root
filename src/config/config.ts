import dotenv from 'dotenv';
import path from 'path';

// 根据环境加载正确的 .env 文件
const envFile = process.env.NODE_ENV === 'production' ? '.env.production' : '.env';
dotenv.config({ path: path.resolve(process.cwd(), envFile) });

// 定义配置接口
interface Config {
  dbPath: string;
  updateInterval: number;
  liquidityThreshold: number;
  raydiumApiUrl: string;
  orcaApiUrl: string;
  maxRetryAttempts: number;
  retryDelay: number;
  logLevel: string;
  port: number;
  raydiumRateLimit: {
    maxTokens: number;
    refillRate: number;
  };
  orcaRateLimit: {
    maxTokens: number;
    refillRate: number;
  };
  dataRetentionDays: number;

  arbitrageDetection: {
    timeWindowMinutes: number;
    priceDiffThresholdPercent: number;
    topOpportunitiesCount: number;
  };
}

// 创建并导出配置对象
export const config: Config = {
  dbPath: process.env.DB_PATH || path.resolve(process.cwd(), 'dex_pairs.db'),
  updateInterval: parseInt(process.env.UPDATE_INTERVAL || '60000', 10),
  liquidityThreshold: parseInt(process.env.LIQUIDITY_THRESHOLD || '10000', 10),
  raydiumApiUrl: process.env.RAYDIUM_API_URL || 'https://api-v3.raydium.io/pools/info/list',
  orcaApiUrl: process.env.ORCA_API_URL || 'https://api.mainnet.orca.so/v1/whirlpool/list',
  maxRetryAttempts: parseInt(process.env.MAX_RETRY_ATTEMPTS || '3', 10),
  retryDelay: parseInt(process.env.RETRY_DELAY || '1000', 10),
  logLevel: process.env.LOG_LEVEL || 'info',
  port: parseInt(process.env.PORT || '3000', 10),
  raydiumRateLimit: {
    maxTokens: parseInt(process.env.RAYDIUM_RATE_LIMIT_MAX_TOKENS || '5', 10),
    refillRate: parseInt(process.env.RAYDIUM_RATE_LIMIT_REFILL_RATE || '1', 10),
  },
  orcaRateLimit: {
    maxTokens: parseInt(process.env.ORCA_RATE_LIMIT_MAX_TOKENS || '5', 10),
    refillRate: parseInt(process.env.ORCA_RATE_LIMIT_REFILL_RATE || '1', 10),
  },
  dataRetentionDays: parseInt(process.env.DATA_RETENTION_DAYS || '30', 10),
    arbitrageDetection: {
    timeWindowMinutes: parseInt(process.env.ARBITRAGE_TIME_WINDOW_MINUTES || '5', 10),
    priceDiffThresholdPercent: parseFloat(process.env.ARBITRAGE_PRICE_DIFF_THRESHOLD || '0.5'),
    topOpportunitiesCount: parseInt(process.env.ARBITRAGE_TOP_OPPORTUNITIES_COUNT || '10', 10),
  },
};

// 配置验证函数
function validateConfig(config: Config) {
  if (config.updateInterval < 1000) {
    throw new Error('UPDATE_INTERVAL 必须至少为 1000 毫秒');
  }
  if (config.liquidityThreshold < 0) {
    throw new Error('LIQUIDITY_THRESHOLD 必须为非负数');
  }
  if (config.maxRetryAttempts < 1) {
    throw new Error('MAX_RETRY_ATTEMPTS 必须至少为 1');
  }
  if (config.retryDelay < 0) {
    throw new Error('RETRY_DELAY 必须为非负数');
  }
  if (!['error', 'warn', 'info', 'debug'].includes(config.logLevel)) {
    throw new Error('无效的 LOG_LEVEL');
  }
  if (config.arbitrageDetection.timeWindowMinutes < 1) {
    throw new Error('ARBITRAGE_TIME_WINDOW_MINUTES 必须大于等于 1');
  }
  if (config.arbitrageDetection.priceDiffThresholdPercent <= 0) {
    throw new Error('ARBITRAGE_PRICE_DIFF_THRESHOLD 必须大于 0');
  }
  if (config.arbitrageDetection.topOpportunitiesCount < 1) {
    throw new Error('ARBITRAGE_TOP_OPPORTUNITIES_COUNT 必须大于等于 1');
  }
}

// 验证配置
validateConfig(config);

export default config;

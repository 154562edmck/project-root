import dotenv from 'dotenv';
import path from 'path';

// 确保加载正确的环境变量文件
const envPath = path.resolve(process.cwd(), '.env');
console.log(`加载环境变量，路径: ${envPath}`);

// 重置并加载环境变量
dotenv.config({ path: envPath });

// 打印关键筛选参数以便调试
console.log(`[配置] 默认最小流动性: ${process.env.MIN_LIQUIDITY}`);
console.log(`[配置] 默认最小交易量: ${process.env.MIN_VOLUME}`);
console.log(`[配置] WHIRLPOOL最小流动性: ${process.env.WHIRLPOOL_MIN_LIQUIDITY}`);
console.log(`[配置] CLMM最小流动性: ${process.env.CLMM_MIN_LIQUIDITY}`);
console.log(`[配置] AMM最小流动性: ${process.env.AMM_MIN_LIQUIDITY}`);
console.log(`[配置] CPMM最小流动性: ${process.env.CPMM_MIN_LIQUIDITY}`);
console.log(`[配置] 最小套利收益率: ${process.env.MIN_PROFIT_THRESHOLD}%`);
console.log(`[配置] 有效池子比例阈值: ${process.env.VALID_POOL_RATIO_THRESHOLD}`);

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
    filters: {
      default: {
        minLiquidity: number;
        minVolume24h: number;
      };
      byProtocol: {
        whirlpool: {
          minLiquidity: number;
          minVolume24h: number;
        };
        clmm: {
          minLiquidity: number;
          minVolume24h: number;
        };
        amm: {
          minLiquidity: number;
          minVolume24h: number;
        };
        cpmm: {
          minLiquidity: number;
          minVolume24h: number;
        };
      };
    };
    slippageEstimation: {
      defaultTradeAmount: number;
      concentratedLiquidity: {
        effectiveLiquidityRatio: number;
        maxSlippage: number;
      };
      constantProduct: {
        slippageMultiplier: number;
        maxSlippage: number;
      };
    };
  };
}

// 创建并导出配置对象
export const config: Config = {
  dbPath: process.env.DB_PATH || path.resolve(process.cwd(), 'dex_pairs.db'),
  updateInterval: parseInt(process.env.UPDATE_INTERVAL || '60000', 10),
  liquidityThreshold: parseInt(process.env.LIQUIDITY_THRESHOLD || '10000', 10),
  raydiumApiUrl: process.env.RAYDIUM_API_URL || 'https://api-v3.raydium.io/pools/info/list',
  orcaApiUrl: process.env.ORCA_API_URL || 'https://api.orca.so/v2/solana/pools',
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
    filters: {
      default: {
        minLiquidity: parseInt(process.env.MIN_LIQUIDITY || '10000', 10),
        minVolume24h: parseInt(process.env.MIN_VOLUME || '1000', 10),
      },
      byProtocol: {
        whirlpool: {
          minLiquidity: parseInt(process.env.WHIRLPOOL_MIN_LIQUIDITY || '5000', 10),
          minVolume24h: parseInt(process.env.WHIRLPOOL_MIN_VOLUME || '800', 10),
        },
        clmm: {
          minLiquidity: parseInt(process.env.CLMM_MIN_LIQUIDITY || '5000', 10),
          minVolume24h: parseInt(process.env.CLMM_MIN_VOLUME || '800', 10),
        },
        amm: {
          minLiquidity: parseInt(process.env.AMM_MIN_LIQUIDITY || '8000', 10),
          minVolume24h: parseInt(process.env.AMM_MIN_VOLUME || '800', 10),
        },
        cpmm: {
          minLiquidity: parseInt(process.env.CPMM_MIN_LIQUIDITY || '2000', 10),
          minVolume24h: parseInt(process.env.CPMM_MIN_VOLUME || '500', 10),
        },
      },
    },
    slippageEstimation: {
      defaultTradeAmount: parseInt(process.env.DEFAULT_TRADE_AMOUNT || '1000', 10),
      concentratedLiquidity: {
        effectiveLiquidityRatio: parseFloat(process.env.CL_EFFECTIVE_LIQUIDITY_RATIO || '0.5'),
        maxSlippage: parseFloat(process.env.CL_MAX_SLIPPAGE || '0.01'),
      },
      constantProduct: {
        slippageMultiplier: parseFloat(process.env.CP_SLIPPAGE_MULTIPLIER || '3'),
        maxSlippage: parseFloat(process.env.CP_MAX_SLIPPAGE || '0.02'),
      },
    },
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

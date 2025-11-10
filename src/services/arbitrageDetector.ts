import { PairInfo } from '../models/PairInfo';
import { config } from '../config/config';
import fs from 'fs';
import path from 'path';
import Decimal from 'decimal.js';
import logger from '../utils/logger';

// 添加结果缓存接口
interface ArbitrageCache {
  timestamp: number;
  opportunities: ArbitrageOpportunity[];
  twoStepCount: number;
  triangularCount: number;
}

export interface ArbitrageOpportunity {
  type: 'TwoStep' | 'Triangular';
  path: PairInfo[];
  priceDiffPercentage: number;
  netProfitRate: number;   // 新增：净利润率（考虑费用和滑点）
  estimatedSlippage: number; // 新增：估算滑点
  optimalTradeAmount?: number; // 新增：最优交易量
}

function toDecimal(value: number): Decimal {
  return new Decimal(value);
}

export class ArbitrageDetector {
  private static readonly PRICE_DIFF_THRESHOLD = config.arbitrageDetection.priceDiffThresholdPercent;
  private static readonly MAX_SEARCH_TIME = 55000; // 55秒
  
  // 使用配置文件中的默认交易量
  private static readonly DEFAULT_TRADE_AMOUNT = config.arbitrageDetection.slippageEstimation.defaultTradeAmount;
  
  // 缓存相关设置
  private static readonly CACHE_EXPIRY_MS = 30000; // 缓存30秒
  private static lastPairsHash: string = '';
  private static resultsCache: ArbitrageCache | null = null;
  private static performanceStats = {
    totalRuns: 0,
    cacheHits: 0,
    totalTimeMs: 0,
    avgTimeMs: 0,
    maxTimeMs: 0
  };

  constructor() {
    // 初始化
  }
  
  // 获取最小套利收益率阈值，每次从环境变量读取
  private static getMinProfitThreshold(): number {
    return parseFloat(process.env.MIN_PROFIT_THRESHOLD || '1.5');
  }

  // 获取特定协议类型的筛选条件
  private static getFilterForProtocol(protocolType: string): { minLiquidity: number; minVolume24h: number } {
    const filters = config.arbitrageDetection.filters;
    
    // 尝试获取特定协议类型的筛选条件
    const protocolType_lower = protocolType.toLowerCase();
    if (
      protocolType_lower === 'whirlpool' || 
      protocolType_lower === 'clmm' || 
      protocolType_lower === 'amm' || 
      protocolType_lower === 'cpmm'
    ) {
      return filters.byProtocol[protocolType_lower as keyof typeof filters.byProtocol];
    }
    
    // 如果找不到特定的协议类型，使用默认筛选条件
    return filters.default;
  }

  // 计算交易对集合的唯一哈希，用于缓存比较
  private static calculatePairsHash(pairs: PairInfo[]): string {
    // 使用价格+时间戳的组合作为识别依据
    return pairs.map(p => `${p.id}:${p.price}:${p.lastUpdated.getTime()}`).sort().join('|');
  }

  // 修改检测方法，增加缓存和性能监控
  static detectArbitrage(pairs: PairInfo[]): { 
    twoStepCount: number; 
    triangularCount: number;
    opportunities: ArbitrageOpportunity[] 
  } {
    const startTime = Date.now();
    this.performanceStats.totalRuns++;
    
    // 计算当前交易对集合的哈希
    const currentPairsHash = this.calculatePairsHash(pairs);
    
    // 检查缓存是否有效
    if (
      this.resultsCache && 
      currentPairsHash === this.lastPairsHash && 
      Date.now() - this.resultsCache.timestamp < this.CACHE_EXPIRY_MS
    ) {
      // 使用缓存的结果
      this.performanceStats.cacheHits++;
      logger.debug(`使用缓存的套利结果，缓存命中率: ${(this.performanceStats.cacheHits / this.performanceStats.totalRuns * 100).toFixed(1)}%`);
      return {
        twoStepCount: this.resultsCache.twoStepCount,
        triangularCount: this.resultsCache.triangularCount,
        opportunities: [...this.resultsCache.opportunities]
      };
    }
    
    // 打印每种协议类型的交易对数量
    const protocolStats: Record<string, number> = {};
    pairs.forEach(pair => {
      const type = pair.type.toLowerCase();
      protocolStats[type] = (protocolStats[type] || 0) + 1;
    });
    
    logger.info(`原始交易对总数: ${pairs.length}，按协议类型统计：${JSON.stringify(protocolStats)}`);
    
    // 打印各类型筛选条件
    const filters = config.arbitrageDetection.filters;
    logger.info(`默认筛选条件: 最小流动性=${filters.default.minLiquidity}, 最小交易量=${filters.default.minVolume24h}`);
    logger.info(`Whirlpool筛选条件: 最小流动性=${filters.byProtocol.whirlpool.minLiquidity}, 最小交易量=${filters.byProtocol.whirlpool.minVolume24h}`);
    logger.info(`CLMM筛选条件: 最小流动性=${filters.byProtocol.clmm.minLiquidity}, 最小交易量=${filters.byProtocol.clmm.minVolume24h}`);
    logger.info(`AMM筛选条件: 最小流动性=${filters.byProtocol.amm.minLiquidity}, 最小交易量=${filters.byProtocol.amm.minVolume24h}`);
    logger.info(`CPMM筛选条件: 最小流动性=${filters.byProtocol.cpmm.minLiquidity}, 最小交易量=${filters.byProtocol.cpmm.minVolume24h}`);

    // 筛选有效的交易对，使用按协议类型区分的筛选条件
    const validPairs = pairs.filter(pair => {
      // 获取该协议类型的筛选条件
      const filter = this.getFilterForProtocol(pair.type);
      
      const isValid = 
        pair.volume24h >= filter.minVolume24h && // 确保有足够交易量
        pair.liquidity >= filter.minLiquidity;   // 确保有足够流动性
      
      if (!isValid) {
        logger.debug(`排除交易对 ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol}: ` + 
                    `交易量=${pair.volume24h}(阈值=${filter.minVolume24h}), ` + 
                    `流动性=${pair.liquidity}(阈值=${filter.minLiquidity})`);
      }
      
      return isValid;
    });

    // 筛选后交易对的协议类型统计
    const validProtocolStats: Record<string, number> = {};
    validPairs.forEach(pair => {
      const type = pair.type.toLowerCase();
      validProtocolStats[type] = (validProtocolStats[type] || 0) + 1;
    });
    
    logger.info(`筛选后的有效交易对: ${validPairs.length}/${pairs.length}，按协议类型统计：${JSON.stringify(validProtocolStats)}`);

    // 使用筛选后的交易对进行套利检测
    logger.info(`开始套利检测，双步套利和三角套利...`);
    const twoStepOpportunities = this.detectTwoStepArbitrage(validPairs);
    const triangularOpportunities = this.detectTriangularArbitrage(validPairs);
    
    // 计算套利机会的净利润率
    logger.info(`计算${twoStepOpportunities.length + triangularOpportunities.length}个潜在套利机会的净利润率...`);
    const processedTwoStep = twoStepOpportunities.map(opp => this.calculateNetProfit(opp));
    const processedTriangular = triangularOpportunities.map(opp => this.calculateNetProfit(opp));

    // 筛选有效套利机会并排序
    const minProfitThreshold = this.getMinProfitThreshold();
    logger.info(`筛选净利润率≥${minProfitThreshold}%的套利机会...`);
    const filteredTwoStep = this.filterAndSortOpportunities(processedTwoStep);
    const filteredTriangular = this.filterAndSortOpportunities(processedTriangular);

    // 记录套利机会到日志文件
    if (filteredTwoStep.length > 0) {
      this.logOpportunitiesToFile(filteredTwoStep, 'two_step_arbitrage.log');
    }
    if (filteredTriangular.length > 0) {
      this.logOpportunitiesToFile(filteredTriangular, 'triangular_arbitrage.log');
    }

    // 更新缓存
    this.lastPairsHash = currentPairsHash;
    this.resultsCache = {
      timestamp: Date.now(),
      opportunities: [...filteredTwoStep, ...filteredTriangular],
      twoStepCount: filteredTwoStep.length,
      triangularCount: filteredTriangular.length
    };
    
    // 更新性能统计
    const elapsed = Date.now() - startTime;
    this.performanceStats.totalTimeMs += elapsed;
    this.performanceStats.avgTimeMs = this.performanceStats.totalTimeMs / this.performanceStats.totalRuns;
    this.performanceStats.maxTimeMs = Math.max(this.performanceStats.maxTimeMs, elapsed);
    
    logger.info(`套利检测完成，耗时 ${elapsed}ms，找到 ${filteredTwoStep.length} 个两步套利和 ${filteredTriangular.length} 个三角套利`);
    logger.debug(`套利检测性能统计: 平均耗时=${this.performanceStats.avgTimeMs.toFixed(1)}ms, 最大耗时=${this.performanceStats.maxTimeMs}ms, 缓存命中率=${(this.performanceStats.cacheHits / this.performanceStats.totalRuns * 100).toFixed(1)}%`);
    
    return {
      twoStepCount: filteredTwoStep.length,
      triangularCount: filteredTriangular.length,
      opportunities: [...filteredTwoStep, ...filteredTriangular]
    };
  }

  // 计算净利润率和估算滑点，动态模拟不同交易量找出最优解
  private static calculateNetProfit(opportunity: ArbitrageOpportunity): ArbitrageOpportunity {
    const grossProfitRate = opportunity.priceDiffPercentage / 100;
    
    // 基础费率计算
    let totalFeeRate = 0;
    for (const pair of opportunity.path) {
      // 获取该池子的费率
      let feeRate = 0;
      if (pair.lpFeeRate) {
        feeRate += pair.lpFeeRate;
      }
      if (pair.protocolFeeRate) {
        feeRate += pair.protocolFeeRate;
      }
      
      // 如果没有指定费率，则根据协议类型估算
      if (feeRate === 0) {
        if (pair.type === 'whirlpool') feeRate = 0.0004;
        else if (pair.type === 'clmm') feeRate = 0.0004;
        else if (pair.type === 'amm') feeRate = 0.0025;
        else if (pair.type === 'cpmm') feeRate = 0.0025;
        else feeRate = 0.003; // 默认保守估计
      }
      
      totalFeeRate += feeRate;
    }
    
    // 估算最大可能交易量上限（基于池子限制）
    const maxTradeAmount = this.estimateOptimalTradeAmount(opportunity.path);
    
    // 如果基础费率已经超过了毛利率，直接返回负利润
    if (totalFeeRate >= grossProfitRate) {
      return {
        ...opportunity,
        netProfitRate: (grossProfitRate - totalFeeRate) * 100, // 转换为百分比
        estimatedSlippage: 0, // 不需要计算滑点
        optimalTradeAmount: 0 // 无利可图
      };
    }
    
    // 初始化最优结果
    let optimalAmount = 0;
    let maxNetProfit = 0;
    let optimalNetProfitRate = 0;
    let optimalSlippage = 0;
    
    // 测试不同交易量下的净利润率
    // 交易量范围: 10 USDC 到最大可能交易量，采用对数步长
    // 这样我们可以在较小范围内采样更密集，找到最优点
    const testPoints = 10; // 测试点数量
    const minTestAmount = 10; // 最小测试金额 (USDC)
    
    // 基于对数刻度的测试点生成
    const testAmounts: number[] = [];
    if (maxTradeAmount > minTestAmount) {
      const logMin = Math.log(minTestAmount);
      const logMax = Math.log(maxTradeAmount);
      const step = (logMax - logMin) / (testPoints - 1);
      
      for (let i = 0; i < testPoints; i++) {
        const logAmount = logMin + step * i;
        testAmounts.push(Math.exp(logAmount));
      }
    } else {
      // 如果最大交易量太小，就只测试最小值
      testAmounts.push(minTestAmount);
    }
    
    // 对每个测试交易量计算净利润
    for (const amount of testAmounts) {
      let totalSlippage = 0;
      
      // 计算每个池子的滑点
      for (const pair of opportunity.path) {
        const slippage = this.calculateSlippage(pair, amount);
        totalSlippage += slippage;
      }
      
      // 净利润 = 毛利润 - 费用 - 滑点
      const netProfitRate = grossProfitRate - totalFeeRate - totalSlippage;
      const netProfit = amount * netProfitRate; // 绝对利润金额(USDC)
      
      // 更新最优结果
      if (netProfit > maxNetProfit && netProfitRate > 0) {
        maxNetProfit = netProfit;
        optimalAmount = amount;
        optimalNetProfitRate = netProfitRate;
        optimalSlippage = totalSlippage;
      }
      
      // 调试日志，了解不同交易量下的利润情况
      if (netProfitRate > 0) {
        logger.debug(`交易量=${amount.toFixed(2)} USDC, 滑点=${(totalSlippage*100).toFixed(4)}%, 净利润率=${(netProfitRate*100).toFixed(4)}%, 净利润=${netProfit.toFixed(2)} USDC`);
      }
    }
    
    // 如果没有找到有利可图的交易量，使用默认值
    if (optimalAmount === 0) {
      // 估算默认交易量下的滑点
      let defaultSlippage = 0;
      for (const pair of opportunity.path) {
        defaultSlippage += this.calculateSlippage(pair, this.DEFAULT_TRADE_AMOUNT);
      }
      
      return {
        ...opportunity,
        netProfitRate: (grossProfitRate - totalFeeRate - defaultSlippage) * 100,
        estimatedSlippage: defaultSlippage * 100,
        optimalTradeAmount: 0 // 表示无利可图
      };
    }
    
    logger.debug(`最优交易量=${optimalAmount.toFixed(2)} USDC, 最大净利润=${maxNetProfit.toFixed(2)} USDC, 最优净利润率=${(optimalNetProfitRate*100).toFixed(4)}%`);
    
    return {
      ...opportunity,
      netProfitRate: optimalNetProfitRate * 100, // 转换为百分比
      estimatedSlippage: optimalSlippage * 100, // 转换为百分比
      optimalTradeAmount: optimalAmount
    };
  }

  // 改进滑点计算，使用更精确的模型和实际储备量数据
  private static calculateSlippage(pair: PairInfo, tradeAmount: number): number {
    // 根据协议类型选择不同的滑点计算方法
    if (pair.type === 'whirlpool' || pair.type === 'clmm') {
      return this.calculateConcentratedLiquiditySlippage(pair, tradeAmount);
    } else {
      return this.calculateConstantProductSlippage(pair, tradeAmount);
    }
  }

  // 改进集中流动性滑点计算，使用实际储备量和价格影响模型
  private static calculateConcentratedLiquiditySlippage(pair: PairInfo, tradeAmount: number): number {
    const slippageConfig = config.arbitrageDetection.slippageEstimation.concentratedLiquidity;
    
    // 检查是否有必要的数据
    if (!pair.liquidity || pair.liquidity <= 0) {
      return slippageConfig.maxSlippage; // 使用配置的最大滑点
    }
    
    // 尝试使用实际储备量数据进行更精确的计算
    let reserveA = 0;
    let reserveB = 0;
    
    // 提取Orca Whirlpool的tokenBalance数据
    if (pair.type === 'whirlpool' && 'tokenBalanceA' in pair && 'tokenBalanceB' in pair) {
      try {
        reserveA = parseFloat(pair.tokenBalanceA as any) / Math.pow(10, 9); // SOL的小数位是9
        reserveB = parseFloat(pair.tokenBalanceB as any) / Math.pow(10, 6); // USDC的小数位是6
      } catch (e) {
        logger.debug(`无法解析Whirlpool储备量: ${e}`);
      }
    }
    
    // 如果有实际储备量数据，使用更精确的滑点模型
    if (reserveA > 0 && reserveB > 0) {
      // 计算储备量美元价值
      const reserveAValue = reserveA * pair.price;
      const reserveBValue = reserveB; 
      
      // 选择较小的储备量作为流动性限制因素
      const smallerReserve = Math.min(reserveAValue, reserveBValue);
      
      // 集中流动性的滑点与交易量的平方根成正比
      // L = sqrt(reserveA * reserveB) 虚拟流动性
      const virtualL = Math.sqrt(reserveA * reserveB * pair.price);
      
      // 滑点计算，基于CLMM协议的价格影响模型
      // 交易量相对于储备量的比例决定滑点大小
      const ratio = tradeAmount / smallerReserve;
      
      // 使用多项式拟合曲线模拟滑点增长：更准确的滑点估计
      const baseSlippage = 0.0015 * Math.pow(ratio, 0.7);
      
      // 考虑交易量与24小时交易量的比率，交易量接近日交易量时滑点增加
      const volumeRatio = pair.volume24h > 0 ? 
                         Math.min(tradeAmount / (pair.volume24h * 0.05), 1) : 1;
      const volumeAdjustment = volumeRatio * 0.003; // 最多增加0.3%的滑点
      
      // 计算最终滑点，设置上限
      return Math.min(slippageConfig.maxSlippage, baseSlippage + volumeAdjustment);
    }
    
    // 没有实际储备量数据时使用简化模型
    const effectiveLiquidity = pair.liquidity * slippageConfig.effectiveLiquidityRatio;
    const ratio = tradeAmount / effectiveLiquidity;
    const baseSlippage = Math.sqrt(ratio) * 0.005;
    const volumeRatio = pair.volume24h > 0 ? 
                       Math.min(tradeAmount / (pair.volume24h * 0.05), 1) : 1;
    const volumeAdjustment = volumeRatio * 0.005;
    
    return Math.min(slippageConfig.maxSlippage, baseSlippage + volumeAdjustment);
  }

  // 改进恒定乘积滑点计算，使用实际储备量和更精确的模型
  private static calculateConstantProductSlippage(pair: PairInfo, tradeAmount: number): number {
    const slippageConfig = config.arbitrageDetection.slippageEstimation.constantProduct;
    
    // 检查是否有必要的数据
    if (pair.liquidity <= 0) {
      return slippageConfig.maxSlippage; // 使用配置的最大滑点
    }
    
    // 尝试使用实际储备量数据进行更精确的计算
    let reserveA = 0;
    let reserveB = 0;
    
    // 提取Raydium的mintAmount数据
    if ((pair.type === 'amm' || pair.type === 'cpmm') && 'mintAmountA' in pair && 'mintAmountB' in pair) {
      try {
        reserveA = pair.mintAmountA as any;
        reserveB = pair.mintAmountB as any;
      } catch (e) {
        logger.debug(`无法解析Raydium储备量: ${e}`);
      }
    }
    
    // 如果有实际储备量数据，使用基于储备量的滑点模型
    if (reserveA > 0 && reserveB > 0) {
      // 计算储备量美元价值
      const reserveAValue = reserveA * pair.price;
      const reserveBValue = reserveB;
      
      // 选择较小的储备量作为流动性限制因素
      const smallerReserve = Math.min(reserveAValue, reserveBValue);
      
      // 恒定乘积模型的理论滑点计算
      // 在AMM/CPMM中，滑点近似为交易量占储备的比例
      const ratio = tradeAmount / smallerReserve;
      
      // 基础滑点：使用二次函数拟合实际滑点曲线（比线性更准确）
      const baseSlippage = Math.pow(ratio, 1.4) * (pair.type === 'cpmm' ? 0.015 : 0.01);
      
      // 交易量与24小时交易量比较
      const volumeRatio = pair.volume24h > 0 ? 
                         Math.min(tradeAmount / (pair.volume24h * 0.08), 1) : 1;
      const volumeAdjustment = volumeRatio * 0.007;
      
      // 计算最终滑点，设置上限
      return Math.min(slippageConfig.maxSlippage, baseSlippage + volumeAdjustment);
    }
    
    // 没有实际储备量数据时使用简化模型
    const liquidityRatio = tradeAmount / pair.liquidity;
    const baseSlippage = liquidityRatio * slippageConfig.slippageMultiplier;
    
    const volumeRatio = pair.volume24h > 0 ? 
                       Math.min(tradeAmount / (pair.volume24h * 0.1), 1) : 1;
    const volumeAdjustment = volumeRatio * 0.01;
    
    let protocolAdjustment = 0;
    if (pair.type === 'cpmm') {
      protocolAdjustment = 0.003;
    } else if (pair.type === 'amm') {
      protocolAdjustment = 0.001;
    }
    
    return Math.min(slippageConfig.maxSlippage, baseSlippage + volumeAdjustment + protocolAdjustment);
  }

  // 改进利润最大化的交易量估算，去除交易量上限，动态优化交易量
  private static estimateOptimalTradeAmount(pairs: PairInfo[]): number {
    if (pairs.length === 0) return 0;
    
    // 基于流动性的估算
    const minLiquidity = Math.min(...pairs.map(p => p.liquidity));
    
    // 计算储备量限制
    const reserveBasedLimits: number[] = [];
    const hasConcentratedLiquidity = pairs.some(p => p.type === 'whirlpool' || p.type === 'clmm');
    
    // 收集价格影响系数（即预期滑点率与交易量的关系）
    const priceImpactFactors: number[] = [];
    
    // 从原始数据中提取token储备量信息
    for (const pair of pairs) {
      let reserveA = 0;
      let reserveB = 0;
      
      // 根据协议类型提取储备量
      if (pair.type === 'whirlpool') {
        // Orca Whirlpool协议储备量字段
        if ('tokenBalanceA' in pair && 'tokenBalanceB' in pair) {
          reserveA = parseFloat(pair.tokenBalanceA as any) / Math.pow(10, 9); // SOL的小数位是9
          reserveB = parseFloat(pair.tokenBalanceB as any) / Math.pow(10, 6); // USDC的小数位是6
        }
      } else {
        // Raydium协议储备量字段
        if ('mintAmountA' in pair && 'mintAmountB' in pair) {
          reserveA = pair.mintAmountA as any;
          reserveB = pair.mintAmountB as any;
        }
      }
      
      // 只有当确实获取到储备量时才进行计算
      if (reserveA > 0 && reserveB > 0) {
        // 计算储备量对应的美元价值，取较小的一方
        const reserveAValue = reserveA * pair.price;
        const reserveBValue = reserveB;
        const smallerReserve = Math.min(reserveAValue, reserveBValue);
        
        // 动态安全因子：根据池子类型、流动性和24小时交易量综合决定
        // 流动性集中的池子可以承受更高的交易量比例
        let baseSafetyFactor = pair.type === 'whirlpool' || pair.type === 'clmm' ? 0.25 : 0.15;
        
        // 交易量与流动性比例调整因子
        const volumeToLiquidityRatio = pair.volume24h / pair.liquidity;
        // 交易活跃的池子可以承受更高的交易量
        const activityBonus = Math.min(volumeToLiquidityRatio * 5, 0.1);
        
        // 综合安全因子
        const safetyFactor = baseSafetyFactor + activityBonus;
        
        // 池子健康评分（0-1）：考虑流动性、交易量、历史APR等
        const healthScore = Math.min(
          (pair.liquidity / 1000000) * 0.5 + // 流动性因素
          (pair.volume24h / pair.liquidity) * 5 + // 交易活跃度
          (pair.apr24h || 0) * 0.05, // APR因素
          1 // 上限为1
        );
        
        // 根据池子健康评分调整最终交易量
        const adjustedSafetyFactor = safetyFactor * (0.8 + healthScore * 0.2);
        
        reserveBasedLimits.push(smallerReserve * adjustedSafetyFactor);
        
        // 计算此池子的价格影响系数（用于后续优化）
        let priceImpactFactor;
        if (pair.type === 'whirlpool' || pair.type === 'clmm') {
          // 集中流动性池的价格影响与交易量的平方根成正比
          priceImpactFactor = 0.002 / Math.sqrt(smallerReserve);
        } else {
          // 恒定乘积池的价格影响与交易量成正比
          priceImpactFactor = 0.005 / smallerReserve;
        }
        priceImpactFactors.push(priceImpactFactor);
      }
    }
    
    // 如果能获取到储备量信息，使用储备量计算；否则回退到流动性计算
    let optimalBasedOnReserves = 0;
    if (reserveBasedLimits.length > 0) {
      optimalBasedOnReserves = Math.min(...reserveBasedLimits);
      logger.debug(`基于储备量的交易量上限: ${optimalBasedOnReserves.toFixed(2)} USDC`);
    }
    
    // 基于24小时交易量的估算（不设上限，但使用动态比例）
    const minVolume = Math.min(...pairs.map(p => p.volume24h));
    // 交易量越高，可使用的比例越大
    const volumeRatio = minVolume > 100000 ? 0.05 : 
                        minVolume > 10000 ? 0.03 : 0.02;
    const volumeBasedAmount = minVolume * volumeRatio;
    
    // 基于流动性的估算（流动性池类型决定使用比例，不设硬性上限）
    const liquidityFactor = hasConcentratedLiquidity ? 0.25 : 0.15;
    const liquidityBasedAmount = minLiquidity * liquidityFactor;
    
    // 综合考虑各种限制因素，取最小值作为安全交易量
    let optimalTradeAmount;
    if (optimalBasedOnReserves > 0) {
      // 如果有储备量数据，优先考虑
      optimalTradeAmount = Math.min(optimalBasedOnReserves, volumeBasedAmount, liquidityBasedAmount);
    } else {
      // 否则使用流动性和交易量
      optimalTradeAmount = Math.min(volumeBasedAmount, liquidityBasedAmount);
    }
    
    // 确保交易量不会太小（最低10 USDC）
    const minAmount = 10;
    optimalTradeAmount = Math.max(minAmount, optimalTradeAmount);
    
    logger.debug(`估算最优交易量: 基于流动性=${liquidityBasedAmount.toFixed(2)}, 基于交易量=${volumeBasedAmount.toFixed(2)}, 基于储备=${optimalBasedOnReserves > 0 ? optimalBasedOnReserves.toFixed(2) : '未知'}, 最终选择=${optimalTradeAmount.toFixed(2)}`);
    
    return optimalTradeAmount;
  }

  private static filterAndSortOpportunities(opportunities: ArbitrageOpportunity[]): ArbitrageOpportunity[] {
    return opportunities
      .filter(opp => opp.netProfitRate >= this.getMinProfitThreshold()) // 使用净利润率过滤
      .sort((a, b) => b.netProfitRate - a.netProfitRate); // 按净利润率排序
  }

  private static getTop10(opportunities: ArbitrageOpportunity[]): ArbitrageOpportunity[] {
    return opportunities
      .sort((a, b) => b.netProfitRate - a.netProfitRate) // 按净利润率排序
      .slice(0, 10);
  }

  private static detectTwoStepArbitrage(pairs: PairInfo[]): ArbitrageOpportunity[] {
    const opportunities: ArbitrageOpportunity[] = [];
    const pairMap = new Map<string, PairInfo[]>();
  
    // Group pairs by token addresses (A:B and B:A are separate)
    pairs.forEach(pair => {
      const key = `${pair.tokenA.address}:${pair.tokenB.address}`;
      if (!pairMap.has(key)) {
        pairMap.set(key, []);
      }
      pairMap.get(key)!.push(pair);
    });
  
    pairMap.forEach(groupedPairs => {
      for (let i = 0; i < groupedPairs.length; i++) {
        for (let j = i + 1; j < groupedPairs.length; j++) {
          const pairA = groupedPairs[i];
          const pairB = groupedPairs[j];
  
          const priceA = toDecimal(pairA.price);
          const priceB = toDecimal(pairB.price);

          // 计算套利的两种方向
          // 方向1: 从 pairA.tokenA -> pairA.tokenB，然后 pairB.tokenB -> pairB.tokenA
          const rate1 = priceA.div(priceB);
          const priceDiffPercentage1 = rate1.minus(1).times(100);
  
          // 方向2: 从 pairA.tokenB -> pairA.tokenA，然后 pairB.tokenA -> pairB.tokenB
          const rate2 = priceB.div(priceA);
          const priceDiffPercentage2 = rate2.minus(1).times(100);
  
          // 如果套利差值超过阈值，则记录套利机会
          if (priceDiffPercentage1.greaterThan(this.PRICE_DIFF_THRESHOLD)) {
            opportunities.push({
              type: 'TwoStep',
              path: [pairA, pairB],
              priceDiffPercentage: priceDiffPercentage1.toNumber(),
              netProfitRate: 0, // 初始值，后续会计算
              estimatedSlippage: 0 // 初始值，后续会计算
            });
          }
  
          if (priceDiffPercentage2.greaterThan(this.PRICE_DIFF_THRESHOLD)) {
            opportunities.push({
              type: 'TwoStep',
              path: [pairB, pairA],
              priceDiffPercentage: priceDiffPercentage2.toNumber(),
              netProfitRate: 0, // 初始值，后续会计算
              estimatedSlippage: 0 // 初始值，后续会计算
            });
          }
        }
      }
    });
  
    return opportunities;
  }
  

  private static detectTriangularArbitrage(pairs: PairInfo[]): ArbitrageOpportunity[] {
    const opportunities: ArbitrageOpportunity[] = [];
    const startTime = Date.now();
    
    // 创建更高效的索引结构
    const tokenPairIndex = new Map<string, Map<string, PairInfo[]>>();
    const processedPaths = new Set<string>(); // 避免重复路径
    
    // 构建双层索引: tokenA → tokenB → pairs
    for (const pair of pairs) {
      // 为tokenA创建索引
      if (!tokenPairIndex.has(pair.tokenA.address)) {
        tokenPairIndex.set(pair.tokenA.address, new Map());
      }
      const innerMapA = tokenPairIndex.get(pair.tokenA.address)!;
      if (!innerMapA.has(pair.tokenB.address)) {
        innerMapA.set(pair.tokenB.address, []);
      }
      innerMapA.get(pair.tokenB.address)!.push(pair);
      
      // 为tokenB创建索引 (反向)
      if (!tokenPairIndex.has(pair.tokenB.address)) {
        tokenPairIndex.set(pair.tokenB.address, new Map());
      }
      const innerMapB = tokenPairIndex.get(pair.tokenB.address)!;
      if (!innerMapB.has(pair.tokenA.address)) {
        innerMapB.set(pair.tokenA.address, []);
      }
      innerMapB.get(pair.tokenA.address)!.push(pair);
    }
    
    // 更高效的路径查找
    for (const tokenAAddress of tokenPairIndex.keys()) {
      const tokenAConnections = tokenPairIndex.get(tokenAAddress)!;
      
      // 对于每个可以从tokenA到达的tokenB
      for (const [tokenBAddress, pairsAB] of tokenAConnections.entries()) {
        if (pairsAB.length === 0) continue;
        
        // 查找从tokenB出发的所有连接
        const tokenBConnections = tokenPairIndex.get(tokenBAddress);
        if (!tokenBConnections) continue;
        
        // 对于每个可以从tokenB到达的tokenC
        for (const [tokenCAddress, pairsBC] of tokenBConnections.entries()) {
          if (pairsBC.length === 0 || tokenCAddress === tokenAAddress) continue;
          
          // 查找从tokenC返回tokenA的连接
          const tokenCConnections = tokenPairIndex.get(tokenCAddress);
          if (!tokenCConnections || !tokenCConnections.has(tokenAAddress)) continue;
          
          const pairsCA = tokenCConnections.get(tokenAAddress)!;
          if (pairsCA.length === 0) continue;
          
          // 检查所有可能的三角套利路径组合
          for (const pairAB of pairsAB) {
            if (Date.now() - startTime > this.MAX_SEARCH_TIME) {
              logger.warn('三角套利检测达到最大时间限制，提前结束');
              return opportunities;
            }
            
            for (const pairBC of pairsBC) {
              // 跳过连接不正确的路径
              if (pairAB.tokenB.address !== pairBC.tokenA.address) continue;
              
              for (const pairCA of pairsCA) {
                // 验证路径闭环
                if (pairBC.tokenB.address !== pairCA.tokenA.address || 
                    pairCA.tokenB.address !== pairAB.tokenA.address) {
                  continue;
                }
                
                // 确保不是相同的池子
                if (pairAB.poolAddress === pairBC.poolAddress && 
                    pairBC.poolAddress === pairCA.poolAddress) {
                  continue;
                }
                
                // 使用池地址创建唯一路径ID，避免重复计算
                const pathId = [pairAB.poolAddress, pairBC.poolAddress, pairCA.poolAddress].sort().join(':');
                if (processedPaths.has(pathId)) continue;
                processedPaths.add(pathId);
                
                // 计算套利率
                const priceA = toDecimal(pairAB.price);
                const priceB = toDecimal(pairBC.price);
                const priceC = toDecimal(pairCA.price);
                
                const rate = priceA.times(priceB).times(priceC);
                const priceDiffPercentage = rate.minus(1).times(100);
                
                if (rate.greaterThan(1) && priceDiffPercentage.greaterThan(this.PRICE_DIFF_THRESHOLD)) {
                  opportunities.push({
                    type: 'Triangular',
                    path: [pairAB, pairBC, pairCA],
                    priceDiffPercentage: priceDiffPercentage.toNumber(),
                    netProfitRate: 0, // 初始值，后续会计算
                    estimatedSlippage: 0 // 初始值，后续会计算
                  });
                }
              }
            }
          }
        }
      }
    }
    
    const elapsed = Date.now() - startTime;
    logger.info(`三角套利检测完成，耗时 ${elapsed}ms，找到 ${opportunities.length} 个机会`);
    return opportunities;
  }

  private static logOpportunitiesToFile(opportunities: ArbitrageOpportunity[], filename: string) {
    const logDir = path.join(__dirname, '../../logs');
    const logFile = path.join(logDir, filename);
  
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
  
    let logContent = `套利机会 - ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}\n\n`;
  
    let counter = 1; // 在局部创建一个计数器
    opportunities.forEach((opp) => {
      logContent += ArbitrageDetector.formatArbitrageInfo(opp, counter++, opp.type === 'Triangular');
      logContent += '\n';
    });
  
    fs.writeFileSync(logFile, logContent);
    
    logger.info(`已记录 ${opportunities.length} 个套利机会到 ${filename}`);
  }

  // 修改输出套利机会信息
  private static formatArbitrageInfo(
    opportunity: ArbitrageOpportunity, 
    counter: number,
    isTriangular: boolean = false
  ): string {
    const paths = opportunity.path;
    const opportunityType = isTriangular ? '三角套利' : '两步套利';
    
    let output = `机会 #${counter} (${opportunityType}):\n`;
    
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const tokenA = path.tokenA;
      const tokenB = path.tokenB;
      const protocol = path.type; // 使用类型字段
      const dex = path.dex;       // 使用DEX信息
      
      output += `  步骤 ${i + 1}: ${dex} ${protocol}\n`;
      output += `    ${tokenA.symbol}(${tokenA.address}) -> ${tokenB.symbol}(${tokenB.address})\n`;
      output += `    交易池: ${path.poolAddress}\n`;
      output += `    价格: ${path.price} (1 ${tokenA.symbol} = ${path.price} ${tokenB.symbol})\n`;
      output += `    流动性: ${path.liquidity.toFixed(2)}, 24小时交易量: ${path.volume24h.toFixed(2)}\n`;
      output += `    费率: ${this.formatRate(path.lpFeeRate || 0)} + ${this.formatRate(path.protocolFeeRate || 0)} = ${this.formatRate((path.lpFeeRate || 0) + (path.protocolFeeRate || 0))}\n`;
    }
    
    output += `  毛利率: ${(opportunity.priceDiffPercentage).toFixed(4)}%\n`;
    output += `  估算滑点: ${opportunity.estimatedSlippage.toFixed(4)}%\n`;
    output += `  净利润率: ${opportunity.netProfitRate.toFixed(4)}%\n`;
    output += `  建议交易量: ${opportunity.optimalTradeAmount?.toFixed(2) || '未知'} USDC\n`;
    
    return output;
  }
  
  // 新增：格式化费率显示
  private static formatRate(rate: number): string {
    if (rate === undefined || rate === null) return "未知";
    return (rate * 100).toFixed(4) + "%";
  }
}
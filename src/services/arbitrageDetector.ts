import { PairInfo } from '../models/PairInfo';
import { config } from '../config/config';
import fs from 'fs';
import path from 'path';
import Decimal from 'decimal.js';
import logger from '../utils/logger';

export interface ArbitrageOpportunity {
  type: 'TwoStep' | 'Triangular';
  path: PairInfo[];
  priceDiffPercentage: number;
}

function toDecimal(value: number): Decimal {
  return new Decimal(value);
}

export class ArbitrageDetector {
  private static readonly PRICE_DIFF_THRESHOLD = config.arbitrageDetection.priceDiffThresholdPercent;
  private static readonly MIN_VOLUME = 1000; // 最小24小时交易量
  private static readonly MIN_LIQUIDITY = 10000; // 最小流动性
  private static readonly MAX_SEARCH_TIME = 55000; // 55秒
  private static readonly MIN_PROFIT_THRESHOLD = 1.5; // 最小套利收益率(1.5%)

  constructor() {
    // 初始化
  }

  // 修改检测方法，添加筛选条件
  static detectArbitrage(pairs: PairInfo[]): { 
    twoStepCount: number; 
    triangularCount: number;
    opportunities: ArbitrageOpportunity[] 
  } {
    // 首先筛选有效的交易对
    const validPairs = pairs.filter(pair => {
      const isValid = 
        pair.volume24h >= this.MIN_VOLUME && // 确保有交易量
        pair.liquidity >= this.MIN_LIQUIDITY; // 确保有足够流动性
      
      if (!isValid) {
        logger.debug(`排除交易对 ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol}: 交易量=${pair.volume24h}, 流动性=${pair.liquidity}`);
      }
      
      return isValid;
    });

    logger.info(`筛选后的有效交易对: ${validPairs.length}/${pairs.length}`);

    // 使用筛选后的交易对进行套利检测
    const twoStepOpportunities = this.detectTwoStepArbitrage(validPairs);
    const triangularOpportunities = this.detectTriangularArbitrage(validPairs);

    // 筛选有效套利机会并排序
    const filteredTwoStep = this.filterAndSortOpportunities(twoStepOpportunities);
    const filteredTriangular = this.filterAndSortOpportunities(triangularOpportunities);

    // 记录套利机会到日志文件
    if (filteredTwoStep.length > 0) {
      this.logOpportunitiesToFile(filteredTwoStep, 'two_step_arbitrage.log');
    }
    if (filteredTriangular.length > 0) {
      this.logOpportunitiesToFile(filteredTriangular, 'triangular_arbitrage.log');
    }

    return {
      twoStepCount: filteredTwoStep.length,
      triangularCount: filteredTriangular.length,
      opportunities: [...filteredTwoStep, ...filteredTriangular]
    };
  }

  private static filterAndSortOpportunities(opportunities: ArbitrageOpportunity[]): ArbitrageOpportunity[] {
    return opportunities
      .filter(opp => opp.priceDiffPercentage >= this.MIN_PROFIT_THRESHOLD)
      .sort((a, b) => b.priceDiffPercentage - a.priceDiffPercentage);
  }

  private static getTop10(opportunities: ArbitrageOpportunity[]): ArbitrageOpportunity[] {
    return opportunities
      .sort((a, b) => b.priceDiffPercentage - a.priceDiffPercentage)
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
              priceDiffPercentage: priceDiffPercentage1.toNumber()
            });
          }
  
          if (priceDiffPercentage2.greaterThan(this.PRICE_DIFF_THRESHOLD)) {
            opportunities.push({
              type: 'TwoStep',
              path: [pairB, pairA],
              priceDiffPercentage: priceDiffPercentage2.toNumber()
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
    
    // 创建一个 Map 来存储每个代币地址对应的交易对
    const pairMap = new Map<string, PairInfo[]>();
    
    // 填充 pairMap
    for (const pair of pairs) {
      const key1 = pair.tokenA.address;
      const key2 = pair.tokenB.address;
      if (!pairMap.has(key1)) pairMap.set(key1, []);
      if (!pairMap.has(key2)) pairMap.set(key2, []);
      pairMap.get(key1)!.push(pair);
      pairMap.get(key2)!.push(pair);
    }
  
    // 辅助函数：检查是否存在有效的套利机会
    const checkArbitrage = (pairA: PairInfo, pairB: PairInfo, pairC: PairInfo) => {
      // 确保三个交易对形成一个有效的闭环
      if (pairA.tokenB.address !== pairB.tokenA.address ||
          pairB.tokenB.address !== pairC.tokenA.address ||
          pairC.tokenB.address !== pairA.tokenA.address) {
        return;
      }
  
      // 确保三个交易对不全是相同的
      if (pairA.poolAddress === pairB.poolAddress &&
          pairB.poolAddress === pairC.poolAddress) {
        return;
      }
  
      const priceA = toDecimal(pairA.price);
      const priceB = toDecimal(pairB.price);
      const priceC = toDecimal(pairC.price);

      const rate = priceA.times(priceB).times(priceC);
      const priceDiffPercentage = rate.minus(1).times(100);
  
      if (rate.greaterThan(1) && priceDiffPercentage.greaterThan(this.PRICE_DIFF_THRESHOLD)) {
        opportunities.push({
          type: 'Triangular',
          path: [pairA, pairB, pairC],
          priceDiffPercentage: priceDiffPercentage.toNumber()
        });
      }
    };
  
    // 主循环
    for (const pairA of pairs) {
      if (Date.now() - startTime > this.MAX_SEARCH_TIME) break;
  
      const pairsB = pairMap.get(pairA.tokenB.address) || [];
      for (const pairB of pairsB) {
        const pairsC = pairMap.get(pairB.tokenB.address) || [];
        for (const pairC of pairsC) {
          checkArbitrage(pairA, pairB, pairC);
        }
      }
    }
  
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

  // 输出套利机会信息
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
    }
    
    output += `  套利率: ${((opportunity.priceDiffPercentage / 100) + 1).toFixed(4)}\n`;
    output += `  价差百分比: ${opportunity.priceDiffPercentage.toFixed(2)}%\n`;
    
    return output;
  }
}
import { PairInfo } from '../models/PairInfo';
import { config } from '../config/config';
import fs from 'fs';
import path from 'path';
import Decimal from 'decimal.js';

export interface ArbitrageOpportunity {
  type: 'TwoStep' | 'Triangular';
  path: PairInfo[];
  priceDiffPercentage: number;
}

function toDecimal(value: number): Decimal {
  return new Decimal(value);
}

export class ArbitrageDetector {
  private static PRICE_DIFF_THRESHOLD = config.arbitrageDetection.priceDiffThresholdPercent;
  private static MAX_SEARCH_TIME = 55000; // 55秒，留出5秒进行其他操作
  static detectArbitrage(pairs: PairInfo[]): { 
    twoStep: ArbitrageOpportunity[], 
    triangular: ArbitrageOpportunity[],
    twoStepCount: number,
    triangularCount: number
  } {
    const startTime = Date.now();

    // Two-step arbitrage
    const twoStepOpportunities = this.detectTwoStepArbitrage(pairs);

    // Triangular arbitrage
    const triangularOpportunities = this.detectTriangularArbitrage(pairs);

    // Sort and slice top 10 for each type
    const topTwoStep = this.getTop10(twoStepOpportunities);
    const topTriangular = this.getTop10(triangularOpportunities);

    // Log opportunities to separate files
    this.logOpportunitiesToFile(topTwoStep, 'two_step_arbitrage.log');
    this.logOpportunitiesToFile(topTriangular, 'triangular_arbitrage.log');

    return { 
      twoStep: topTwoStep, 
      triangular: topTriangular,
      twoStepCount: twoStepOpportunities.length,
      triangularCount: triangularOpportunities.length
    };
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
  
    opportunities.forEach((opp, index) => {
      logContent += `机会 #${index + 1} (${opp.type === 'Triangular' ? '三角套利' : '两步套利'}):\n`;
      opp.path.forEach((pair, i) => {
        logContent += `  步骤 ${i + 1}: ${pair.dex} ${pair.type}\n`;
        logContent += `    ${pair.tokenA.symbol}(${pair.tokenA.address}) -> ${pair.tokenB.symbol}(${pair.tokenB.address})\n`;
        logContent += `    交易池: ${pair.poolAddress}\n`;
        logContent += `    价格: ${pair.price} (1 ${pair.tokenA.symbol} = ${pair.price} ${pair.tokenB.symbol})\n`;
        logContent += `    流动性: ${pair.liquidity.toFixed(2)}, 24小时交易量: ${pair.volume24h.toFixed(2)}\n`;
      });
      logContent += `  套利率: ${(opp.priceDiffPercentage / 100 + 1).toFixed(4)}\n`;
      logContent += `  价差百分比: ${opp.priceDiffPercentage.toFixed(2)}%\n\n`;
    });
  
    // 读取现有内容
    let existingContent = '';
    if (fs.existsSync(logFile)) {
      existingContent = fs.readFileSync(logFile, 'utf8');
    }
  
    // 只保留最后一次的日志记录
    const logs = existingContent.split('\n\n套利机会').slice(-1);
    
    // 合并新内容
    const finalContent = logContent + (logs.length > 0 ? '\n\n套利机会' + logs[0] : '');
  
    fs.writeFileSync(logFile, finalContent);
  }
}
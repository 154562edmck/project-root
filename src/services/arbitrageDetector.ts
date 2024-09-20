import { PairInfo } from '../models/PairInfo';
import logger from '../utils/logger';
import { config } from '../config/config';

export interface ArbitrageOpportunity {
  pairA: PairInfo;
  pairB: PairInfo;
  priceDiffPercentage: number;
}

export class ArbitrageDetector {
  private static PRICE_DIFF_THRESHOLD = config.arbitrageDetection.priceDiffThresholdPercent;

  static detectArbitragePairs(pairs: PairInfo[]): ArbitrageOpportunity[] {
    const opportunities: ArbitrageOpportunity[] = [];
    const pairMap = new Map<string, PairInfo[]>();
  
    // Group pairs by token addresses
    pairs.forEach(pair => {
      const key = `${pair.tokenA.address}:${pair.tokenB.address}`;
      if (!pairMap.has(key)) {
        pairMap.set(key, []);
      }
      pairMap.get(key)!.push(pair);
    });
  
    // Check for arbitrage opportunities
    pairMap.forEach(groupedPairs => {
      for (let i = 0; i < groupedPairs.length; i++) {
        for (let j = i + 1; j < groupedPairs.length; j++) {
          const pairA = groupedPairs[i];
          const pairB = groupedPairs[j];
  
          // Remove this condition to compare all pairs, including those from the same DEX
          // if (pairA.dex === pairB.dex) continue;
  
          const priceDiffPercentage = Math.abs(pairA.price - pairB.price) / Math.min(pairA.price, pairB.price) * 100;
  
          if (priceDiffPercentage > this.PRICE_DIFF_THRESHOLD) {
            opportunities.push({ pairA, pairB, priceDiffPercentage });
          }
        }
      }
    });

    // Sort opportunities by price difference (descending)
    opportunities.sort((a, b) => b.priceDiffPercentage - a.priceDiffPercentage);

    return opportunities.slice(0, config.arbitrageDetection.topOpportunitiesCount);
  }
}
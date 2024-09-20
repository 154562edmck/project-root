import { EventEmitter } from 'events';
import { DatabaseManager } from '../utils/database';
import { PairInfo } from '../models/PairInfo';
import { getRaydiumPairs, getOrcaPairs } from './pairFetchers';
import logger from '../utils/logger';
import { config } from '../config/config';
import Monitor from '../utils/monitor';
import { ArbitrageDetector, ArbitrageOpportunity } from './arbitrageDetector';

export class DEXMonitor extends EventEmitter {
  private dataManager: DatabaseManager;
  private interval: NodeJS.Timeout | null = null;
  private monitor: Monitor;

  constructor(
    private dbPath: string,
    private pollInterval: number
  ) {
    super();
    this.dataManager = new DatabaseManager(dbPath);
    this.monitor = new Monitor(pollInterval);

    this.monitor.on('healthCheckFailed', (message) => {
      logger.error(`健康检查失败: ${message}`);
      // 这里可以添加更多的处理逻辑，比如发送电子邮件或短信通知
    });

    this.monitor.on(
      'significantPriceChange',
      ({ dex, symbol, oldPrice, newPrice, changePercent }) => {
        logger.warn(
          `检测到显著价格变化: ${dex} ${symbol} 从 ${oldPrice} 变为 ${newPrice} (${changePercent.toFixed(2)}%)`
        );
        // 这里可以添加更多的处理逻辑
      }
    );

    this.monitor.on('dataFetchFailed', ({ dex, error }) => {
      logger.error(`数据获取失败: ${dex}`, error);
      // 这里可以添加更多的处理逻辑
    });
  }

  async start() {
    try {
      await this.updatePairs();
      this.interval = setInterval(this.updatePairs.bind(this), this.pollInterval);
      this.scheduleDataCleaning();
      this.monitor.start();
      logger.info('DEX 监控器成功启动');
    } catch (error) {
      logger.error('启动 DEX 监控器失败:', error);
      this.emit('error', error);
    }
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.monitor.stop();
    try {
      this.dataManager.close();
      logger.info('DEX 监控器已停止');
    } catch (error) {
      logger.error('关闭数据库时出错:', error);
    }
  }

  async updatePairs() {
    try {
      logger.info('开始更新交易对...');
      const [raydiumPairs, orcaPairs] = await Promise.all([
        getRaydiumPairs().catch((error) => {
          this.monitor.alertDataFetchIssue('Raydium', error);
          return [];
        }),
        getOrcaPairs().catch((error) => {
          this.monitor.alertDataFetchIssue('Orca', error);
          return [];
        }),
      ]);

      logger.info(`获取到 ${raydiumPairs.length} 个 Raydium 交易对`);
      logger.info(`获取到 ${orcaPairs.length} 个 Orca 交易对`);

      const allPairs = [...raydiumPairs, ...orcaPairs];
      logger.info(`总交易对数量: ${allPairs.length}`);

      const existingPairs = new Map(this.dataManager.getAllPairs().map((pair) => [pair.id, pair]));

      const newPairs: PairInfo[] = [];
      const updatedPairs: PairInfo[] = [];

      for (const pair of allPairs) {
        const existingPair = existingPairs.get(pair.id);
        if (!existingPair) {
          newPairs.push(pair);
          this.emit('newPair', pair);
        } else if (existingPair.price !== pair.price) {
          updatedPairs.push(pair);
          this.monitor.alertPriceChange(
            pair.dex,
            `${pair.tokenA.symbol}/${pair.tokenB.symbol}`,
            existingPair.price,
            pair.price
          );
          this.emit('priceChange', {
            pair: pair,
            oldPrice: existingPair.price,
            newPrice: pair.price,
          });
        }
      }

      // 批量更新数据库
      this.dataManager.batchUpsertPairs(allPairs);
      this.monitor.updateLastUpdateTime();

      logger.info(`新增 ${newPairs.length} 个交易对，更新 ${updatedPairs.length} 个交易对`);

      // 检测套利机会
      const recentPairs = this.dataManager.getAllPairsWithinTimeWindow(5); // 获取最近5分钟内更新的交易对
      const arbitrageOpportunities = ArbitrageDetector.detectArbitragePairs(recentPairs);

      this.logArbitrageOpportunities(arbitrageOpportunities);

      logger.info('完成更新交易对');
    } catch (error) {
      logger.error('更新交易对时出错:', error);
      this.emit('error', error);
    }
  }

  private formatPrice(price: number): string {
    return price.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 10
    });
  }
  
  private logArbitrageOpportunities(opportunities: ArbitrageOpportunity[]) {
    // ...
  
    opportunities.forEach((opp, index) => {
      logger.info(`
        机会 #${index + 1}:
        代币对: ${opp.pairA.tokenA.symbol}(${opp.pairA.tokenA.address})/${opp.pairA.tokenB.symbol}(${opp.pairA.tokenB.address})
        DEX A: ${opp.pairA.dex} ${opp.pairA.type}, (${opp.pairA.poolAddress})
        价格: ${this.formatPrice(opp.pairA.price)}, 流动性: ${opp.pairA.liquidity.toFixed(2)}, 24h交易量: ${opp.pairA.volume24h.toFixed(2)}
        DEX B: ${opp.pairB.dex} ${opp.pairB.type}, (${opp.pairB.poolAddress})
        价格: ${this.formatPrice(opp.pairB.price)}, 流动性: ${opp.pairB.liquidity.toFixed(2)}, 24h交易量: ${opp.pairB.volume24h.toFixed(2)}
        价差百分比: ${opp.priceDiffPercentage.toFixed(2)}%
      `);
    });
  }

  private scheduleDataCleaning() {
    // 每天执行一次数据清理
    setInterval(
      () => {
        logger.info('开始执行数据清理...');
        this.dataManager.cleanOldData(config.dataRetentionDays);
      },
      24 * 60 * 60 * 1000
    ); // 24小时
  }

  getPairs(): PairInfo[] {
    return this.dataManager.getAllPairs();
  }
}

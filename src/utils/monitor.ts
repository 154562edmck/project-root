import { EventEmitter } from 'events';
import logger from './logger';

class Monitor extends EventEmitter {
  private lastUpdateTime: number = Date.now();
  private updateInterval: number;
  private healthCheckInterval: NodeJS.Timeout | null = null;

  constructor(updateInterval: number) {
    super();
    this.updateInterval = updateInterval;
  }

  start() {
    this.healthCheckInterval = setInterval(() => this.checkHealth(), 60000); // 每分钟检查一次
  }

  stop() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
  }

  updateLastUpdateTime() {
    this.lastUpdateTime = Date.now();
  }

  private checkHealth() {
    const currentTime = Date.now();
    if (currentTime - this.lastUpdateTime > this.updateInterval * 2) {
      logger.error('系统健康检查失败：数据更新已停止');
      this.emit('healthCheckFailed', '数据更新已停止');
    }
  }

  alertPriceChange(dex: string, symbol: string, oldPrice: number, newPrice: number) {
    const changePercent = ((newPrice - oldPrice) / oldPrice) * 100;
    if (Math.abs(changePercent) > 5) {
      // 5% 的价格变动阈值
      logger.warn(
        `价格大幅变动：${dex} ${symbol} 从 ${oldPrice} 变为 ${newPrice} (${changePercent.toFixed(2)}%)`
      );
      this.emit('significantPriceChange', { dex, symbol, oldPrice, newPrice, changePercent });
    }
  }

  alertDataFetchIssue(dex: string, error: Error) {
    logger.error(`数据获取失败：${dex}`, error);
    this.emit('dataFetchFailed', { dex, error });
  }
}

export default Monitor;

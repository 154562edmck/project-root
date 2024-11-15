import { DEXMonitor } from './services/DEXMonitor';
import { config } from './config/config';
import logger from './utils/logger';

async function main() {
  const monitor = new DEXMonitor(config.dbPath, config.updateInterval);

  monitor.on('priceChange', ({ pair, oldPrice, newPrice }) => {
    logger.info(
      `价格变化: ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol} (${pair.type}): ${oldPrice} -> ${newPrice}`
    );
  });

  monitor.on('newPair', (pair) => {
    logger.info(`新交易对: ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol} (${pair.type})`);
  });

  monitor.on('error', (error) => {
    logger.error('DEX 监控器错误:', error);
  });

  try {
    await monitor.start();
    logger.info('DEX 监控器启动成功');
  } catch (error) {
    logger.error('DEX 监控器启动失败:', error);
    process.exit(1);
  }

  process.on('SIGINT', () => {
    logger.info('正在关闭...');
    monitor.stop();
    process.exit(0);
  });
}

main().catch((error) => {
  logger.error('主程序中出现未处理的错误:', error);
  process.exit(1);
});
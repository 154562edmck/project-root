import axios from 'axios';
import { EventEmitter } from 'events';
import Database from 'better-sqlite3';

interface TokenInfo {
  symbol: string;
  address: string;
}

interface PairInfo {
  id: string;
  dex: string;
  type: string;
  tokenA: TokenInfo;
  tokenB: TokenInfo;
  poolAddress: string;
  price: number;
  liquidity: number;
  volume24h: number;
  fee24h: number;
  lastUpdated: Date;
  tickSpacing?: number;
  lpFeeRate?: number;
  protocolFeeRate?: number;
  apr24h?: number;
}

class EnhancedPairDataManager {
  private db: Database.Database;
  private memoryCache: Map<string, PairInfo>;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.memoryCache = new Map();
    this.initDatabase();
  }

  private initDatabase() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pairs (
        id TEXT PRIMARY KEY,
        dex TEXT,
        type TEXT,
        tokenA_symbol TEXT,
        tokenA_address TEXT,
        tokenB_symbol TEXT,
        tokenB_address TEXT,
        poolAddress TEXT,
        price REAL,
        liquidity REAL,
        volume24h REAL,
        fee24h REAL,
        lastUpdated TEXT,
        tickSpacing INTEGER,
        lpFeeRate REAL,
        protocolFeeRate REAL,
        apr24h REAL
      )
    `);
  }

  upsertPair(pair: PairInfo) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO pairs (
        id, dex, type, tokenA_symbol, tokenA_address, tokenB_symbol, tokenB_address,
        poolAddress, price, liquidity, volume24h, fee24h, lastUpdated,
        tickSpacing, lpFeeRate, protocolFeeRate, apr24h
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      pair.id,
      pair.dex,
      pair.type,
      pair.tokenA.symbol,
      pair.tokenA.address,
      pair.tokenB.symbol,
      pair.tokenB.address,
      pair.poolAddress,
      pair.price,
      pair.liquidity,
      pair.volume24h,
      pair.fee24h,
      pair.lastUpdated.toISOString(),
      pair.tickSpacing,
      pair.lpFeeRate,
      pair.protocolFeeRate,
      pair.apr24h
    );

    this.memoryCache.set(pair.id, pair);
  }

  getPair(id: string): PairInfo | null {
    if (this.memoryCache.has(id)) {
      return this.memoryCache.get(id)!;
    }

    const stmt = this.db.prepare('SELECT * FROM pairs WHERE id = ?');
    const row = stmt.get(id);
    return row ? this.rowToPairInfo(row) : null;
  }

  getAllPairs(page: number = 1, pageSize: number = 50): PairInfo[] {
    const offset = (page - 1) * pageSize;
    const stmt = this.db.prepare(`
      SELECT * FROM pairs 
      ORDER BY liquidity DESC 
      LIMIT ? OFFSET ?
    `);
    return stmt.all(pageSize, offset).map(this.rowToPairInfo);
  }

  cleanOldData(daysOld: number = 30) {
    const stmt = this.db.prepare(`
      DELETE FROM pairs 
      WHERE lastUpdated < datetime('now', '-' || ? || ' days')
    `);
    stmt.run(daysOld);
  }

  close() {
    this.db.close();
  }

  private rowToPairInfo(row: any): PairInfo {
    return {
      id: row.id,
      dex: row.dex,
      type: row.type,
      tokenA: { symbol: row.tokenA_symbol, address: row.tokenA_address },
      tokenB: { symbol: row.tokenB_symbol, address: row.tokenB_address },
      poolAddress: row.poolAddress,
      price: row.price,
      liquidity: row.liquidity,
      volume24h: row.volume24h,
      fee24h: row.fee24h,
      lastUpdated: new Date(row.lastUpdated),
      tickSpacing: row.tickSpacing,
      lpFeeRate: row.lpFeeRate,
      protocolFeeRate: row.protocolFeeRate,
      apr24h: row.apr24h,
    };
  }
}

async function getRaydiumPairs(): Promise<PairInfo[]> {
  const pageSize = 1000;
  let page = 1;
  const maxPages = 100; // 设置最大页数限制
  let allPairs: PairInfo[] = [];
  const liquidityThreshold = 10000;
  const seenIds = new Set<string>();

  try {
    while (page <= maxPages) {
      console.log(`Fetching Raydium pairs page ${page}...`);
      const response = await axios.get('https://api-v3.raydium.io/pools/info/list', {
        params: {
          poolType: 'all',
          poolSortField: 'liquidity',
          sortType: 'desc',
          pageSize: pageSize,
          page: page,
        },
      });

      console.log(`Received response for page ${page}`);

      if (response.data && response.data.data && Array.isArray(response.data.data.data)) {
        const newPairs = response.data.data.data
          .map(
            (pool: any): PairInfo => ({
              id: pool.id,
              dex: 'Raydium',
              type: pool.type,
              tokenA: {
                symbol: pool.mintA.symbol,
                address: pool.mintA.address,
              },
              tokenB: {
                symbol: pool.mintB.symbol,
                address: pool.mintB.address,
              },
              poolAddress: pool.id,
              price: pool.price,
              liquidity: pool.tvl,
              volume24h: pool.day.volume,
              fee24h: pool.day.volumeFee,
              lastUpdated: new Date(),
              lpFeeRate: pool.feeRate,
              apr24h: pool.day.apr,
            })
          )
          .filter(
            (pair: PairInfo) => pair.liquidity >= liquidityThreshold && !seenIds.has(pair.id)
          );

        newPairs.forEach((pair: PairInfo) => seenIds.add(pair.id));
        allPairs = allPairs.concat(newPairs);

        console.log(`Fetched ${newPairs.length} new pairs from page ${page} after filtering`);
        if (newPairs.length > 0) {
          console.log(`Last pair liquidity: ${newPairs[newPairs.length - 1].liquidity}`);
        }

        if (newPairs.length === 0 || newPairs.length < pageSize) {
          console.log(
            'Reached the end of new data or all remaining pairs are below liquidity threshold'
          );
          break;
        }

        page++;
      } else {
        console.log(`No valid data found in Raydium API response for page ${page}`);
        break;
      }
    }

    console.log(`Total unique Raydium pairs fetched: ${allPairs.length}`);
    return allPairs;
  } catch (error) {
    console.error('Error fetching Raydium pairs:', error);
    return allPairs;
  }
}

async function getOrcaPairs(): Promise<PairInfo[]> {
  const liquidityThreshold = 10000;
  try {
    console.log('Fetching Orca pairs...');
    const response = await axios.get('https://api.mainnet.orca.so/v1/whirlpool/list');
    const whirlpools: any[] = response.data.whirlpools;

    const filteredPairs = whirlpools
      .map(
        (pool): PairInfo => ({
          id: pool.address,
          dex: 'Orca',
          type: 'Whirlpool',
          tokenA: {
            symbol: pool.tokenA.symbol,
            address: pool.tokenA.mint,
          },
          tokenB: {
            symbol: pool.tokenB.symbol,
            address: pool.tokenB.mint,
          },
          poolAddress: pool.address,
          price: pool.price,
          liquidity: pool.tvl,
          volume24h: pool.volume.day,
          fee24h: pool.volume.day * (pool.lpFeeRate + pool.protocolFeeRate),
          lastUpdated: new Date(),
          tickSpacing: pool.tickSpacing,
          lpFeeRate: pool.lpFeeRate,
          protocolFeeRate: pool.protocolFeeRate,
          apr24h: pool.feeApr.day,
        })
      )
      .filter((pair) => pair.liquidity >= liquidityThreshold);

    console.log(`Fetched ${filteredPairs.length} Orca pairs after filtering`);
    if (filteredPairs.length > 0) {
      console.log(`Last Orca pair liquidity: ${filteredPairs[filteredPairs.length - 1].liquidity}`);
    }

    return filteredPairs;
  } catch (error) {
    console.error('Error fetching Orca pairs:', error);
    return [];
  }
}

function filterPairs(pair: PairInfo): boolean {
  return pair.liquidity > 10000;
}

class DEXMonitor extends EventEmitter {
  private dataManager: EnhancedPairDataManager;
  private interval: NodeJS.Timeout | null = null;

  constructor(
    private dbPath: string,
    private pollInterval: number = 60000
  ) {
    super();
    this.dataManager = new EnhancedPairDataManager(dbPath);
  }

  async start() {
    await this.updatePairs();
    this.interval = setInterval(this.updatePairs.bind(this), this.pollInterval);
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.dataManager.close();
  }

  private async updatePairs() {
    try {
      console.log('Starting to update pairs...');
      const raydiumPairs = await getRaydiumPairs();
      console.log(`Fetched ${raydiumPairs.length} Raydium pairs`);

      const orcaPairs = await getOrcaPairs();
      console.log(`Fetched ${orcaPairs.length} Orca pairs`);

      const allPairs = [...raydiumPairs, ...orcaPairs];
      console.log(`Total pairs: ${allPairs.length}`);

      for (const newPair of allPairs) {
        const existingPair = this.dataManager.getPair(newPair.id);
        if (existingPair) {
          if (existingPair.price !== newPair.price) {
            this.emit('priceChange', {
              pair: newPair,
              oldPrice: existingPair.price,
              newPrice: newPair.price,
            });
          }
        } else {
          this.emit('newPair', newPair);
        }
        this.dataManager.upsertPair(newPair);
      }

      console.log('Finished updating pairs');
    } catch (error) {
      console.error('Error in updatePairs:', error);
    }
  }

  getPairs(page: number = 1, pageSize: number = 50): PairInfo[] {
    return this.dataManager.getAllPairs(page, pageSize);
  }
}

// 使用示例
const monitor = new DEXMonitor('dex_pairs.db', 60000); // 每60秒更新一次

monitor.on('priceChange', ({ pair, oldPrice, newPrice }) => {
  console.log(
    `价格变化: ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol} (${pair.type}): ${oldPrice} -> ${newPrice}`
  );
});

monitor.on('newPair', (pair) => {
  console.log(`新交易对: ${pair.dex} ${pair.tokenA.symbol}/${pair.tokenB.symbol} (${pair.type})`);
});

monitor.start();

// 获取所有交易对信息的示例
setInterval(() => {
  const allPairs = monitor.getPairs();
  console.log(`总交易对数量: ${allPairs.length}`);
  // 这里可以添加您的套利逻辑
}, 60000); // 每分钟检查一次

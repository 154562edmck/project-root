import Database from 'better-sqlite3';
import { PairInfo } from '../models/PairInfo';
import logger from './logger';

export class DatabaseManager {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.initDatabase();
  }

  private initDatabase() {
    // 保留原有的表结构，但添加 lastUpdated 字段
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

    // 添加索引以优化查询性能
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tokens ON pairs(tokenA_address, tokenB_address);
      CREATE INDEX IF NOT EXISTS idx_lastUpdated ON pairs(lastUpdated);
    `);
  }

  // 批量插入或更新交易对
  batchUpsertPairs(pairs: PairInfo[]) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO pairs (
        id, dex, type, tokenA_symbol, tokenA_address, tokenB_symbol, tokenB_address,
        poolAddress, price, liquidity, volume24h, fee24h, lastUpdated,
        tickSpacing, lpFeeRate, protocolFeeRate, apr24h
      ) VALUES (
        @id, @dex, @type, @tokenASymbol, @tokenAAddress, @tokenBSymbol, @tokenBAddress,
        @poolAddress, @price, @liquidity, @volume24h, @fee24h, @lastUpdated,
        @tickSpacing, @lpFeeRate, @protocolFeeRate, @apr24h
      )
    `);

    const batchInsert = this.db.transaction((pairs: PairInfo[]) => {
      for (const pair of pairs) {
        stmt.run({
          id: pair.id,
          dex: pair.dex,
          type: pair.type,
          tokenASymbol: pair.tokenA.symbol,
          tokenAAddress: pair.tokenA.address,
          tokenBSymbol: pair.tokenB.symbol,
          tokenBAddress: pair.tokenB.address,
          poolAddress: pair.poolAddress,
          price: pair.price,
          liquidity: pair.liquidity,
          volume24h: pair.volume24h,
          fee24h: pair.fee24h,
          lastUpdated: pair.lastUpdated.toISOString(),
          tickSpacing: pair.tickSpacing,
          lpFeeRate: pair.lpFeeRate,
          protocolFeeRate: pair.protocolFeeRate,
          apr24h: pair.apr24h,
        });
      }
    });

    batchInsert(pairs);
  }

  getPair(id: string): PairInfo | null {
    const stmt = this.db.prepare('SELECT * FROM pairs WHERE id = ?');
    const row = stmt.get(id);
    return row ? this.rowToPairInfo(row) : null;
  }

  getAllPairs(): PairInfo[] {
    const stmt = this.db.prepare('SELECT * FROM pairs');
    return stmt.all().map(this.rowToPairInfo);
  }
  
  getAllPairsWithinTimeWindow(minutes: number): PairInfo[] {
    const stmt = this.db.prepare(`
      SELECT * FROM pairs
      WHERE lastUpdated > datetime('now', '-' || ? || ' minutes')
    `);
    return stmt.all(minutes).map(this.rowToPairInfo);
  }

  // 数据清理功能
  cleanOldData(daysOld: number) {
    const stmt = this.db.prepare(`
      DELETE FROM pairs 
      WHERE lastUpdated < datetime('now', '-' || ? || ' days')
    `);
    const result = stmt.run(daysOld);
    logger.info(`清理了 ${result.changes} 条旧数据`);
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

  close() {
    this.db.close();
  }
}

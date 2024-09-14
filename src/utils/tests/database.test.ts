import { DatabaseManager } from '../database';
import { PairInfo } from '../../models/PairInfo';

describe('DatabaseManager', () => {
  let dbManager: DatabaseManager;

  beforeEach(() => {
    dbManager = new DatabaseManager(':memory:'); // 使用内存数据库进行测试
  });

  afterEach(() => {
    dbManager.close();
  });

  test('should insert and retrieve a pair', () => {
    const testPair: PairInfo = {
      id: 'test-pair',
      dex: 'TestDEX',
      type: 'TestType',
      tokenA: { symbol: 'TESTA', address: 'address-a' },
      tokenB: { symbol: 'TESTB', address: 'address-b' },
      poolAddress: 'pool-address',
      price: 1.23,
      liquidity: 1000000,
      volume24h: 500000,
      fee24h: 1000,
      lastUpdated: new Date(),
      tickSpacing: 1,
      lpFeeRate: 0.003,
      protocolFeeRate: 0.001,
      apr24h: 0.05,
    };

    dbManager.batchUpsertPairs([testPair]);
    const retrievedPair = dbManager.getPair(testPair.id);

    expect(retrievedPair).toBeDefined();
    expect(retrievedPair?.id).toBe(testPair.id);
    expect(retrievedPair?.price).toBe(testPair.price);
  });

  test('should update an existing pair', () => {
    const initialPair: PairInfo = {
      id: 'test-pair',
      dex: 'TestDEX',
      type: 'TestType',
      tokenA: { symbol: 'TESTA', address: 'address-a' },
      tokenB: { symbol: 'TESTB', address: 'address-b' },
      poolAddress: 'pool-address',
      price: 1.23,
      liquidity: 1000000,
      volume24h: 500000,
      fee24h: 1000,
      lastUpdated: new Date(),
      tickSpacing: 1,
      lpFeeRate: 0.003,
      protocolFeeRate: 0.001,
      apr24h: 0.05,
    };

    dbManager.batchUpsertPairs([initialPair]);

    const updatedPair: PairInfo = { ...initialPair, price: 1.45 };
    dbManager.batchUpsertPairs([updatedPair]);

    const retrievedPair = dbManager.getPair(initialPair.id);
    expect(retrievedPair?.price).toBe(1.45);
  });
});

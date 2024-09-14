import { DEXMonitor } from '../DEXMonitor';
import { DatabaseManager } from '../../utils/database';
import * as pairFetchers from '../pairFetchers';

jest.mock('../../utils/database');
jest.mock('../pairFetchers');

describe('DEXMonitor', () => {
  let dexMonitor: DEXMonitor;
  const mockDbPath = ':memory:';
  const mockPollInterval = 1000;

  beforeEach(() => {
    jest.resetAllMocks();
    dexMonitor = new DEXMonitor(mockDbPath, mockPollInterval);
  });

  test('should update pairs and emit events', async () => {
    const mockRaydiumPairs = [
      { id: 'raydium1', dex: 'Raydium', price: 1.0 },
      { id: 'raydium2', dex: 'Raydium', price: 2.0 },
    ];
    const mockOrcaPairs = [
      { id: 'orca1', dex: 'Orca', price: 3.0 },
      { id: 'orca2', dex: 'Orca', price: 4.0 },
    ];

    (pairFetchers.getRaydiumPairs as jest.Mock).mockResolvedValue(mockRaydiumPairs);
    (pairFetchers.getOrcaPairs as jest.Mock).mockResolvedValue(mockOrcaPairs);

    const mockGetAllPairs = jest.fn().mockReturnValue([]);
    const mockBatchUpsertPairs = jest.fn();
    (DatabaseManager as jest.Mock).mockImplementation(() => ({
      getAllPairs: mockGetAllPairs,
      batchUpsertPairs: mockBatchUpsertPairs,
    }));

    const newPairSpy = jest.fn();
    const priceChangeSpy = jest.fn();
    dexMonitor.on('newPair', newPairSpy);
    dexMonitor.on('priceChange', priceChangeSpy);

    await dexMonitor.start();

    expect(pairFetchers.getRaydiumPairs).toHaveBeenCalled();
    expect(pairFetchers.getOrcaPairs).toHaveBeenCalled();
    expect(mockBatchUpsertPairs).toHaveBeenCalledWith([...mockRaydiumPairs, ...mockOrcaPairs]);
    expect(newPairSpy).toHaveBeenCalledTimes(4);
    expect(priceChangeSpy).not.toHaveBeenCalled();

    // 清理
    dexMonitor.stop();
  });
});

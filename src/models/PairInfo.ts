export interface TokenInfo {
  symbol: string;
  address: string;
}

export interface PairInfo {
  id: string;
  dex: string;
  type: string;
  protocolId?: string;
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

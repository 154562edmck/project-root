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
  
  // Orca Whirlpool特有字段，表示token储备量
  tokenBalanceA?: string | number;
  tokenBalanceB?: string | number;
  
  // Raydium特有字段，表示token储备量
  mintAmountA?: number;
  mintAmountB?: number;
  
  // 其他可能的字段，用于捕获各协议的不同储备量表示
  [key: string]: any;
}

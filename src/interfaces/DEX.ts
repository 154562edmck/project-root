import { PairInfo } from '../models/PairInfo';

export interface DEX {
  name: string;
  getPairs(): Promise<PairInfo[]>;
}
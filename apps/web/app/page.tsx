import Terminal from './terminal';
import { CoinGeckoProvider } from './coingecko-market';
export default function Page() { return <CoinGeckoProvider><Terminal /></CoinGeckoProvider>; }

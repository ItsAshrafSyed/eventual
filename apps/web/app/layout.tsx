import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Eventual · Trade your thesis, not just price.', description: 'Research how markets react to changing prediction odds, build and backtest your strategy, and let Eventual execute it automatically within your approved limits.' };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}

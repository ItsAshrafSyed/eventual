import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Eventual · Trade on what happens next', description: 'Combine prediction-market odds and live prices into automated perpetual trading strategies.' };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}

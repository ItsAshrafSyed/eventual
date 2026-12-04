import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Eventual · Trade your thesis', description: 'A programmable thesis layer for Phoenix perpetuals. Prediction signals, precise conditions, and accountable execution.' };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}

export function marketLabel(market: { title: string; eventTitle?: string | null }): string {
  return market.eventTitle && market.eventTitle !== market.title
    ? `${market.title} · ${market.eventTitle}`
    : market.title;
}

export function researchOutcomeLabel(market: { marketId: string; title: string; status: string; closeTime?: number | null }, peers: { marketId: string; title: string; status: string; closeTime?: number | null }[], now: number): string {
  const active = market.status === 'open' && (!market.closeTime || market.closeTime * 1000 > now);
  const closing = market.closeTime ? new Date(market.closeTime * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'Date unavailable';
  const duplicate = peers.some(peer => peer.marketId !== market.marketId && peer.title === market.title &&
    (peer.closeTime ? new Date(peer.closeTime * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'Date unavailable') === closing &&
    (peer.status === 'open' && (!peer.closeTime || peer.closeTime * 1000 > now)) === active);
  return `${market.title} · ${closing} UTC · ${active ? 'Active' : 'Historical · research only'}${duplicate ? ` · ${market.marketId}` : ''}`;
}

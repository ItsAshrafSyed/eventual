export function marketLabel(market: { title: string; eventTitle?: string | null }): string {
  return market.eventTitle && market.eventTitle !== market.title
    ? `${market.eventTitle} · ${market.title}`
    : market.title;
}

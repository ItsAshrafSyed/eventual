const titles: Record<string, string> = {
  WALLET_AUTHENTICATED: 'Wallet signed in',
  THESIS_DRAFT_CREATED: 'Thesis draft saved',
  INDEX_VERSION_CREATED: 'Index version saved',
  POLICY_AUTHORIZED: 'Execution policy authorized',
  ACCOUNT_RESERVED: 'Thesis accounts reserved',
  ARM_BLOCKED: 'Activation blocked',
  EXECUTION_BLOCKED: 'Execution blocked',
  NATIVE_POSITION_ATTENTION: 'Position needs attention',
  NATIVE_AUTHORITY_ATTENTION: 'Delegation needs attention',
  OWNER_REVOCATION_PAUSED: 'Execution paused for revocation',
  OWNER_OPERATION_PREPARED: 'Owner operation ready for review',
  OWNER_OPERATION_SIGNED_REVIEW_ONLY: 'Owner operation signed for review',
  ORDER_PREPARED: 'Order prepared',
  ORDER_RECONCILED: 'Order reconciled',
  THESIS_ARMED_LOCAL_NATIVE: 'Local simulation activated',
};

export function activitySummary(kind: string, detail: unknown): { title: string; detail: string | null } {
  const title = titles[kind] ?? kind.replaceAll('_', ' ').toLowerCase().replace(/^./u, value => value.toUpperCase());
  if (!detail || typeof detail !== 'object') return { title, detail: null };
  if ('reason' in detail && typeof detail.reason === 'string') return { title, detail: detail.reason.slice(0, 500) };
  if (kind === 'THESIS_DRAFT_CREATED' && 'name' in detail && typeof detail.name === 'string') return { title, detail: detail.name };
  if (kind === 'INDEX_VERSION_CREATED' && 'version' in detail && typeof detail.version === 'number') return { title, detail: `Version ${detail.version}` };
  if (kind === 'POLICY_AUTHORIZED' && 'version' in detail && typeof detail.version === 'number') return { title, detail: `Policy version ${detail.version}` };
  return { title, detail: null };
}

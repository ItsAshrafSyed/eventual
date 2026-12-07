import "./how-it-works.css";

const steps = [
  { title: "Discover signals", description: "Explore Jupiter prediction markets and Phoenix perpetuals.", detail: "Prediction odds + live prices", path: "m21 3-7 18-4-7-7-4 18-7ZM10 14l5-5" },
  { title: "Build an index", description: "Optionally combine 2–4 prediction markets into a weighted signal.", detail: "YES / NO · custom weights", path: "M4 19V9m8 10V4m8 15v-7M2 21h20" },
  { title: "Create a thesis", description: "Define a position, entry and exit conditions, with optional add/trim rules.", detail: "Position → conditions → limits", path: "M5 3h14v18H5zM8 7h8M8 11h8M8 15h5" },
  { title: "Authorize and fund", description: "Review risk limits, deposit USDC and approve trading delegation.", detail: "Your wallet approves each step", path: "m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6" },
  { title: "Activate and monitor", description: "Follow condition evaluations, positions and execution history.", detail: "Monitor → execute → reconcile", path: "M3 12h4l3-8 4 16 3-8h4" },
];

export function HowItWorks({ onDemo, onCreate }: { onDemo: () => void; onCreate: () => void }) {
  return <section className="how-it-works" aria-label="How Eventual works">
    <header className="how-intro"><span className="eyebrow">HOW IT WORKS</span><h1>From conviction to execution.</h1><p>Turn real-world probabilities into a thesis that can trade for you.</p></header>
    <ol className="how-journey">{steps.map((step, index) => <li key={step.title}><div className="how-step-symbol"><span>{String(index + 1).padStart(2, "0")}</span><svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={step.path} /></svg></div><h2>{step.title}</h2><p>{step.description}</p><small>{step.detail}</small></li>)}</ol>
    <div className="how-details"><section className="how-navigation"><h2>Find your way</h2><dl><div><dt>Overview</dt><dd>Live signals, active theses and portfolio.</dd></div><div><dt>Theses</dt><dd>Strategies, prediction indexes and execution history.</dd></div><div><dt>Explore</dt><dd>Perpetual markets and prediction signals.</dd></div></dl></section>
      <section className="how-control"><h2>You stay in control</h2><ul><li><strong>Wallet offline.</strong> After authorization and activation, monitoring and delegated execution are designed to continue without your wallet connected.</li><li><strong>Revocable access.</strong> Pause in Eventual; revoke native access with a confirmed wallet transaction. Only your wallet can withdraw. Disconnecting does not revoke. Open positions need attention after revocation.</li><li><strong>Defined limits.</strong> Eventual’s backend enforces your signed policy. Native Phoenix permissions are broader, including trading and collateral transfers between your accounts.</li><li><strong>Protected execution.</strong> Stale signals block trades. Exits and trims are reduce-only and cannot increase a position.</li></ul></section></div>
    <section className="how-verification"><span className="eyebrow">WHAT IS VERIFIED</span><div><p><strong>Browser demo</strong><span>Illustrative signals, prices and fills. No funds or transactions.</span></p><p><strong>Native simulation</strong><span>Wallet setup, delegated trades and reconciliation verified in an isolated Phoenix VM.</span></p><p><strong>Live execution</strong><span>A funded mainnet journey remains unverified. Wallet authorization, USDC funding and delegation are required.</span></p></div></section>
    <footer className="how-actions"><button className="primary-button" onClick={onDemo}>Try interactive demo <span aria-hidden="true">↗</span></button><button className="secondary-button" onClick={onCreate}>Create thesis <span aria-hidden="true">+</span></button></footer>
  </section>;
}

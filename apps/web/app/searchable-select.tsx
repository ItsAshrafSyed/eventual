"use client";
import { useId, useRef, useState } from "react";
import { AssetIcon } from "./asset-icon";

export function SearchableSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string; detail?: string; symbol?: string; category?: string; imageUrl?: string | null }[]; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const selected = options.find(option => option.value === value);
  const categories = [...new Set(options.flatMap(option => option.category ? [option.category] : []))];
  const visible = options.filter(option => (category === "All" || category === option.category) && `${option.label} ${option.detail ?? ""}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="searchable-select" onKeyDown={event => { if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <button ref={trigger} className="source-choice" type="button" aria-label={`${label}: ${selected?.label ?? "Select a source"}`} aria-expanded={open} aria-controls={id} onClick={() => { setOpen(!open); setQuery(""); setCategory("All"); }}>{selected?.symbol && <AssetIcon symbol={selected.symbol} category={selected.category} imageUrl={selected.imageUrl} size={24} />}<span>{selected?.label ?? "Select a source"}</span><span aria-hidden="true">⌄</span></button>
    {open && <div className="source-options" id={id}><input name="signal-search" type="search" autoFocus aria-label={`Search ${label}`} placeholder="Search…" value={query} onChange={event => setQuery(event.target.value)} />{categories.length > 1 && <div className="category-tabs" aria-label={`${label} categories`}>{["All", ...categories].map(value => <button type="button" key={value} aria-pressed={category === value} onClick={() => setCategory(value)}>{value}</button>)}</div>}<div>{visible.map(option => <button type="button" key={option.value} aria-pressed={value === option.value} onClick={() => { onChange(option.value); close(); }}>{option.symbol && <AssetIcon symbol={option.symbol} category={option.category} imageUrl={option.imageUrl} size={24} />}<span>{option.label}{option.detail && <small>{option.detail}</small>}</span>{value === option.value && <span aria-hidden="true">✓</span>}</button>)}{!visible.length && <p>No matching sources.</p>}</div></div>}
  </div>;
}

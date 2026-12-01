import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { Check, Image, LoaderCircle, RotateCcw, X } from "lucide-react";
import {
  getCardByName,
  getCardPrintings,
  setPreferredCardPrinting,
  type CardPrinting,
  type CardRecord
} from "../../infrastructure/cardDatabase";

export function useCardRecord(name: string) {
  const [record, setRecord] = useState<CardRecord | null>(null);
  useEffect(() => {
    let active = true, request = 0;
    function load() {
      const current = ++request;
      if (!name) setRecord(null);
      else void getCardByName(name).then((value) => { if (active && current === request) setRecord(value); });
    }
    function artworkChanged(event: Event) {
      if ((event as CustomEvent<string>).detail === name.toLocaleLowerCase()) load();
    }
    load();
    window.addEventListener("novatable:artwork-changed", artworkChanged);
    window.addEventListener("novatable:card-catalog-changed", load);
    return () => {
      active = false;
      window.removeEventListener("novatable:artwork-changed", artworkChanged);
      window.removeEventListener("novatable:card-catalog-changed", load);
    };
  }, [name]);
  return record?.nameLower === name.toLocaleLowerCase() ? record : null;
}

export function useCardArtworkMenu() {
  const [menu, setMenu] = useState<{ name: string; source: HTMLElement; x: number; y: number; picking: boolean } | null>(null);
  const change = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (menu && !menu.picking) change.current?.focus(); }, [menu]);
  function close() { menu?.source.focus({ preventScroll: true }); setMenu(null); }
  function openArtworkMenu(name: string, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    if ("key" in event && event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    if (!name || name === "Face down") return;
    const source = event.currentTarget;
    const rect = source.getBoundingClientRect();
    setMenu({ name, source, x: "clientX" in event && event.clientX ? event.clientX : rect.left,
      y: "clientY" in event && event.clientY ? event.clientY : rect.bottom, picking: false });
  }
  return { openArtworkMenu, artworkOverlay: menu && (menu.picking
    ? <CardArtworkPicker key={menu.name} cardName={menu.name} onClose={close} />
    : <div className="artwork-menu-layer" onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}
      onContextMenu={(event) => { event.preventDefault(); if (event.target === event.currentTarget) close(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); close(); }
      }}>
      <div className="artwork-context card-context-menu" role="menu" aria-label={`Artwork for ${menu.name}`}
        style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 246)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 60)) }}>
        <button ref={change} type="button" role="menuitem" onClick={() => setMenu({ ...menu, picking: true })}>Change artwork… <Image size={15} aria-hidden="true" /></button>
      </div>
    </div>) };
}

export function CommanderArtwork({ name, compact = false }: { name: string; compact?: boolean }) {
  const card = useCardRecord(name);
  return <span className={`commander-artwork ${compact ? "is-compact" : ""}`}>
    {card?.imageUrl ? <img src={card.imageUrl} alt={name} /> : <><Image size={compact ? 15 : 24} /><small>{name}</small></>}
  </span>;
}

export function CardArtworkPicker({ cardName, onClose, onSelect }: { cardName: string; onClose: () => void; onSelect?: (printing: CardPrinting | null) => void }) {
  const current = useCardRecord(cardName);
  const [printings, setPrintings] = useState<CardPrinting[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    void getCardPrintings(cardName).then((cards) => { if (active) setPrintings(cards); }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cardName]);

  return <div className="artwork-picker-backdrop" role="dialog" aria-modal="true" aria-label={`Choose artwork for ${cardName}`}
    onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); onClose(); }
      if (event.key === "Tab") {
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
        if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons[buttons.length - 1]?.focus(); }
        else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) { event.preventDefault(); buttons[0]?.focus(); }
      }
    }}>
    <section className="artwork-picker">
      <header><div><span className="kicker">Card appearance</span><h2>{cardName}</h2><p>Choose a printing for this card. Your preference is saved on this device.</p></div><button ref={closeButton} onClick={onClose} aria-label="Close artwork picker"><X size={18} /></button></header>
      <div className="artwork-picker-actions"><button onClick={() => { setPreferredCardPrinting(cardName, null); onSelect?.(null); onClose(); }}><RotateCcw size={14} />Use default artwork</button><span>{printings.length ? `${printings.length} printings` : "Official printings"}</span></div>
      {loading && <div className="artwork-picker-status"><LoaderCircle className="spin" size={24} />Loading editions and artwork…</div>}
      {error && <div className="inline-error">{error}</div>}
      {!loading && !error && <div className="artwork-grid">{printings.map((printing) => <button className={current?.printingId === printing.printingId ? "is-current" : ""} key={printing.printingId} onClick={() => { setPreferredCardPrinting(cardName, printing); onSelect?.(printing); onClose(); }}>
        <img src={printing.imageUrl!} alt={`${cardName} — ${printing.setName}`} loading="lazy" />
        <span><strong>{printing.setName}</strong><small>{printing.setCode} · #{printing.collectorNumber}{printing.releasedAt ? ` · ${printing.releasedAt.slice(0, 4)}` : ""}</small><i>{printing.artist}</i></span>
        {current?.printingId === printing.printingId && <b><Check size={12} />Selected</b>}
      </button>)}</div>}
    </section>
  </div>;
}

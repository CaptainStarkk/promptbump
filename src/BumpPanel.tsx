import { useState } from "react";
import { fixModel } from "./firebase";
import {
  mask,
  mergeItems,
  PLACEHOLDER_NOTE,
  segmentOriginal,
  TYPE_LABEL,
  type PiiItem,
} from "./pii";

interface Props {
  original: string;
  items: PiiItem[];
  onItemsChange: (items: PiiItem[]) => void;
  nanoReady: boolean;
  busy: boolean;
  onAskGemini: (maskedPrompt: string) => void;
  onRestorePasted: (maskedPrompt: string, pastedAnswer: string) => void;
  onClose: () => void;
}

export function BumpPanel({
  original,
  items,
  onItemsChange,
  nanoReady,
  busy,
  onAskGemini,
  onRestorePasted,
  onClose,
}: Props) {
  const [manual, setManual] = useState("");
  const [instruction, setInstruction] = useState("");
  const [fixNote, setFixNote] = useState("");
  const [fixing, setFixing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pasted, setPasted] = useState("");

  const masked = mask(original, items);
  const cloudPrompt = `${PLACEHOLDER_NOTE}\n\n${masked}`;
  const hiddenCount = items.filter((i) => i.hidden).length;

  function toggle(text: string) {
    onItemsChange(items.map((i) => (i.text === text ? { ...i, hidden: !i.hidden } : i)));
  }

  function hideManual() {
    const value = manual.trim();
    if (!value || !original.includes(value)) {
      setFixNote(`Couldn't find "${value}" in your message.`);
      return;
    }
    onItemsChange(mergeItems(items, [{ text: value, type: "other", source: "you" }]));
    setManual("");
    setFixNote("");
  }

  function pickSelection() {
    const selected = window.getSelection()?.toString().trim();
    if (selected) setManual(selected);
  }

  async function applyInstruction() {
    const said = instruction.trim();
    if (!said) return;
    setFixing(true);
    setFixNote("");
    try {
      const list = items
        .map((i) => `${i.tag}: ${i.text} (${i.hidden ? "currently hidden" : "currently sent"})`)
        .join("\n");
      const prompt = `You help a user choose which private details to hide before a message is sent to a cloud AI.

Original message:
"""
${original}
"""

Detected items (tag: text):
${list || "(none)"}

User instruction: "${said}"

Return JSON with:
- "hide": tags of detected items the user wants hidden
- "send": tags of detected items the user is fine sending as they are
- "add": exact phrases copied from the original message that the user wants hidden and that are not in the list yet
Use empty lists when nothing applies.`;
      const result = await fixModel.generateContent(prompt);
      const change = JSON.parse(result.response.text()) as { hide?: string[]; send?: string[]; add?: string[] };

      // Apply in code, and only what we can verify.
      const findItem = (ref: string) => {
        const r = ref.trim().replace(/^\[|\]$/g, "").toUpperCase();
        return items.find((i) => i.tag.slice(1, -1) === r || i.text.toLowerCase() === ref.trim().toLowerCase());
      };
      const toHide = new Set((change.hide ?? []).map(findItem).filter(Boolean).map((i) => i!.text));
      const toSend = new Set((change.send ?? []).map(findItem).filter(Boolean).map((i) => i!.text));
      const toAdd = (change.add ?? []).map((t) => t.trim()).filter((t) => t.length >= 2 && original.includes(t));

      let next = items.map((i) =>
        toSend.has(i.text) ? { ...i, hidden: false } : toHide.has(i.text) ? { ...i, hidden: true } : i,
      );
      next = mergeItems(next, toAdd.map((text) => ({ text, type: "other" as const, source: "you" as const })));
      onItemsChange(next);

      const parts = [
        toAdd.length && `now hiding ${toAdd.map((t) => `"${t}"`).join(", ")}`,
        toHide.size && `hiding ${[...toHide].map((t) => `"${t}"`).join(", ")}`,
        toSend.size && `sending ${[...toSend].map((t) => `"${t}"`).join(", ")} as is`,
      ].filter(Boolean);
      setFixNote(parts.length ? `Done on your device: ${parts.join("; ")}.` : "I couldn't match that to anything in your message. Try quoting the exact words.");
      setInstruction("");
    } catch (e) {
      setFixNote(`On-device AI couldn't apply that: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setFixing(false);
    }
  }

  async function copyForOtherAi() {
    await navigator.clipboard.writeText(cloudPrompt);
    setCopied(true);
  }

  return (
    <aside className="bump">
      <header className="bump-head">
        <div>
          <h2>Bump mode</h2>
          <p>Pause and check. Nothing leaves your device until you press a button below.</p>
        </div>
        <button className="icon" onClick={onClose} aria-label="Close Bump mode">
          ×
        </button>
      </header>

      <section>
        <h3>Private details found ({items.length})</h3>
        {items.length === 0 && <p className="muted">Nothing found. Select text below to hide it yourself.</p>}
        <ul className="items">
          {items.map((i) => (
            <li key={i.text}>
              <div>
                <span className="type">{TYPE_LABEL[i.type]}</span>
                <span className="value">{i.text}</span>
                <span className="src">found by {i.source}</span>
              </div>
              <button className={i.hidden ? "chip hidden" : "chip sent"} onClick={() => toggle(i.text)}>
                {i.hidden ? `Hidden as ${i.tag}` : "Will be sent"}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>Hide something else</h3>
        <p className="original" onMouseUp={pickSelection}>
          {segmentOriginal(original, items).map((s, k) =>
            s.item ? (
              <mark key={k} className={s.item.hidden ? "hid" : "sent"}>
                {s.text}
              </mark>
            ) : (
              <span key={k}>{s.text}</span>
            ),
          )}
        </p>
        <div className="row">
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Select text above or type it here"
          />
          <button onClick={hideManual} disabled={!manual.trim()}>
            Hide
          </button>
        </div>

        {nanoReady && (
          <div className="row">
            <input
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && applyInstruction()}
              placeholder='Or just say it: "also hide HCI", "the email is fine"'
              disabled={fixing}
            />
            <button onClick={applyInstruction} disabled={fixing || !instruction.trim()}>
              {fixing ? "…" : "Apply"}
            </button>
          </div>
        )}
        {fixNote && <p className="note">{fixNote}</p>}
      </section>

      <section>
        <h3>What the cloud will see</h3>
        <pre className="preview">
          <span className="muted">{PLACEHOLDER_NOTE}</span>
          {"\n\n"}
          {segmentOriginal(original, items).map((s, k) =>
            s.item?.hidden ? (
              <span key={k} className="tag">
                {s.item.tag}
              </span>
            ) : s.item ? (
              <mark key={k} className="sent">
                {s.text}
              </mark>
            ) : (
              <span key={k}>{s.text}</span>
            ),
          )}
        </pre>
        <p className="muted small">
          {hiddenCount} hidden · {items.length - hiddenCount} you allowed to send
        </p>
      </section>

      <div className="actions">
        <button className="cloud" onClick={() => onAskGemini(cloudPrompt)} disabled={busy}>
          {busy ? "Asking Gemini…" : "Ask Gemini with these hidden"}
        </button>
        <button className="secondary" onClick={copyForOtherAi}>
          {copied ? "Copied! Paste it into any AI" : "Copy for another AI"}
        </button>
      </div>

      {copied && (
        <section>
          <h3>Paste the other AI's answer</h3>
          <textarea
            rows={4}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder="We'll put your details back, on your device."
          />
          <button onClick={() => onRestorePasted(cloudPrompt, pasted)} disabled={!pasted.trim()}>
            Restore on my device
          </button>
        </section>
      )}
    </aside>
  );
}

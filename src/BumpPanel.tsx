import { useRef, useState } from "react";
import { fixModel } from "./firebase";
import {
  mask,
  hideExactly,
  PLACEHOLDER_NOTE,
  segmentOriginal,
  TYPE_LABEL,
  type PiiItem,
} from "./pii";

const SHOW_WORDS = /\b(fine|ok|okay|send|show|keep|reveal|unhide|don't hide|do not hide)\b/i;

/**
 * Words the user typed that point at exact text, e.g. "hide minjun.kim".
 * Checked in code so a precise instruction never depends on the model's guess.
 */
function exactPhrases(said: string, original: string, items: PiiItem[]): string[] {
  if (SHOW_WORDS.test(said)) return [];
  const quoted = [...said.matchAll(/["“'‘]([^"”'’]{2,})["”'’]/g)].map((m) => m[1].trim());
  const tokens = said
    .split(/\s+/)
    .map((w) => w.replace(/^[^\w@]+|[^\w@]+$/g, ""))
    .filter((w) => w.length >= 3 && original.includes(w))
    .filter((w) => /[.@\d_-]/.test(w) || items.some((i) => i.text !== w && i.text.includes(w)));
  return [...quoted.filter((q) => original.includes(q)), ...tokens];
}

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
  // Blocks a second call right away (state updates only apply on the next render).
  // Two overlapping calls would make the SDK close the first on-device session.
  const fixingRef = useRef(false);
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
      setFixNote(`Couldn't find "${value}" in your message. Select plain words from your message, not placeholders.`);
      return;
    }
    onItemsChange(hideExactly(items, value, original));
    setManual("");
    setFixNote("");
  }

  function pickSelection() {
    const selected = window.getSelection()?.toString().trim();
    if (selected) setManual(selected);
  }

  async function applyInstruction() {
    const said = instruction.trim();
    if (!said || fixingRef.current) return;
    fixingRef.current = true;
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
- "add": exact phrases copied from the original message that the user wants hidden and that are not in the list yet. A phrase can be part of a detected item, for example only the name part of an email address
Use empty lists when nothing applies.

Examples (a different message, for illustration only):
Message: "Hi, I'm Alex Rivera. Email me at alex.rivera@mail.test or call 555-0100."
Items: [NAME_1]: Alex Rivera, [EMAIL_1]: alex.rivera@mail.test, [PHONE_1]: 555-0100
- "keep the email domain, hide only the username" -> {"hide": [], "send": [], "add": ["alex.rivera"]}
- "the phone number is fine" -> {"hide": [], "send": ["[PHONE_1]"], "add": []}
- "also hide my last name in the email" -> {"hide": [], "send": [], "add": ["rivera"]}
- "hide the word Email" -> {"hide": [], "send": [], "add": ["Email"]}`;
      const result = await fixModel.generateContent(prompt);
      const change = JSON.parse(result.response.text()) as { hide?: string[]; send?: string[]; add?: string[] };

      // Apply in code, and only what we can verify.
      const findItem = (ref: string) => {
        const r = ref.trim().replace(/^\[|\]$/g, "").toUpperCase();
        return items.find((i) => i.tag.slice(1, -1) === r || i.text.toLowerCase() === ref.trim().toLowerCase());
      };
      const toHide = new Set((change.hide ?? []).map(findItem).filter(Boolean).map((i) => i!.text));
      // Never un-hide anything unless the user actually said so ("fine", "send", "keep"...).
      // A small model can read "only hide X" as "send everything else".
      const toSend = SHOW_WORDS.test(said)
        ? new Set((change.send ?? []).map(findItem).filter(Boolean).map((i) => i!.text))
        : new Set<string>();
      const toAdd = [
        ...exactPhrases(said, original, items),
        ...(change.add ?? []).map((t) => t.trim()).filter((t) => t.length >= 2 && original.includes(t)),
      ].filter((t, k, all) => all.indexOf(t) === k);

      let next = items.map((i) =>
        toSend.has(i.text) ? { ...i, hidden: false } : toHide.has(i.text) ? { ...i, hidden: true } : i,
      );
      for (const text of toAdd) next = hideExactly(next, text, original);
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
      fixingRef.current = false;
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

      <section className="preview-box">
        <h3>
          What the cloud will see
          <span className="muted small"> · {hiddenCount} hidden · {items.length - hiddenCount} sent as is</span>
        </h3>
        <details className="sent-note">
          <summary>+ Sent first: a short note so Gemini keeps the placeholders</summary>
          <p>{PLACEHOLDER_NOTE}</p>
        </details>
        <pre className="preview" onMouseUp={pickSelection}>
          {segmentOriginal(original, items).map((s, k) =>
            s.item?.hidden ? (
              <button
                key={k}
                className="tag inline"
                onClick={() => toggle(s.item!.text)}
                title={`Hidden. Click to send "${s.item.text}" as is`}
              >
                {s.item.tag}
              </button>
            ) : s.item ? (
              // Plain text (not a button) so part of it can be selected and hidden.
              <span
                key={k}
                className="sent inline"
                onClick={() => {
                  if (!window.getSelection()?.toString()) toggle(s.item!.text);
                }}
                title="Sent as is. Click to hide all of it, or select part of it"
              >
                {s.text}
              </span>
            ) : (
              <span key={k}>{s.text}</span>
            ),
          )}
        </pre>
        <p className="muted small">Click orange to switch · Select text, then press Hide below</p>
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

      <div className="bump-scroll">
      <section>
        <h3>Private details found ({items.length})</h3>
        {items.length === 0 && <p className="muted">Nothing found. Select text in the preview above to hide it yourself.</p>}
        <ul className="items">
          {items.map((i) => (
            <li key={i.text}>
              <div className="item-text">
                <span className="type">{TYPE_LABEL[i.type]}</span>
                <span className="value">{i.text}</span>
                <span className={i.hidden ? "result hid" : "result sent"}>
                  {i.hidden ? `→ stays on your device (cloud sees ${i.tag})` : "→ sent as is"}
                </span>
                <span className="src">found by {i.source}</span>
              </div>
              <label className="switch-wrap">
                <span>Hide</span>
                <button
                  role="switch"
                  aria-checked={i.hidden}
                  aria-label={`Hide ${i.text}`}
                  className={i.hidden ? "switch on" : "switch"}
                  onClick={() => toggle(i.text)}
                >
                  <span className="knob" />
                </button>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>Hide something else</h3>
        <div className="row">
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Select text in the preview above, or type it"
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
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.repeat && !e.nativeEvent.isComposing) applyInstruction();
              }}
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

      </div>

    </aside>
  );
}

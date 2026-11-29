import { useEffect, useRef, useState } from "react";
import { InferenceSource } from "firebase/ai";
import { BumpPanel } from "./BumpPanel";
import { cloudModel, detectModel, localModel } from "./firebase";
import { downloadNano, nanoAvailability, type NanoStatus } from "./nano";
import {
  detectMyInfo,
  detectWithRules,
  loadMyInfo,
  mergeItems,
  saveMyInfo,
  segmentMasked,
  validateAiFindings,
  type MyInfo,
  type PiiItem,
} from "./pii";
import "./App.css";

type Message =
  | { kind: "user"; id: string; text: string }
  | { kind: "local"; id: string; text: string }
  | { kind: "hint"; id: string; original: string; items: PiiItem[] }
  | { kind: "cloud"; id: string; answer: string; items: PiiItem[]; via: "gemini" | "device-fallback" | "pasted" }
  | { kind: "divider"; id: string }
  | { kind: "notice"; id: string; text: string }
  | { kind: "error"; id: string; text: string };

interface Bump {
  original: string;
  items: PiiItem[];
}

const EXAMPLE =
  "Help me polish this cold email to a professor: Dear Prof. Sarah Park, I am Minjun Kim, a senior at Hanbit University. " +
  "I read your CHI paper on privacy in AI chat and I would love to join your HCI lab as a PhD student. " +
  "You can reach me at minjun.kim@example.com or 010-2345-6789.";

const uid = () => crypto.randomUUID();

function detectPrompt(text: string) {
  return `Find private details in the text below that someone may not want to share with a cloud service:
people's names, organization names (schools, companies, labs), home addresses or personal places, and health conditions.
Copy each item exactly as it appears in the text. Do not include emails, phone numbers or links. If there are none, return an empty list.

Text:
"""
${text}
"""`;
}

function App() {
  const [nano, setNano] = useState<NanoStatus>("checking");
  const [progress, setProgress] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [localBusy, setLocalBusy] = useState<"" | "answering" | "checking">("");
  const [cloudBusy, setCloudBusy] = useState(false);
  const [bump, setBump] = useState<Bump | null>(null);
  const [myInfo, setMyInfo] = useState<MyInfo>(loadMyInfo);
  const [showMyInfo, setShowMyInfo] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const nanoReady = nano === "available";
  const noNano = nano === "unsupported" || nano === "unavailable";

  useEffect(() => {
    nanoAvailability().then(setNano);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, localBusy]);

  const push = (...m: Message[]) => setMessages((prev) => [...prev, ...m]);

  async function getNano() {
    setNano("downloading");
    try {
      await downloadNano(setProgress);
      setNano("available");
    } catch {
      setNano(await nanoAvailability());
    }
  }

  function historyPrompt(text: string) {
    const turns = messages
      .filter((m) => m.kind === "user" || m.kind === "local")
      .slice(-6)
      .map((m) => `${m.kind === "user" ? "User" : "Assistant"}: ${(m as { text: string }).text}`);
    return turns.length ? `${turns.join("\n")}\nUser: ${text}` : text;
  }

  async function send() {
    const text = input.trim();
    if (!text || localBusy) return;
    setInput("");
    push({ kind: "user", id: uid(), text });

    // Layers 1–3 run instantly, with or without on-device AI.
    let items = mergeItems([], [...detectWithRules(text), ...detectMyInfo(text, myInfo)]);

    if (!nanoReady) {
      push({
        kind: "notice",
        id: uid(),
        text: "This browser has no on-device AI, so your message went straight to Bump mode. Nothing has been sent yet.",
      });
      setBump({ original: text, items });
      return;
    }

    try {
      setLocalBusy("answering");
      const result = await localModel.generateContent(historyPrompt(text));
      push({ kind: "local", id: uid(), text: result.response.text().trim() });

      // Layer 4: context-dependent details, still on the device.
      setLocalBusy("checking");
      try {
        const found = await detectModel.generateContent(detectPrompt(text));
        items = mergeItems(items, validateAiFindings(text, JSON.parse(found.response.text())));
      } catch {
        // Rules still cover the basics if the on-device check fails.
      }
      if (items.length > 0) push({ kind: "hint", id: uid(), original: text, items });
    } catch (e) {
      push({ kind: "error", id: uid(), text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLocalBusy("");
    }
  }

  async function askGemini(prompt: string) {
    if (!bump) return;
    setCloudBusy(true);
    try {
      const result = await cloudModel.generateContent(prompt);
      push(
        {
          kind: "cloud",
          id: uid(),
          answer: result.response.text().trim(),
          items: bump.items,
          via: result.response.inferenceSource === InferenceSource.IN_CLOUD ? "gemini" : "device-fallback",
        },
        { kind: "divider", id: uid() },
      );
      setBump(null);
    } catch (e) {
      push({ kind: "error", id: uid(), text: `Gemini couldn't answer: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setCloudBusy(false);
    }
  }

  function restorePasted(_prompt: string, answer: string) {
    if (!bump) return;
    push({ kind: "cloud", id: uid(), answer: answer.trim(), items: bump.items, via: "pasted" }, { kind: "divider", id: uid() });
    setBump(null);
  }

  return (
    <div className={bump ? "layout with-bump" : "layout"}>
      <div className="main">
        <header className="top">
          <div>
            <h1>PromptBump</h1>
            <p className="tagline">Privacy you can see</p>
          </div>
          <div className="top-right">
            <NanoPill status={nano} progress={progress} onDownload={getNano} />
            <button className="secondary" onClick={() => setShowMyInfo(true)}>
              My info
            </button>
          </div>
        </header>

        <div className="chat">
          {messages.length === 0 && (
            <div className="empty">
              <p>
                Chat with the AI on your device. If your message contains private details, PromptBump can hide them
                before you ask a smarter cloud AI, then put them back in the answer, on your device.
              </p>
              <button className="secondary" onClick={() => setInput(EXAMPLE)}>
                Try an example
              </button>
            </div>
          )}

          {messages.map((m) => (
            <MessageView key={m.id} m={m} onOpenBump={(b) => setBump(b)} />
          ))}

          {localBusy && (
            <div className="msg local pending">
              {localBusy === "answering" ? "Thinking on your device…" : "Checking for private details on your device…"}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {noNano && (
          <p className="banner">
            This browser has no on-device AI, so every message opens Bump mode first. Rules and your saved info hide
            what they can. Some details may be missed, so please check before sending.
          </p>
        )}

        <div className="composer">
          <p className="composer-label">● This box only ever talks to the AI on your device</p>
          <div className="row">
            <textarea
              rows={3}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Ask anything. Your message stays on this device."
            />
            <button onClick={send} disabled={!!localBusy || !input.trim() || nano === "checking"}>
              {nanoReady ? "Send on device" : "Check in Bump mode"}
            </button>
          </div>
        </div>
      </div>

      {bump && (
        <BumpPanel
          original={bump.original}
          items={bump.items}
          onItemsChange={(items) => setBump({ ...bump, items })}
          nanoReady={nanoReady}
          busy={cloudBusy}
          onAskGemini={askGemini}
          onRestorePasted={restorePasted}
          onClose={() => setBump(null)}
        />
      )}

      {showMyInfo && (
        <MyInfoDialog
          info={myInfo}
          onSave={(info) => {
            saveMyInfo(info);
            setMyInfo(info);
            setShowMyInfo(false);
          }}
          onClose={() => setShowMyInfo(false)}
        />
      )}
    </div>
  );
}

function NanoPill({ status, progress, onDownload }: { status: NanoStatus; progress: number; onDownload: () => void }) {
  if (status === "downloadable")
    return (
      <button className="pill action" onClick={onDownload}>
        Get on-device AI (one-time download)
      </button>
    );
  const text: Record<Exclude<NanoStatus, "downloadable">, string> = {
    checking: "Checking on-device AI…",
    available: "On-device AI ready",
    downloading: `Getting on-device AI ready… ${progress}%`,
    unsupported: "No on-device AI in this browser",
    unavailable: "No on-device AI on this device",
  };
  return <span className={`pill ${status}`}>{text[status]}</span>;
}

function MessageView({ m, onOpenBump }: { m: Message; onOpenBump: (b: Bump) => void }) {
  switch (m.kind) {
    case "user":
      return <div className="msg user">{m.text}</div>;
    case "local":
      return (
        <div className="msg local">
          <span className="where device">On your device · Gemini Nano</span>
          <p>{m.text}</p>
        </div>
      );
    case "hint":
      return (
        <div className="hint">
          <span>
            Found {m.items.length} private detail{m.items.length > 1 ? "s" : ""}. You can ask a smarter cloud AI with
            them hidden.
          </span>
          <button className="bump-btn" onClick={() => onOpenBump({ original: m.original, items: m.items })}>
            Open Bump mode
          </button>
        </div>
      );
    case "cloud":
      return <CloudResult m={m} />;
    case "divider":
      return <div className="divider">From here on, you're back to on-device only</div>;
    case "notice":
      return <p className="notice">{m.text}</p>;
    case "error":
      return <p className="error">{m.text}</p>;
  }
}

function CloudResult({ m }: { m: Extract<Message, { kind: "cloud" }> }) {
  const segments = segmentMasked(m.answer, m.items);
  const hidden = m.items.filter((i) => i.hidden).length;
  const sent = m.items.length - hidden;
  const label = {
    gemini: "From the cloud · Gemini",
    "device-fallback": "The cloud didn't answer, so your device did · Gemini Nano",
    pasted: "Pasted from another AI",
  }[m.via];

  return (
    <div className="result">
      <div className="cols">
        <div className="col cloud-col">
          <span className="where cloud">{label}</span>
          <p>
            {segments.map((s, k) =>
              s.item ? (
                <span key={k} className="tag">
                  {s.text}
                </span>
              ) : (
                <span key={k}>{s.text}</span>
              ),
            )}
          </p>
        </div>
        <div className="col device-col">
          <span className="where device">Restored on your device</span>
          <p>
            {segments.map((s, k) =>
              s.item ? (
                <mark key={k} className="restored">
                  {s.item.text}
                </mark>
              ) : (
                <span key={k}>{s.text}</span>
              ),
            )}
          </p>
        </div>
      </div>
      <p className="receipt">
        Receipt: {hidden} detail{hidden === 1 ? "" : "s"} never left your device · {sent} you chose to send
      </p>
    </div>
  );
}

function MyInfoDialog({ info, onSave, onClose }: { info: MyInfo; onSave: (i: MyInfo) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(info);
  const field = (key: keyof MyInfo, label: string, placeholder: string) => (
    <label>
      {label}
      <input value={draft[key]} placeholder={placeholder} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>My info</h2>
        <p className="muted">Always hidden before anything goes to the cloud. Saved only in this browser.</p>
        {field("name", "Name", "Minjun Kim")}
        {field("email", "Email", "minjun.kim@example.com")}
        {field("phone", "Phone", "010-2345-6789")}
        {field("org", "School or company", "Hanbit University")}
        <div className="row end">
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button onClick={() => onSave(draft)}>Save</button>
        </div>
      </div>
    </div>
  );
}

export default App;

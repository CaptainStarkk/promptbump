import { useEffect, useRef, useState } from "react";
import { InferenceSource } from "firebase/ai";
import { BumpPanel } from "./BumpPanel";
import { cloudModel, detectModel, localModel } from "./firebase";
import { downloadNano, nanoAvailability, type NanoStatus } from "./nano";
import {
  detectWithRules,
  mergeItems,
  segmentMasked,
  validateAiFindings,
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

    // Layers 1–2 run instantly, with or without on-device AI.
    let items = mergeItems([], detectWithRules(text));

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

      // Layer 3: context-dependent details, still on the device.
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
          </div>
        </header>

        <div className="chat">
          {messages.length === 0 && (
            <div className="empty">
              <p>
                Chat with Gemini Nano, the AI built into Chrome on your device. When you want a stronger answer,
                PromptBump hides your private details, asks the larger Gemini in the cloud, then puts your details
                back into the reply, on your device.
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
            This browser has no on-device AI, so every message opens Bump mode first. Rules hide what they can. Some details may be missed, so please check before sending.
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
                if (e.key === "Enter" && !e.shiftKey && !e.repeat && !e.nativeEvent.isComposing) {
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
          <p className="recaptcha-note">
            This site is protected by reCAPTCHA and the Google{" "}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
              Privacy Policy
            </a>{" "}
            and{" "}
            <a href="https://policies.google.com/terms" target="_blank" rel="noreferrer">
              Terms of Service
            </a>{" "}
            apply.
          </p>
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
            Found {m.items.length} private detail{m.items.length > 1 ? "s" : ""}. You can ask the larger Gemini in
            the cloud with them hidden.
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
  const [restored, setRestored] = useState(false);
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
      <div className={restored ? "col device-col" : "col cloud-col"}>
        <div className="col-head">
          <span className={restored ? "where device" : "where cloud"}>
            {restored ? "Restored on your device" : label}
          </span>
          <label className="switch-wrap small-switch">
            <span>Restore my details</span>
            <button
              role="switch"
              aria-checked={restored}
              aria-label="Restore my details on this device"
              className={restored ? "switch device on" : "switch device"}
              onClick={() => setRestored(!restored)}
            >
              <span className="knob" />
            </button>
          </label>
        </div>
        <p>
          {segments.map((s, k) =>
            !s.item ? (
              <span key={k}>{s.text}</span>
            ) : restored ? (
              <mark key={k} className="restored">
                {s.item.text}
              </mark>
            ) : (
              <span key={k} className="tag">
                {s.text}
              </span>
            ),
          )}
        </p>
      </div>
      <p className="receipt">
        Receipt: {hidden} detail{hidden === 1 ? "" : "s"} never left your device · {sent} you chose to send
      </p>
    </div>
  );
}


export default App;

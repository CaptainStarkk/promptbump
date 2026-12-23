# PromptBump — Privacy you can see

PromptBump is an AI chat that keeps your private details on your device, and lets you **see** that they stayed there.

You chat with **Gemini Nano, running inside Chrome on your device**. When a message contains private details (names, emails, phone numbers, schools…), PromptBump offers **Bump mode**: a pause before anything leaves your device. You see exactly what the cloud will receive, choose what to hide or send, and only then ask **Gemini in the cloud**. The answer comes back with placeholders, and PromptBump puts your real details back **on your device**.

Built for the #BuildHybridAI hackathon with **Firebase AI Logic** hybrid inference.

**Demo video:** https://youtu.be/4BDJZsC2leo · **Live app:** https://promptbump-87ec6.web.app

## Why

Many people already "mask" prompts by hand: they replace their name with `XX`, paste the reply back, and fill the names in again. Knowing that a cloud service is "probably fine" does not remove the unease. PromptBump turns that chore into a visible, controllable step.

> Firebase AI Logic makes the hybrid switch seamless for developers. PromptBump makes it visible and safe for users.

## How it uses Firebase AI Logic (hybrid inference)

| Task | Where | Inference mode | Why |
|---|---|---|---|
| Main chat answers | Device | `ONLY_ON_DEVICE` | The raw message contains private details |
| Finding context-dependent private details | Device | `ONLY_ON_DEVICE` + JSON `responseConstraint` | Works on the raw message |
| "Just say it" edits in Bump mode ("also hide HCI") | Device | `ONLY_ON_DEVICE` + JSON `responseConstraint` | Sees the raw message; the app applies and validates the changes in code |
| Answering the masked message | Cloud | `PREFER_IN_CLOUD` | Only placeholders leave the device; falls back to the device if the cloud is unreachable |
| Restoring the answer | Device (code) | no AI | Exact placeholder replacement |

Rules:

- **Raw text is never sent to the cloud.** Every model that sees raw text uses `ONLY_ON_DEVICE`, so it throws instead of silently falling back.
- `response.inferenceSource` is shown in the UI, so the user always sees where an answer was produced.
- App Check protects the Gemini API (reCAPTCHA Enterprise in production, debug token on localhost).

### Three layers of detection (all on the device)

1. Regular expressions: emails, phone numbers, links, card numbers
2. Pattern rules: names after `Prof.`, `Dr.`, `Dear …,`, `I am …`, `My name is …`; organizations like `… University`
3. Gemini Nano: context-dependent names, organizations, places and health details. Each finding must quote the original text exactly, or it is dropped.

Anything missed can be hidden by selecting it in Bump mode. PromptBump stores nothing about you: no accounts, no saved profile.

### Without on-device AI

If the browser cannot run Gemini Nano (mobile, other browsers, low-spec devices), every message goes through Bump mode using layers 1–2, and the user confirms before anything is sent. Raw text is still never sent as is.

## Try it

**Requirements for on-device AI:** desktop Chrome with the built-in Prompt API (Gemini Nano). The first use downloads the model (about 4 GB, a few minutes); the app shows the progress. See [Chrome's hardware requirements](https://developer.chrome.com/docs/ai/get-started#hardware).

1. Open the app and wait for **On-device AI ready** (or press **Get on-device AI**).
2. Press **Try an example**, then **Send on device**.
3. Press **Open Bump mode**, toggle items, select extra text to hide, or type an instruction such as `also hide HCI`.
4. Press **Ask Gemini with these hidden** and compare the cloud's answer with the restored one.

All sample data in this repository is fictional.

## Run locally

```bash
npm install
cp .env.example .env.local   # fill in your Firebase web app config and reCAPTCHA Enterprise key
npm run dev                  # http://localhost:5173
```

Firebase setup: create a project, enable **AI Logic** with the **Gemini Developer API**, register a web app, and register it with **App Check** (reCAPTCHA Enterprise). On localhost the app uses the App Check debug provider: copy the debug token from the browser console and add it under App Check → Apps → Manage debug tokens.

## Tech

React + TypeScript + Vite, Firebase AI Logic (`firebase/ai`), Firebase App Check, Firebase Hosting.

## Made during the hackathon

All code in this repository was written during the #BuildHybridAI hackathon period. Development used Claude Code as an AI coding assistant.

## License

[Apache License 2.0](LICENSE)

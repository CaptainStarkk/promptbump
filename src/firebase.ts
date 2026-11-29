import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, Schema } from "firebase/ai";

declare global {
  // Read by the App Check SDK; enables the debug provider on localhost.
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

// Values come from .env.local (never committed). See .env.example.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);

// App Check proves cloud requests come from this app. On `npm run dev` it uses
// a debug token (printed in the console, registered in the Firebase console);
// on the deployed site it uses reCAPTCHA Enterprise.
if (import.meta.env.DEV) {
  self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
}
initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(import.meta.env.VITE_RECAPTCHA_SITE_KEY),
  isTokenAutoRefreshEnabled: true,
});

const ai = getAI(app, { backend: new GoogleAIBackend() });

const english = [{ type: "text" as const, languages: ["en"] }];

const createOptions = { expectedInputs: english, expectedOutputs: english };

// ---------------------------------------------------------------------------
// Models that see RAW user text. All of them are ONLY_ON_DEVICE: if Gemini
// Nano is unavailable the call throws instead of silently falling back to
// the cloud.
// ---------------------------------------------------------------------------

// Main chat answers.
export const localModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_ON_DEVICE,
  onDeviceParams: {
    createOptions: {
      ...createOptions,
      initialPrompts: [
        {
          role: "system",
          content: [{ type: "text", value: "You are a helpful, concise assistant. Answer in English." }],
        },
      ],
    },
  },
});

// Finds context-dependent private details (names, organizations, ...).
const detectSchema = Schema.object({
  properties: {
    items: Schema.array({
      items: Schema.object({
        properties: {
          text: Schema.string(),
          type: Schema.enumString({ enum: ["name", "org", "place", "health", "other"] }),
        },
      }),
    }),
  },
});

export const detectModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_ON_DEVICE,
  onDeviceParams: { createOptions, promptOptions: { responseConstraint: detectSchema } },
});

// Turns a free-text instruction ("hide the field name HCI too") into
// structured changes. The app applies and validates them in code.
const fixSchema = Schema.object({
  properties: {
    hide: Schema.array({ items: Schema.string() }),
    send: Schema.array({ items: Schema.string() }),
    add: Schema.array({ items: Schema.string() }),
  },
});

export const fixModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_ON_DEVICE,
  onDeviceParams: { createOptions, promptOptions: { responseConstraint: fixSchema } },
});

// ---------------------------------------------------------------------------
// Model that sees ONLY masked text. Prefers the cloud; if the cloud is
// unreachable it falls back to the device, which is the safe direction.
// ---------------------------------------------------------------------------
export const cloudModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_IN_CLOUD,
  onDeviceParams: { createOptions },
});

// Chrome's built-in Prompt API (Gemini Nano). Not in TypeScript's DOM types yet.
export type NanoStatus = "checking" | "unsupported" | "unavailable" | "downloadable" | "downloading" | "available";

interface DownloadMonitor {
  addEventListener(type: "downloadprogress", listener: (e: { loaded: number }) => void): void;
}

declare const LanguageModel: {
  availability(options?: object): Promise<Exclude<NanoStatus, "checking" | "unsupported">>;
  create(options?: object): Promise<{ destroy(): void }>;
};

const options = { expectedOutputs: [{ type: "text", languages: ["en"] }] };

export function hasPromptApi() {
  return typeof LanguageModel !== "undefined";
}

export async function nanoAvailability(): Promise<NanoStatus> {
  if (!hasPromptApi()) return "unsupported";
  try {
    return await LanguageModel.availability(options);
  } catch {
    return "unavailable";
  }
}

/** Starts (or resumes) the one-time model download. Must run from a click. */
export async function downloadNano(onProgress: (percent: number) => void) {
  const session = await LanguageModel.create({
    ...options,
    monitor(m: DownloadMonitor) {
      m.addEventListener("downloadprogress", (e) => onProgress(Math.round(e.loaded * 100)));
    },
  });
  session.destroy();
}

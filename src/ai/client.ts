// One request to the AI server (VibeBasic's aiChat, streaming) with a Win98 progress dialog that can be cancelled, and the
// message boxes for the ways it fails (no server set up, no network, an answer cut off ...).

import type { Backend } from '@vb/backend/backend';
import { loadAiSettings, type AiSettings } from '@vb/ai/settings';
import { classifyAiError } from '@vb/ai/errors';
import { messageBox98, showDialog98 } from '@vb/ui98/dialogs';
import { h } from '@vb/ui98/dom';

export type AiBackend = Pick<Backend, 'loadSettings' | 'saveSettings' | 'aiChat' | 'aiListModels'> & Partial<Pick<Backend, 'kind' | 'aiLanNetworks' | 'aiLanScan'>>;

export const AI_TITLE = 'VibeDB - AI';

export interface AskOptions {
  doc: Document;
  backend: AiBackend;
  system: string;
  user: string;
  /** "Designing your database..." */
  label: string;
  /** Opens the AI settings (Tools > Options > AI); called when no model is configured. */
  openSettings(): Promise<void>;
}

/** What went wrong, in words for the user (the server's own text follows). */
export function describeAiError(message: string): string {
  switch (classifyAiError(message)) {
    case 'connection_refused': return `The AI server refused the connection. Is it running, and is the address in Tools > Options > AI right?\n\n${message}`;
    case 'connection': case 'timeout': return `Could not reach the AI server. Check your network and the address in Tools > Options > AI.\n\n${message}`;
    case 'http': return `The AI server answered with an error. Check the API key and the model name in Tools > Options > AI.\n\n${message}`;
    case 'output_limit': return `The answer was cut off. Raise the output budget in Tools > Options > AI, choose a lower thinking level, or describe less at a time.\n\n${message}`;
    default: return message;
  }
}

/** The settings, or null after telling the user to set up the server (the settings dialog opens). */
export async function settingsOrSetup(doc: Document, backend: AiBackend, openSettings: () => Promise<void>): Promise<AiSettings | null> {
  let s = await loadAiSettings(backend);
  if (s.model.trim()) return s;
  await messageBox98(doc, { prompt: 'No AI server is set up yet. Enter the address, API key and model in the AI tab next.', title: AI_TITLE, buttons: 64 });
  await openSettings();
  s = await loadAiSettings(backend);
  return s.model.trim() ? s : null;
}

/**
 * Asks the model: a progress dialog shows the answer as it streams in. Resolves with the whole answer, or null when the user
 * cancelled or the request failed (a message box has said why).
 */
export async function askModel(o: AskOptions): Promise<string | null> {
  const settings = await settingsOrSetup(o.doc, o.backend, o.openSettings);
  if (!settings) return null;
  const abort = new AbortController();
  const status = h('div', { class: 'vdb-ai-status' }, `${o.label}`);
  const detail = h('div', { class: 'vdb-ai-detail' }, `Talking to ${settings.model}...`);
  const preview = h('pre', { class: 'vdb-ai-stream', 'data-testid': 'ai-stream' });
  const content = h('div', { class: 'vdb-ai-progress' }, status, detail, preview);
  let closing = false;
  const dialog = showDialog98(o.doc, { title: AI_TITLE, content, buttons: [{ label: 'Cancel', value: 'cancel', cancel: true }] })
    .then(() => { if (!closing) abort.abort(); });
  const close = () => { closing = true; content.closest('.dlg98-overlay')?.dispatchEvent(new Event('dlg98-abort')); };

  const t0 = Date.now();
  let thinking = 0, answer = '';
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    detail.textContent = `${answer ? `${answer.length} characters received` : thinking ? 'Thinking...' : `Waiting for ${settings.model}...`} (${s} s)`;
  }, 500);
  try {
    const level = settings.thinking === 'server' ? undefined : settings.thinking;
    const text = await o.backend.aiChat(settings.baseUrl, settings.apiKey, settings.model,
      [{ role: 'system', content: o.system }, { role: 'user', content: o.user }], level, {
        signal: abort.signal, maxTokens: settings.maxTokens,
        onDelta: (kind, t) => {
          if (kind === 'content') { answer += t; preview.textContent = answer.slice(-2000); preview.scrollTop = preview.scrollHeight; } else thinking += t.length;
        },
      });
    return text;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (abort.signal.aborted || /^cancelled$/i.test(message)) return null;
    close();
    await dialog;
    await messageBox98(o.doc, { prompt: describeAiError(message), title: AI_TITLE, buttons: 16 });
    return null;
  } finally {
    clearInterval(timer);
    close();
    await dialog;
  }
}

// Speaking the answer instead of typing it, where the browser can (Chrome, Edge, Safari). The words land in the box to be
// read and changed before anything is sent. `supported` is false elsewhere, and the button is then not drawn.
import { useCallback, useEffect, useRef, useState } from 'react';

interface Recogniser {
  lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecogniserClass = new () => Recogniser;

function recogniserClass(): RecogniserClass | null {
  const w = window as unknown as { SpeechRecognition?: RecogniserClass; webkitSpeechRecognition?: RecogniserClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const FAILED: Record<string, string> = {
  'not-allowed': 'The microphone is blocked in this browser. You can type your answer instead.',
  'no-speech': "We didn't hear anything. Try again, or type your answer.",
};
const UNAVAILABLE = 'Voice input is unavailable right now. Please type your answer.';

export function useDictation(onWords: (words: string) => void) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = useRef<Recogniser | null>(null);
  const take = useRef(onWords);
  take.current = onWords;

  const stop = useCallback(() => active.current?.stop(), []);
  // Leaving the page, or sending the answer, drops anything still being heard.
  const cancel = useCallback(() => {
    const r = active.current;
    if (!r) return;
    r.onresult = null;
    r.abort();
  }, []);
  useEffect(() => cancel, [cancel]);

  const start = useCallback(() => {
    const Recognition = recogniserClass();
    if (!Recognition || active.current) return;
    const r = new Recognition();
    r.lang = navigator.language || 'en-GB';
    r.onresult = (e) => take.current(e.results[0][0].transcript);
    r.onerror = (e) => { if (e.error !== 'aborted') setProblem(FAILED[e.error ?? ''] ?? UNAVAILABLE); };
    r.onend = () => { active.current = null; setListening(false); };
    active.current = r;
    setProblem(null);
    setListening(true);
    try {
      r.start();
    } catch {
      active.current = null;
      setListening(false);
      setProblem(UNAVAILABLE);
    }
  }, []);

  return { supported: recogniserClass() !== null, listening, problem, start, stop, cancel };
}

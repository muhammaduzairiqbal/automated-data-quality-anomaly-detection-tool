import { useEffect, useRef, useState } from "react";
import { post } from "./api";

interface Msg { from: "user" | "assistant"; text: string }
interface Reply { reply: string; screen?: string; needsConfirmation?: string;
  download?: { url: string; filename: string }; refreshed?: boolean }

export default function Assistant({ datasetId, navigate, refresh }:
  { datasetId: number; navigate: (s: string) => void; refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([{ from: "assistant",
    text: "Hello! I can do every task in VeriData — quality score, worst table, run the checks, today's anomalies, explain an issue, create a simple rule, schedule checks and export reports. Type, or tap the microphone and speak. Manual screens always work too; I am only here if you want me." }]);
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const [busy, setBusy] = useState(false);
  const pendingRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<any>(null);
  const voiceSupported = typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); },
    [messages, open]);

  function speak(text: string) {
    if (!speakReplies || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.02; window.speechSynthesis.speak(u);
  }
  function reply(text: string) { setMessages((m) => [...m, { from: "assistant", text }]); speak(text); }

  async function handle(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    setMessages((m) => [...m, { from: "user", text }]);
    setInput(""); setBusy(true);
    try {
      const r = await post<Reply>("/api/assistant",
        { message: text, datasetId, confirm: pendingRef.current ?? undefined });
      pendingRef.current = r.needsConfirmation ?? null;
      if (r.screen) navigate(r.screen);
      if (r.refreshed) refresh();
      if (r.download) {
        const a = document.createElement("a");
        a.href = r.download.url; a.download = r.download.filename; a.click();
      }
      reply(r.reply);
    } catch (e) {
      reply(e instanceof Error ? e.message : "Something went wrong doing that.");
    } finally { setBusy(false); }
  }

  function toggleListening() {
    if (!voiceSupported) {
      reply("Voice input is not supported in this browser. Please type instead — typed chat always works. (Voice works best in Chrome.)");
      return;
    }
    if (listening) { recRef.current?.stop(); setListening(false); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new SR(); rec.lang = "en-US"; rec.interimResults = false;
    rec.onresult = (e: any) => { setListening(false); void handle(e.results[0][0].transcript); };
    rec.onerror = () => { setListening(false); reply("I could not hear that — microphone permission may be blocked. You can type instead."); };
    rec.onend = () => setListening(false);
    recRef.current = rec; setListening(true); rec.start();
  }

  return (<>
    <button className="assistant-fab" onClick={() => setOpen((o) => !o)}
      aria-label="Open voice and chat assistant">{open ? "✕" : "🎙"}<span>Assistant</span></button>
    {open && (<div className="assistant-panel" role="dialog" aria-label="Voice and chat assistant">
      <div className="assistant-head"><div><strong>VeriData Assistant</strong>
        <small>Manual or assistant — your choice, every screen</small></div>
        <label className="speak-toggle"><input type="checkbox" checked={speakReplies}
          onChange={(e) => setSpeakReplies(e.target.checked)} /> Voice replies</label></div>
      <div className="assistant-messages" ref={listRef}>
        {messages.map((m, i) => <div key={i} className={`msg ${m.from}`}>{m.text}</div>)}
        {busy && <div className="msg assistant">Working…</div>}
      </div>
      <div className="assistant-quick">
        {["What is the quality score?", "Worst table", "Anomalies today", "Run the checks", "Help"]
          .map((q) => <button key={q} onClick={() => void handle(q)}>{q}</button>)}
      </div>
      <div className="assistant-input">
        <button className={listening ? "mic listening" : "mic"} onClick={toggleListening}
          aria-label="Speak to the assistant">{listening ? "●" : "🎙"}</button>
        <input value={input} onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void handle(input); }}
          placeholder={listening ? "Listening… speak now" : "Type a task, e.g. run the checks"} />
        <button className="btn primary" onClick={() => void handle(input)} disabled={busy}>Send</button>
      </div>
      <small className="assistant-note">Voice uses your browser's speech recognition (best in Chrome, needs
        microphone permission). Typed chat always works. I ask before running checks.</small>
    </div>)}
  </>);
}

import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PrintButton } from "@/components/PrintButton";
import { ThemeToggle } from "@/components/ThemeToggle";

export const metadata: Metadata = {
  title: "Design Note - Margaret Aged-Care Voice Simulation",
  description:
    "Architecture choices, provider trade-offs, per-session cost estimates, guardrails, limitations, and next steps.",
};

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mt-8 border-b border-[var(--border)] pb-1.5 text-base font-semibold tracking-tight text-[var(--text)]">
      {children}
    </h2>
  );
}

function TableWrap({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-xl border border-[var(--border)]">
      <table className="w-full border-collapse text-left text-xs leading-relaxed">
        {children}
      </table>
    </div>
  );
}

export default function DesignNotePage() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="no-print mb-6 flex items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to simulator
        </Link>
        <div className="flex items-center gap-2">
          <Link
            href="/avatar-preview"
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-muted)] transition hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
          >
            Avatar Preview
          </Link>
          <PrintButton />
          <ThemeToggle />
        </div>
      </header>

      <article className="print-sheet rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
          One-Page Design Note
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[var(--text)]">
          Margaret: Architecture, Cost &amp; Trade-Offs
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--text-muted)]">
          Live voice prototype where a student or visitor speaks with an 82-year-old
          residential care resident with mild memory loss who is reluctant to shower.
          Mirrors <code className="rounded bg-[var(--surface-subtle)] px-1 py-0.5 text-xs">DESIGN_NOTE.md</code> in the repository root.
        </p>

        <SectionHeading>1. Assignment Requirements (Mapped to Code)</SectionHeading>
        <TableWrap>
          <thead className="bg-[var(--surface-subtle)] text-[var(--text)]">
            <tr>
              <th className="w-2/5 px-3 py-2 font-semibold">Requirement</th>
              <th className="px-3 py-2 font-semibold">Implementation</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)] text-[var(--text-muted)]">
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Voice input &amp; reply</td>
              <td className="px-3 py-2">
                Full-duplex WebRTC audio via LiveKit Cloud (Deepgram Nova-3 STT → Gemini/Groq LLM → Cartesia/ElevenLabs TTS).
              </td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">In-character memory</td>
              <td className="px-3 py-2">
                Isolated per-room <code>ChatContext</code> + <code>SessionMemory</code> tracks comforts offered, promises, and rapport stage; wiped on close.
              </td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Rushed vs. patient response</td>
              <td className="px-3 py-2">
                Prompt progression plus live <code>WPM</code> (≥150 fast / ≤125 calm) and barge-in interruption tracking inject a turn-scoped cue before each reply.
              </td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Distress safety override</td>
              <td className="px-3 py-2">
                <code>trigger_distress_support</code> sets a sticky lockout (<code>StopResponse</code>), disables mic, displays the Support pause banner, and directs the user to a trainer.
              </td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Short end-of-session feedback</td>
              <td className="px-3 py-2">
                <strong>End session</strong> returns structured JSON on <strong>Communication</strong>, <strong>Consent</strong>, <strong>Dignity</strong>, and <strong>Next time</strong>.
              </td>
            </tr>
          </tbody>
        </TableWrap>

        <SectionHeading>2. Architecture &amp; Model Selection</SectionHeading>
        <TableWrap>
          <thead className="bg-[var(--surface-subtle)] text-[var(--text)]">
            <tr>
              <th className="px-3 py-2 font-semibold">Approach</th>
              <th className="px-3 py-2 font-semibold">Strengths</th>
              <th className="px-3 py-2 font-semibold">Trade-Offs</th>
              <th className="px-3 py-2 font-semibold">Verdict</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)] text-[var(--text-muted)]">
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Cascaded on LiveKit</td>
              <td className="px-3 py-2">Turn state, WPM cues, hard tool lockout, exact rubric transcript</td>
              <td className="px-3 py-2">~1.0–1.5s turn latency</td>
              <td className="px-3 py-2 font-medium text-[var(--accent)]">Chosen</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Gemini Live (S2S)</td>
              <td className="px-3 py-2">Native audio expressiveness</td>
              <td className="px-3 py-2">Weaker tool determinism, higher audio billing, tight free caps</td>
              <td className="px-3 py-2">Rejected</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">ElevenAgents</td>
              <td className="px-3 py-2">Fast managed setup</td>
              <td className="px-3 py-2">Vendor lock-in, less WPM/barge-in control, higher scale cost</td>
              <td className="px-3 py-2">Rejected</td>
            </tr>
          </tbody>
        </TableWrap>

        <ul className="mt-4 space-y-2 text-xs leading-relaxed text-[var(--text-muted)]">
          <li>
            <strong className="text-[var(--text)]">Voice (TTS) &amp; the 82-year-old constraint:</strong>{" "}
            Most streaming TTS catalogs skew young. Primary voice is{" "}
            <strong className="text-[var(--text)]">Cartesia Sonic-3</strong> (Tamsin,{" "}
            <code>speed=0.82</code>, <code>$0.05/1k</code> chars). UI alternative is{" "}
            <strong className="text-[var(--text)]">ElevenLabs Flash v2.5</strong> (Eleanor,{" "}
            <code>speed=0.80</code>, uncompressed <code>pcm_24000</code>, <code>$0.04/1k</code> chars).
            Automatic failover on Cartesia errors (e.g. HTTP 402) uses free-tier premade{" "}
            <strong className="text-[var(--text)]">Lily</strong> (<code>sticky=True</code>). Deepgram Aura-2
            lacked an authentic older-adult voice; local Kokoro/Piper added heavy RAM overhead.
          </li>
          <li>
            <strong className="text-[var(--text)]">STT:</strong> Deepgram Nova-3 (<code>multi</code>,{" "}
            <code>endpointing_ms=500</code>, keyterm <code>Margaret</code>, <code>$0.0092/min</code>{" "}
            streaming multilingual PAYG; Growth tier offers <code>$0.0050-$0.0078/min</code>), paired with{" "}
            <code>0.8s-3.5s</code> dynamic turn delay.
          </li>
          <li>
            <strong className="text-[var(--text)]">LLM:</strong> Gemini 3.5 Flash-Lite (default thinking config ={" "}
            <code>0</code> thinking tokens, <code>$0.30/$2.50</code> per 1M) with native failover to GroqCloud (
            <code>openai/gpt-oss-120b</code>, <code>reasoning_effort=&quot;low&quot;</code>,{" "}
            <code>$0.33/$0.71</code> per 1M).
          </li>
        </ul>

        <SectionHeading>3. Cost per Session &amp; Scaling (Verified Official Rates)</SectionHeading>
        <p className="mt-2 text-xs leading-relaxed text-[var(--text-muted)]">
          Prototype cost is <strong className="text-[var(--text)]">$0</strong> on free/build tiers
          (LiveKit Build: 1,000 agent mins / 5 concurrent). PAYG calculation for a{" "}
          <strong className="text-[var(--text)]">full 5-minute session</strong> (10 turns, 12,000 input /
          1,500 output tokens, 2,200 spoken chars) using published unit rates:
        </p>
        <TableWrap>
          <thead className="bg-[var(--surface-subtle)] text-[var(--text)]">
            <tr>
              <th className="px-3 py-2 font-semibold">Component</th>
              <th className="px-3 py-2 font-semibold">Official Unit Rate &amp; Calculation</th>
              <th className="px-3 py-2 text-right font-semibold">Exact USD</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)] text-[var(--text-muted)] tabular-nums">
            <tr>
              <td className="px-3 py-2 text-[var(--text)]">LiveKit Agent Runtime</td>
              <td className="px-3 py-2">5 min × $0.01/min (Ship/Scale overage rate)</td>
              <td className="px-3 py-2 text-right">$0.0500</td>
            </tr>
            <tr>
              <td className="px-3 py-2 text-[var(--text)]">Deepgram Nova-3 STT</td>
              <td className="px-3 py-2">5 min × $0.0092/min (multilingual PAYG)</td>
              <td className="px-3 py-2 text-right">$0.0460</td>
            </tr>
            <tr>
              <td className="px-3 py-2 text-[var(--text)]">Gemini 3.5 Flash-Lite</td>
              <td className="px-3 py-2">12k × $0.30/1M + 1.5k × $2.50/1M</td>
              <td className="px-3 py-2 text-right">$0.0074</td>
            </tr>
            <tr>
              <td className="px-3 py-2 text-[var(--text)]">Cartesia Sonic-3 TTS</td>
              <td className="px-3 py-2">2,200 chars × $0.05/1k ($5 Pro / 100k credits)</td>
              <td className="px-3 py-2 text-right">$0.1100</td>
            </tr>
            <tr>
              <td className="px-3 py-2 text-[var(--text)]">Alt: ElevenLabs Flash v2.5</td>
              <td className="px-3 py-2">2,200 chars × $0.04/1k</td>
              <td className="px-3 py-2 text-right">$0.0880</td>
            </tr>
            <tr className="bg-[var(--surface-subtle)] font-semibold text-[var(--text)]">
              <td className="px-3 py-2">Total (5-min max)</td>
              <td className="px-3 py-2 font-normal text-[var(--text-muted)]">
                3-min call (60% usage): $0.1280 Cartesia / $0.1148 ElevenLabs
              </td>
              <td className="px-3 py-2 text-right">$0.2134 / $0.1914</td>
            </tr>
          </tbody>
        </TableWrap>

        <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
          The in-app cost pill uses the exact same official unit rates in{" "}
          <code>agent/config.py</code> (including Deepgram Nova-3 PAYG <code>$0.0092/min</code>).
        </p>

        <TableWrap>
          <thead className="bg-[var(--surface-subtle)] text-[var(--text)]">
            <tr>
              <th className="px-3 py-2 font-semibold">Cohort (4,000 min/mo, 25 concurrent)</th>
              <th className="px-3 py-2 font-semibold">Prototype</th>
              <th className="px-3 py-2 font-semibold">Exact Monthly Total</th>
              <th className="px-3 py-2 font-semibold">Constraint / Trade-Off</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)] text-[var(--text-muted)] tabular-nums">
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">LiveKit Cloud (Current)</td>
              <td className="px-3 py-2">Build $0/mo</td>
              <td className="px-3 py-2">$630.68 Cartesia / $613.08 ElevenLabs</td>
              <td className="px-3 py-2 font-sans">Ship ($50) caps at 20 conc.; forces Scale ($500 base + AI)</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Pipecat Cloud + Daily</td>
              <td className="px-3 py-2">PAYG</td>
              <td className="px-3 py-2">$170.68 Cartesia / $153.08 ElevenLabs</td>
              <td className="px-3 py-2 font-sans">$40 agent-1x + $0 WebRTC voice + AI stack</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">ElevenAgents Scale</td>
              <td className="px-3 py-2">Free trial</td>
              <td className="px-3 py-2">$325.84 ($299 + 262×$0.08 + $5.88 LLM)</td>
              <td className="px-3 py-2 font-sans">30 concurrent; monthly billing; higher lock-in</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium text-[var(--text)]">Anam Avatar (Optional)</td>
              <td className="px-3 py-2">Free (30 min)</td>
              <td className="px-3 py-2">$539.00 Growth ($299 + 2k×$0.12)</td>
              <td className="px-3 py-2 font-sans">Max 5 conc. (Pro $999: 10 conc.; 25 needs Enterprise)</td>
            </tr>
          </tbody>
        </TableWrap>

        <SectionHeading>4. Guardrails, Limitations &amp; Next Steps</SectionHeading>
        <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-muted)]">
          <li>
            <strong className="text-[var(--text)]">Built-in guardrails:</strong> Zero real resident or
            student data; explicit consent checkbox; pre-flight mic check before token minting; atomic
            Upstash Redis quota (4 sessions / 24h / IP); 5m session cap, 5m JWT TTL, 60s finalized-speech
            idle timeout, 25-turn cap; <code>preemptive_generation=False</code>; Origin &amp; 1 KB body caps.
          </li>
          <li>
            <strong className="text-[var(--text)]">Why no Llama Prompt Guard:</strong> Adding a per-turn
            classifier introduces extra latency, another API dependency, and false positives on normal
            conversational resets. With zero PII, no write tools, and one non-destructive tool, local 0 ms /
            $0 regex checks plus least-privilege tooling provide proportional safety.
          </li>
          <li>
            <strong className="text-[var(--text)]">Limitations:</strong> Delivery awareness uses WPM and
            interruption timing rather than raw acoustic prosody (pitch/volume); output sanitization runs at
            the transcript layer to avoid adding streaming TTS latency; distress detection relies on semantic
            LLM tool calling backed by a deterministic server-side lockout (<code>StopResponse</code>) rather
            than a separate secondary safety classifier; single English-first scenario; free-tier concurrency
            caps limit public load.
          </li>
          <li>
            <strong className="text-[var(--text)]">Next steps:</strong> Migrate hosting to Pipecat Cloud +
            Daily or self-hosted LiveKit for 25+ classrooms; evaluate the optional hosted{" "}
            <Link href="/avatar-preview" className="font-medium text-[var(--accent)] underline underline-offset-2">
              Anam video preview
            </Link>{" "}
            for non-verbal cues; add LTI/SSO rubrics, more aged-care scenarios, and voice regression evals.
          </li>
        </ul>
      </article>
    </main>
  );
}

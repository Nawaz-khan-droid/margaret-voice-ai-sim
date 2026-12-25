# Margaret — Design Note

**Aged-Care Communication Practice · Architecture, Cost & Trade-Offs**

Margaret is a live voice prototype where a student or visitor speaks with an 82-year-old residential care resident with mild memory loss who is reluctant to shower. This note summarizes how the prototype meets the brief, why a cascaded pipeline was chosen, verified per-session costs, limitations, and next steps.

---

## 1. Assignment Requirements (Mapped 1:1 to Code)

| Requirement | Implementation |
|---|---|
| Voice input & voice reply | Full-duplex WebRTC audio via LiveKit Cloud (`LiveKitRoom` ↔ Python worker): Deepgram Nova-3 STT → Gemini/Groq LLM → Cartesia/ElevenLabs TTS. |
| Stay in character & remember earlier turns | Isolated per-room `ChatContext` + `AgentSession(userdata=SessionMemory())` tracks comforts offered, promises, and rapport stage; explicitly wiped on close. |
| Respond differently when rushed vs. patient | Prompt progression + live delivery tracking (`WPM ≥ 150` fast / `≤ 125` calm and barge-in interruption count) inject a turn-scoped internal cue before each reply. |
| Step out of character on distress → trainer | `trigger_distress_support` sets a sticky `support_mode_active` lockout (`StopResponse` on further turns), disables mic, shows a **Support pause** banner, and directs the user to a trainer. |
| End with short feedback | Clicking **End session** (after speaking) sends `margaret.feedback.request`; worker returns structured JSON on **Communication**, **Consent**, **Dignity**, and **Next time**. |

---

## 2. Architecture & Model Selection

### Pipeline Choice: Cascaded vs. Native S2S vs. Managed Platforms

| Approach | Strengths | Trade-Offs | Verdict |
|---|---|---|---|
| **Cascaded on LiveKit** (`Deepgram + Gemini + Cartesia`) | Full control over turn state, WPM/interruption cues, deterministic safety lockout, exact transcript for rubric feedback | Slightly higher latency than native S2S (~1.0–1.5s) | **Chosen** — strongest safety & rubric control |
| **Gemini Live (S2S)** | Native audio-to-audio expressiveness | Lower multi-turn tool/instruction determinism, higher audio-context billing, tight free-tier caps | Rejected for clinical training guardrails |
| **ElevenAgents (Managed)** | Fast setup, bundled stack | Vendor lock-in, less control over custom WPM/barge-in cues, higher cohort cost | Rejected for flexibility & cost |

### Voice (TTS), STT & LLM Choices

- **The "82-year-old voice" constraint:** Most streaming TTS catalogs skew young and bright.
  - **Primary — Cartesia Sonic-3 (`Tamsin`, `speed=0.82`, `$0.05/1k chars`):** Warm, unhurried cadence suited to residential aged care, running at 24 kHz.
  - **Alternative — ElevenLabs Flash v2.5 (`Eleanor`, `speed=0.80`, `pcm_24000`, `$0.04/1k chars`):** Selectable in the UI before joining. Uncompressed `pcm_24000` avoids the plugin's lossy default MP3 + resampling overhead.
  - **Automatic fallback — ElevenLabs Flash v2.5 (`Lily`, premade free-tier `pFZP5JQG7iQjIQuC4Bku`, `pcm_24000`, `sticky=True`):** Used if Cartesia errors (e.g., HTTP `402` exhausted credits). Premade voices work reliably on the Free API tier where Voice Library voices fail.
  - **Rejected:** Deepgram Aura-2 (lacked an authentic older-adult voice) and local Kokoro/Piper (higher worker RAM overhead and weaker streaming latency).
- **STT — Deepgram Nova-3 (`language="multi"`, `endpointing_ms=500`, `keyterm=["Margaret"]`, `$0.0092/min` PAYG):** Reliable streaming accuracy with domain name boosting; paired with `0.8s–3.5s` dynamic turn endpointing so Margaret waits through natural pauses. *(Deepgram Growth tier offers `$0.0050–$0.0078/min` at higher volume; `agent/config.py` matches the official `$0.0092/min` PAYG rate.)*
- **LLM — Gemini 3.5 Flash-Lite (`$0.30/1M` in, `$2.50/1M` out) → GroqCloud (`openai/gpt-oss-120b`, `$0.33/1M` in, `$0.71/1M` out):** Gemini runs with its **default thinking config (`0` thinking tokens)** to avoid extra TTFT latency spikes, capped at `250` output tokens (`420` for feedback). GroqCloud (`reasoning_effort="low"`) provides automatic failover via LiveKit's `FallbackAdapter`.

---

## 3. Cost per Session & Scaling (Verified Official Rates)

- **Prototype cost:** **`$0`** using free/build tiers (LiveKit Build: 1,000 agent mins / 5 concurrent, Deepgram signup credit, Google AI Studio Free, Cartesia/ElevenLabs Free, Vercel Hobby, Upstash Redis Free).
- **PAYG cost — full 5-minute session** *(10 turns, 12,000 input / 1,500 output tokens, 2,200 spoken chars; calculated from official published unit rates)*:

| Component | Official Unit Rate & Calculation | Exact Cost (USD) |
|---|---|---|
| LiveKit Agent Runtime | 5 min × `$0.01/min` *(Ship/Scale overage rate)* | `$0.0500` |
| Deepgram Nova-3 STT | 5 min × `$0.0092/min` *(streaming multilingual PAYG)* | `$0.0460` |
| Gemini 3.5 Flash-Lite | 12k × `$0.30/1M` + 1.5k × `$2.50/1M` | `$0.0074` |
| Cartesia Sonic-3 TTS | 2,200 chars × `$0.05/1k` *(`$5/mo` Pro / 100k credits)* | `$0.1100` |
| *(Alt: ElevenLabs Flash v2.5)* | *(2,200 chars × `$0.04/1k`)* | *(`$0.0880`)* |
| **Total (5-min max)** | **3-min call (60% usage): `$0.1280` Cartesia / `$0.1148` ElevenLabs** | **`$0.2134` Cartesia / `$0.1914` ElevenLabs** |

### Cohort Scaling (4,000 mins/mo = 800 × 5-min sessions, 25 concurrent)

AI stack for 800 sessions: Deepgram STT (`$36.80`) + Gemini LLM (`$5.88`) + TTS (`$88.00` Cartesia / `$70.40` ElevenLabs) = **`$130.68/mo`** (Cartesia) or **`$113.08/mo`** (ElevenLabs).

| Infrastructure | Prototype Tier | Exact Monthly Total (4,000 min) | Key Constraint / Trade-Off |
|---|---|---|---|
| **LiveKit Cloud (Current)** | Build `$0/mo` (1k min, 5 conc.) | **`$630.68`** Cartesia / **`$613.08`** ElevenLabs *(Scale `$500` + AI)* | Ship (`$50/mo`) caps at 20 concurrent, forcing Scale (`$500/mo`, 50k min, 600 conc.) |
| **Pipecat Cloud + Daily** | PAYG | **`$170.68`** Cartesia / **`$153.08`** ElevenLabs *(`$40` `agent-1x` + `$0` WebRTC + AI)* | `$0.01/min` active compute, free 1:1 WebRTC voice, no 20-concurrent cliff |
| **ElevenAgents Scale** | Free trial | **`$325.84`** *(`$299` for 3,738 min + 262 × `$0.08` + `$5.88` LLM)* | 30 concurrent included; billed monthly (`$249.17/mo` annual); higher vendor lock-in |
| **Anam Video Avatar (Optional)** | Free `$0/mo` (30 min, 1 conc.) | **`$539.00`** on Growth *(`$299` for 2k min + 2k × `$0.12`)* — **5 conc. max** | Pro is `$999/mo` (8k min, 10 conc.); 25 concurrent requires Enterprise custom pricing |

---

## 4. Guardrails, Limitations & Next Steps

- **Guardrails:** No real student or resident data; explicit consent checkbox before joining; pre-flight `getUserMedia` check before `/api/token`; atomic Upstash Redis quota (`4 sessions / 24h / IP`); `5m` session cap, `5m` JWT TTL, `60s` finalized-speech idle timeout, `25`-turn limit; `preemptive_generation=False`; Origin/body-size checks.
- **Why deterministic regex over Llama Prompt Guard:** Calling an external guard classifier per turn adds latency, rate-limit risk, and false positives on normal conversational resets (*"forget that, let's start over"*). Because the worker holds zero PII, has no write tools, and exposes only one non-destructive tool (`trigger_distress_support`), local 0 ms / `$0` checks (`is_role_switch_attempt`, `contains_prompt_leak`) plus least-privilege tooling give proportional protection.
- **Limitations:** Delivery awareness uses WPM and interruption timing rather than raw acoustic prosody (pitch/volume); output sanitization runs at the transcript layer to avoid adding streaming TTS latency; distress detection relies on semantic LLM tool calling backed by a deterministic server-side lockout (`StopResponse`) rather than a separate secondary safety classifier; single English-first scenario; free-tier concurrency caps limit public load.
- **Next steps:** (1) Move worker hosting to Pipecat Cloud + Daily or self-hosted LiveKit for 25+ concurrent classrooms; (2) evaluate the optional hosted **Anam** video avatar (`/avatar-preview`) for non-verbal dementia cues without coupling it to the voice worker; (3) add LTI/SSO educator rubrics, extra scenarios (medication refusal, sundowning), and automated voice regression tests.

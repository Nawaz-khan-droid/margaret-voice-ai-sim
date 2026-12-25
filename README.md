# Margaret — Aged-Care Voice Simulation

Voice AI aged-care communication practice: talk live with **Margaret**, an 82-year-old resident with mild memory loss who is reluctant to shower this morning. Built to practise consent, dignity, and unhurried negotiation without real student or resident data.

<p align="center">
  <em>Live Demo · 3-Min Demo Video · One-Page Design Note (links added on submission)</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js_15-000000?style=for-the-badge&logo=nextdotjs&logoColor=white" alt="Next.js 15" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Python_3.12-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12" />
  <img src="https://img.shields.io/badge/LiveKit_Agents-0A0A0A?style=for-the-badge&logo=livekit&logoColor=white" alt="LiveKit Agents" />
  <img src="https://img.shields.io/badge/Upstash_Redis-00E9A3?style=for-the-badge&logo=upstash&logoColor=000000" alt="Upstash Redis" />
  <img src="https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white" alt="Vercel" />
</p>
<p align="center">
  <img src="https://img.shields.io/badge/Deepgram_Nova--3-13EF93?style=for-the-badge&logo=deepgram&logoColor=000000" alt="Deepgram Nova-3" />
  <img src="https://img.shields.io/badge/Gemini_3.5_Flash--Lite-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white" alt="Gemini 3.5 Flash-Lite" />
  <img src="https://img.shields.io/badge/GroqCloud_API_·_gpt--oss--120b-F55036?style=for-the-badge&logoColor=white" alt="GroqCloud API openai/gpt-oss-120b" />
  <img src="https://img.shields.io/badge/Cartesia_Sonic--3-111827?style=for-the-badge&logoColor=white" alt="Cartesia Sonic-3" />
  <img src="https://img.shields.io/badge/ElevenLabs_Flash_v2.5-18181B?style=for-the-badge&logo=elevenlabs&logoColor=white" alt="ElevenLabs Flash v2.5" />
</p>

## Core Capabilities

- **Full-duplex voice over WebRTC:** Zero login required; browser streams mic audio and receives synthesized replies with barge-in support.
- **In-character session memory:** Remembers offers, comforts, and promises across turns inside isolated per-room RAM (`ChatContext` + `SessionMemory`), wiped on close.
- **Delivery-aware responses:** Tracks speaking pace (WPM) and interruptions so a rushed or forceful approach draws firmer pushback than a patient, respectful one.
- **Distress safety override:** Steps out of character on genuine personal distress (`trigger_distress_support`), locks further role-play, and directs the user to a trainer.
- **Structured post-session feedback:** Generates a concise end-of-session card covering **Communication**, **Consent**, **Dignity**, and a concrete **Next Step**.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Student / Visitor Browser"]
        UI["Next.js UI<br/>(LiveKitRoom + SessionView)"]
        Mic["Microphone / Speaker<br/>(WebRTC Audio)"]
    end

    subgraph Vercel["Vercel Hobby (web/ only)"]
        TokenAPI["/api/token<br/>GET quota · POST JWT mint<br/>(5m TTL, voice metadata,<br/>RoomAgentDispatch: margaret)"]
        Redis[("Upstash Redis<br/>4 sessions / 24h / IP")]
    end

    subgraph LK["LiveKit Cloud"]
        SFU["WebRTC SFU Room<br/>(margaret-xxxxxxxx)"]
        Dispatch["Explicit Dispatch<br/>(agent_name: margaret)"]
        Telemetry["Session Reports<br/>(uploaded on close)"]
        subgraph Worker["Python Worker Container (agent/)"]
            Core["livekit-agents 1.9.7<br/>MargaretAgent + AgentSession<br/>5-min cap · 60s idle timeout · 25 turns<br/>WPM + interruption tracking"]
            Secrets["LiveKit Cloud Secrets<br/>(provider API keys)"]
        end
    end

    subgraph Providers["External AI Providers"]
        STT["Deepgram Nova-3<br/>STT (multi, 500ms endpointing)"]
        LLM1["Gemini 3.5 Flash-Lite<br/>Primary LLM"]
        LLM2["Groq openai/gpt-oss-120b<br/>Fallback LLM"]
        TTS1["Cartesia Sonic-3<br/>Tamsin (0.82x)"]
        TTS2["ElevenLabs Flash v2.5<br/>Eleanor / Lily fallback<br/>(pcm_24000, 0.80x)"]
    end

    UI -->|"1. GET quota / POST token {voice}"| TokenAPI
    TokenAPI <-->|"atomic Lua eval"| Redis
    TokenAPI -->|"JWT + serverUrl"| UI
    Mic <-->|"2. WebRTC Audio (DTLS/SRTP)"| SFU
    SFU <-->|"DataChannels (SCTP):<br/>transcript · metrics · support · feedback"| UI
    SFU -->|"3. roomConfig.agents"| Dispatch --> Core
    SFU <-->|"4. Audio stream"| Core
    Secrets -.->|"env injection"| Core
    Core -->|"audio"| STT
    Core -->|"LLM FallbackAdapter"| LLM1
    LLM1 -.->|"on timeout/error"| LLM2
    Core -->|"TTS FallbackAdapter (sticky)"| TTS1
    TTS1 -.->|"on HTTP 402/error"| TTS2
    Core -->|"on shutdown"| Telemetry
```

### How WebRTC Works in LiveKit Cloud

LiveKit acts as a **WebRTC SFU (Selective Forwarding Unit)** so browser audio stays encrypted end-to-end between client and cloud without exposing provider keys or the worker's IP:

1. **Mic probe & token (`POST /api/token`):** The UI checks `getUserMedia({ audio: true })` before calling the server so blocked microphones never spend a session slot. The API verifies origin, enforces the IP cap via Upstash Redis, and returns a `5m` JWT carrying `{ voice }` metadata and `RoomAgentDispatch(agentName: "margaret")`.
2. **WebRTC connection (WebSocket for signaling only):** `LiveKitRoom` uses a brief WebSocket handshake solely to exchange WebRTC **SDP** (Opus audio) and **ICE** (UDP/STUN/TURN) setup messages. All live audio and DataChannels then run directly over **WebRTC** (encrypted **DTLS + SRTP** media and **SCTP** data), not over WebSocket.
3. **Explicit worker dispatch:** Creating the room dispatches only the worker registered with `agent_name="margaret"`. It reads participant metadata to select **Tamsin** (Cartesia) or **Eleanor** (ElevenLabs) and creates fresh per-room memory.
4. **Full-duplex audio + sideband DataChannels:** Audio flows continuously **Browser → SFU → Worker → STT/LLM/TTS → SFU → Browser**, with Silero VAD handling barge-in interruptions. Reliable **SCTP DataChannels** on the same connection carry `margaret.transcript`, `margaret.metrics` (including the synced `5:00` countdown), `margaret.support`, `margaret.feedback.request`, and `margaret.feedback`.
5. **Teardown:** On hang-up, 60s silence, 25 turns, or the 5-minute cap, the worker publishes feedback (if spoken), disconnects the room, logs the session summary, clears `SessionMemory`, and exits.

<details>
<summary><strong>Key Engineering Details (Failover, Latency, Safety & Memory)</strong></summary>

- **Provider failover:** Native LiveKit `FallbackAdapter` for LLM (Gemini `3.5-flash-lite` → Groq `openai/gpt-oss-120b` with `reasoning_effort="low"`) and TTS (`sticky=True` so exhausted providers stop getting background probes mid-session). If Cartesia fails (e.g. HTTP `402`), it falls over to ElevenLabs' free-tier premade voice **Lily** (`pFZP5JQG7iQjIQuC4Bku`) at uncompressed `pcm_24000` (separate from the selectable **Eleanor** voice in the UI).
- **Latency & turn handling:** Prewarmed Silero VAD per worker, streaming Deepgram Nova-3 (`interim_results=True`, `500ms` endpointing), default Gemini thinking config (`0` thinking tokens), and uncompressed `pcm_24000` audio output. `preemptive_generation=False`, dynamic endpointing (`0.8s–3.5s`), and `UserTurnLimitOptions(max_words=150, max_duration=45s)` protect conversational pacing and credit usage.
- **Delivery awareness:** Tracks WPM (`≥150` fast / `≤125` calm) and interruptions per turn, injecting a turn-scoped internal delivery cue without altering stored transcripts.
- **Safety & prompt hygiene:** `trigger_distress_support` sets a sticky `support_mode_active` lockout (`StopResponse` on subsequent turns) and emits `margaret.support`. Lightweight regex guards detect speech-based role-switch attempts (`is_role_switch_attempt`) and scrub leaked markers from transcripts (`contains_prompt_leak`).
- **Telemetry:** Worker emits `[TURN]`, `[LLM]`, `[TTS]`, `[LATENCY]`, and `[SESSION_SUMMARY]` logs; UI shows one quiet pill (`latency / $cost`) with a collapsible breakdown and fallback indicator.
- **Memory model:** Isolated per-room `ChatContext` + `AgentSession(userdata=SessionMemory())`, explicitly cleared in `ctx.add_shutdown_callback(...)`. No cross-session database is used.

</details>

## Repository Layout

```text
margaret-voice-sim/
├── agent/                      Python 3.12 LiveKit worker (LiveKit Cloud)
│   ├── agent.py                Entrypoint, pipeline, failover, caps, safety tool, feedback
│   ├── config.py               AGENT_NAME, constants, pricing rates, env validation
│   ├── events.py               DataChannel contracts (transcript, metrics, support, feedback)
│   ├── prompt.py               Persona instructions, Guardrails, SessionMemory, rubric
│   ├── telemetry.py            Session cost & provider attribution tracker
│   ├── livekit.toml            LiveKit Cloud project/agent ID (no secrets)
│   ├── Dockerfile              Container image for LiveKit Cloud
│   ├── .dockerignore
│   ├── requirements.txt
│   ├── scripts/smoke_test.py   End-to-end greeting check (explicit dispatch)
│   ├── tests/test_core.py      Unit tests (config, events, prompt, safety, cost math)
│   └── .env.example
├── web/                        Next.js App Router UI (Vercel)
│   ├── app/page.tsx            Consent notice, mic probe, chime, quota display, feedback card
│   ├── app/api/token/route.ts  GET quota peek + POST JWT mint with explicit agent dispatch
│   ├── components/SessionView.tsx  Call panel, synced 5:00 timer, Support banner, transcript, metrics pill
│   ├── lib/contract.ts         AGENT_NAME, wire contracts, defensive parsers
│   ├── lib/rateLimit.ts        Upstash Redis atomic Lua limiter + in-memory fallback
│   └── .env.example
├── .vercelignore               Excludes agent/ from Vercel deploys
├── .gitignore
└── README.md
```

## Local Setup

### 1. Environment files

```powershell
Copy-Item agent\.env.example agent\.env
Copy-Item web\.env.example web\.env.local
```

Fill in keys in both files (`GROQ_API_KEY` in `agent/.env` is optional). Never commit `.env` or `.env.local`.

### 2. Python worker

```powershell
cd agent
uv venv --python 3.12 .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
cd ..
.\agent\.venv\Scripts\python.exe agent\agent.py dev
```

`agent.py` loads `agent/.env` relative to its own path regardless of working directory. Wait for `registered worker`.

### 3. Web app

```powershell
cd web
pnpm install
pnpm dev
```

Open `http://localhost:3000`, accept the privacy notice, pick **Tamsin** or **Eleanor**, and click **Start session**.

## Verification

```powershell
.\agent\.venv\Scripts\python.exe -m unittest discover -s agent\tests -v
.\agent\.venv\Scripts\python.exe agent\scripts\smoke_test.py
pnpm --dir web typecheck
pnpm --dir web build
```

## Deployment & Credit Protection

### 1. UI on Vercel (`web/` only)

1. Import this repository in Vercel and set **Root Directory** to **`web`**.
2. Configure Environment Variables (do **not** add Python AI provider keys to Vercel):
   - `NEXT_PUBLIC_LIVEKIT_URL` — your LiveKit Cloud WebSocket URL (`wss://<project-subdomain>.livekit.cloud`)
   - `LIVEKIT_API_KEY`
   - `LIVEKIT_API_SECRET`
   - `KV_REST_API_URL` & `KV_REST_API_TOKEN` *(auto-injected when linking Upstash Redis via Vercel Marketplace; `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are also supported)*
   - `RATE_LIMIT_BYPASS_IPS` *(optional comma-separated allowlist)*
3. Deploy, then link **Upstash Redis (Free Tier)** from the Vercel project's **Storage** tab and redeploy so the `4 / 24h` quota persists across serverless cold starts.

### 2. Python worker on LiveKit Cloud

From `agent/` (with `lk` CLI signed in via `lk cloud auth`):

```powershell
cd agent
lk agent deploy
```

Use `lk agent update-secrets` (or the LiveKit Cloud dashboard) to rotate `DEEPGRAM_API_KEY`, `GOOGLE_API_KEY`, `CARTESIA_API_KEY`, `ELEVEN_API_KEY`, or optional `GROQ_API_KEY` — LiveKit performs a rolling restart automatically without needing a code redeploy.

### 3. Built-in Guardrails & Rate Limits

- **IP quota:** `4` sessions per `24h` (server-side UTC via atomic Upstash Redis Lua script, fail-open with warning if unavailable; `GET /api/token` displays real usage in the UI).
- **Session caps:** `5`-minute hard limit, `60`-second finalized-speech idle timeout, `25`-turn cap, and `5m` JWT TTL.
- **Request & turn bounds:** Same-origin `Origin`/`Sec-Fetch-Site` checks, `1 KB` body limit, `UserTurnLimitOptions(max_words=150, max_duration=45s)`, `max_output_tokens=250`, and `preemptive_generation=False`.
- **Dashboard limits:** Set monthly spending caps directly in Deepgram, Google AI Studio, Cartesia, ElevenLabs, and LiveKit Cloud before sharing a public link.

## Verified Environment

- Python 3.12.14, `livekit-agents 1.9.7`, plugins `deepgram/google/cartesia/elevenlabs/groq/silero 1.9.7`
- Node 26.4.0, pnpm 12.4.1, Next.js 15.5.31, React 19, `@livekit/components-react 2.9.26`, `livekit-client 2.26.3`, `livekit-server-sdk 2.21.0`

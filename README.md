# Margaret - Aged-Care Voice Simulation

Live voice practice for aged-care students: talk with **Margaret** (82, mild memory loss, reluctant to shower this morning) and practise consent, dignity, and unhurried communication.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Student Browser"]
        UI["Next.js UI<br/>(LiveKitRoom + SessionView)"]
        Mic["Microphone / Speaker<br/>(WebRTC Audio)"]
    end

    subgraph Vercel["Vercel Hobby (web/ only)"]
        TokenAPI["POST /api/token<br/>IP rate limit + JWT mint<br/>(15m TTL, voice metadata)"]
    end

    subgraph LK["LiveKit Cloud"]
        SFU["WebRTC SFU Room<br/>(margaret-xxxxxxxx)"]
        Dispatch["Auto-Dispatch<br/>(no agent_name)"]
        Telemetry["Session Reports<br/>(uploaded on close)"]
        subgraph Worker["Python Worker Container (agent/)"]
            Core["livekit-agents 1.9.7<br/>MargaretAgent + AgentSession<br/>5-min cap · 60s idle timeout<br/>WPM + interruption tracking"]
            Secrets["LiveKit Cloud Secrets<br/>(provider API keys)"]
        end
    end

    subgraph Providers["External AI Providers"]
        STT["Deepgram Nova-3<br/>STT (multi, 500ms endpointing)"]
        LLM1["Gemini 3.5 Flash-Lite<br/>Primary LLM"]
        LLM2["Groq gpt-oss-20b<br/>Fallback LLM"]
        TTS1["Cartesia Sonic-3<br/>Tamsin (0.82x)"]
        TTS2["ElevenLabs Flash v2.5<br/>Eleanor / Lily fallback<br/>(pcm_24000, 0.80x)"]
    end

    UI -->|"1. POST /api/token {voice}"| TokenAPI
    TokenAPI -->|"JWT + serverUrl"| UI
    Mic <-->|"2. WebRTC Audio"| SFU
    SFU <-->|"DataChannels:<br/>transcript · metrics · support · feedback"| UI
    SFU -->|"3. Room created"| Dispatch --> Core
    SFU <-->|"4. Audio stream"| Core
    Secrets -.->|"env injection"| Core
    Core -->|"audio"| STT
    Core -->|"LLM FallbackAdapter"| LLM1
    LLM1 -.->|"on timeout/error"| LLM2
    Core -->|"TTS FallbackAdapter"| TTS1
    TTS1 -.->|"on HTTP 402/error"| TTS2
    Core -->|"on shutdown"| Telemetry
```

- **Distress safety override:** `trigger_distress_support` tool sets a hard `support_mode_active` lockout (`StopResponse` on subsequent turns) and publishes `margaret.support` so the UI shows a calm Support pause banner directing the student to their trainer.
- **End-of-session feedback:** Clicking **End session** after speaking sends `margaret.feedback.request`; the worker generates concise JSON feedback on **communication, consent, dignity, and next step** (via Gemini, Groq fallback) and returns it on `margaret.feedback` for the post-call summary card.
- **Failover:** Uses LiveKit's native `FallbackAdapter` for both LLM and TTS. If Cartesia returns an error (such as HTTP `402` out of credits), it falls over to ElevenLabs' free-tier premade voice **Lily** (`pFZP5JQG7iQjIQuC4Bku`) at uncompressed `pcm_24000` (avoiding the plugin's default lossy `mp3_22050_32` and `22050 -> 24000 Hz` resampling).
- **Turn handling:** `preemptive_generation=False` with dynamic endpointing (`min_delay=0.8s`, `max_delay=3.5s`) so students aren't cut off and partial utterances don't burn extra LLM/TTS credits.
- **Delivery awareness:** Tracks student speaking pace (WPM) and interruptions per turn and passes a turn-scoped internal delivery cue to Margaret.
- **Telemetry:** LiveKit Cloud receives worker session reports automatically, backend logs emit `[TURN]`, `[LLM]`, `[TTS]`, `[LATENCY]`, and `[SESSION_SUMMARY]`, and the UI shows one quiet pill (`latency / $cost`) with a collapsible breakdown card (including a fallback notice when TTS failover is active).
- **Memory model:** Within a single room, `AgentSession` maintains full conversation history in `ChatContext`. Cross-session persistence is intentionally not enabled.

## Repository Layout

```text
margaret-voice-sim/
├── agent/                      Python 3.12 LiveKit worker (deploy to LiveKit Cloud)
│   ├── agent.py                Entrypoint, pipeline, failover, caps, transcript + metrics
│   ├── config.py               Constants, verified pricing rates, fail-fast env validation
│   ├── events.py               DataChannel contracts (margaret.transcript, margaret.metrics)
│   ├── prompt.py               Versioned persona prompt + WPM/interruption delivery cues
│   ├── telemetry.py            Backend cost & provider attribution tracker
│   ├── Dockerfile              Container image for LiveKit Cloud deployment
│   ├── .dockerignore
│   ├── requirements.txt
│   ├── scripts/smoke_test.py   Joins a test room and expects the greeting transcript
│   ├── tests/test_core.py      Unit tests for pure helpers and cost math
│   └── .env.example
├── web/                        Next.js App Router UI (deploy to Vercel)
│   ├── app/page.tsx            Idle screen, token request, LiveKitRoom lifecycle
│   ├── app/api/token/route.ts  Mints scoped LiveKit tokens with IP rate limiting
│   ├── components/SessionView.tsx  Call panel, controls, transcript, compact metrics pill
│   ├── lib/contract.ts         UI half of the wire contracts + defensive parsers
│   ├── lib/rateLimit.ts        Bounded sliding-window IP rate limiter
│   └── .env.example
├── .vercelignore               Belt-and-suspenders exclusion of agent/ on Vercel
├── .gitignore
└── README.md
```

## Local Setup

### 1. Environment files

```powershell
Copy-Item agent\.env.example agent\.env
Copy-Item web\.env.example web\.env.local
```

Fill in the keys in both files. `GROQ_API_KEY` in `agent/.env` is optional (enables LLM failover). Never commit `.env` or `.env.local`.

### 2. Python worker

```powershell
cd agent
uv venv --python 3.12 .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
cd ..
.\agent\.venv\Scripts\python.exe agent\agent.py dev
```

`agent.py` loads `agent/.env` relative to its own file path, so it works from either the repo root or `agent/`. Wait for `registered worker`.

### 3. Web app

```powershell
cd web
pnpm install
pnpm dev
```

Open `http://localhost:3000`, choose **Tamsin** or **Eleanor**, click **Start session**, and allow microphone access.

## Verification

```powershell
# Unit tests
.\agent\.venv\Scripts\python.exe -m unittest discover -s agent\tests -v

# End-to-end smoke test (worker must be running)
.\agent\.venv\Scripts\python.exe agent\scripts\smoke_test.py

# Web typecheck + production build
pnpm --dir web typecheck
pnpm --dir web build
```

## Deployment (Vercel Hobby + LiveKit Cloud Free)

### 1. UI on Vercel (`web/` only)

1. Push this repo to GitHub.
2. In Vercel, click **Add New → Project** and import the GitHub repo.
3. Under **Root Directory**, select **`web`** (this ensures Vercel builds only Next.js and ignores `agent/`). `.vercelignore` is also present at the repo root as a safeguard.
4. Set these Environment Variables in Vercel (**no Python provider keys needed on Vercel**):
   - `NEXT_PUBLIC_LIVEKIT_URL`
   - `LIVEKIT_API_KEY`
   - `LIVEKIT_API_SECRET`
5. Deploy.

### 2. Python worker on LiveKit Cloud

Install the LiveKit CLI (`lk`), authenticate once (`lk cloud auth`), then from `agent/`:

```powershell
cd agent
lk agent create
# or after initial setup:
lk agent deploy
```

Set secrets in LiveKit Cloud (`DEEPGRAM_API_KEY`, `GOOGLE_API_KEY`, `CARTESIA_API_KEY`, `ELEVEN_API_KEY`, and optional `GROQ_API_KEY`). LiveKit injects `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` automatically.

### 3. Protecting your credits on a public URL

Built-in protections already active:
- `POST /api/token` IP rate limit (`4` sessions / `24`h server-side UTC per IP, up to 5 min each, HTTP `429` + `Retry-After`, optional `RATE_LIMIT_BYPASS_IPS`, optional Upstash Redis REST via `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`)
- `5`-minute hard session cap, `60`-second real-speech idle timeout, and `25`-turn session limit
- `UserTurnLimitOptions(max_words=150, max_duration=45s)` + `max_output_tokens=250` on live turns (`reasoning_effort="low"` on Groq fallback)
- Lightweight prompt-injection & leak guardrails (`is_role_switch_attempt`, `contains_prompt_leak`) alongside least-privilege tooling
- `preemptive_generation=False` and tuned endpointing to avoid wasted LLM/TTS calls

**Before sharing the Vercel URL broadly:**
- Note that the in-memory limiter in `web/lib/rateLimit.ts` resets on serverless cold starts and doesn't stop distributed traffic. For a public demo, add a shared passcode gate checked in `/api/token` (or use Vercel Deployment Protection on Pro) and set **hard spending caps / monthly limits** directly in your Deepgram, Google AI Studio, Cartesia, ElevenLabs, and LiveKit Cloud dashboards.

## Verified Environment

- Python 3.12.14, `livekit-agents 1.9.7`, plugins `deepgram/google/cartesia/elevenlabs/groq/silero/turn-detector 1.9.7`
- Node 26.4.0, pnpm 12.4.1, Next.js 15.5.31, React 19, `@livekit/components-react 2.9.26`, `livekit-client 2.26.3`, `livekit-server-sdk 2.21.0`

"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Video } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";

const ANAM_FRAME_URL =
  "https://lab.anam.ai/frame/cfc1bc66-0d11-4a35-97d3-b92a164c86c1";

export default function AvatarPreviewPage() {
  const [loaded, setLoaded] = useState(false);

  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-6 flex items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to voice simulator
        </Link>
        <div className="flex items-center gap-2">
          <Link
            href="/design-note"
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-muted)] transition hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
          >
            Design Note
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-badge-bg)] text-[var(--accent)]">
            <Video className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
              Optional Hosted Experiment
            </p>
            <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-[var(--text)]">
              Video Avatar Preview (Margaret)
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-muted)]">
              Separate from the primary LiveKit cascaded voice pipeline. This hosted Anam
              frame explores non-verbal visual cues without adding video code or latency to
              the main voice simulator.
            </p>
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]">
          {loaded ? (
            <div className="aspect-[3/2] w-full">
              <iframe
                src={ANAM_FRAME_URL}
                title="Margaret hosted Anam video avatar preview"
                width={720}
                height={480}
                allow="microphone"
                loading="lazy"
                className="h-full w-full border-0"
              />
            </div>
          ) : (
            <div className="flex aspect-[3/2] w-full flex-col items-center justify-center px-6 text-center">
              <p className="max-w-md text-sm leading-relaxed text-[var(--text-muted)]">
                The external video frame is not loaded until you click below, so opening this
                page never activates your microphone or consumes hosted avatar minutes.
              </p>
              <button
                type="button"
                onClick={() => setLoaded(true)}
                className="mt-5 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                Load video preview
              </button>
            </div>
          )}
        </div>

        <p className="mt-4 text-xs leading-relaxed text-[var(--text-muted)]">
          Please avoid sharing real personal details. For the rubric feedback card, WPM
          pacing cues, and distress support override, use the{" "}
          <Link
            href="/"
            className="font-medium text-[var(--accent)] underline underline-offset-2"
          >
            primary LiveKit voice simulator
          </Link>
          .
        </p>
      </section>
    </main>
  );
}

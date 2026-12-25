import { Github } from "lucide-react";

const REPO_URL = "https://github.com/Nawaz-khan-droid/margaret-voice-ai-sim";

export function SourceLink({ showLabel = true }: { showLabel?: boolean }) {
  return (
    <a
      href={REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="View source code on GitHub"
      title="View source code on GitHub"
      className={`inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-medium text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
        showLabel ? "w-9 sm:w-auto sm:px-3" : "w-9"
      }`}
    >
      <Github className="h-4 w-4 shrink-0" aria-hidden="true" />
      {showLabel && <span className="hidden sm:inline">Source Code</span>}
    </a>
  );
}

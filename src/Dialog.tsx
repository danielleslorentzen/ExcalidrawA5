import { useCallback, useState } from "react";

export interface ChoiceRequest {
  title: string;
  message: string;
  /** The first option is the default (focused, and the primary button). */
  options: { value: string; label: string }[];
}

interface Pending extends ChoiceRequest {
  resolve(value: string | null): void;
}

/** A small modal with a few buttons; `choose` resolves to the picked value, or null when cancelled. */
export function useChoice() {
  const [pending, setPending] = useState<Pending | null>(null);
  const choose = useCallback(
    (request: ChoiceRequest) =>
      new Promise<string | null>((resolve) => {
        setPending({
          ...request,
          resolve: (value) => {
            setPending(null);
            resolve(value);
          },
        });
      }),
    [],
  );
  return [pending, choose] as const;
}

export function ChoiceDialog({ title, message, options, resolve }: Pending) {
  return (
    <div className="a5-dialog-scrim" onClick={() => resolve(null)}>
      <div
        className="a5-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="a5-dialog-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && resolve(null)}
      >
        <h2 id="a5-dialog-title">{title}</h2>
        <p>{message}</p>
        <div className="a5-dialog-actions">
          <button className="a5-dialog-btn" onClick={() => resolve(null)}>
            Cancel
          </button>
          {options
            .slice()
            .reverse()
            .map((o, i) => (
              <button
                key={o.value}
                className={`a5-dialog-btn ${i === options.length - 1 ? "is-primary" : ""}`}
                autoFocus={i === options.length - 1}
                onClick={() => resolve(o.value)}
              >
                {o.label}
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}

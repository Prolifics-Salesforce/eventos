/**
 * The Prolifics Events mark: the Prolifics wordmark, a hairline, and EVENTS in spaced capitals.
 * The wordmark is a mask filled with the text colour, so it reads on the dark and the light theme alike.
 */
export function Brand({ size = "md", tagline = false }: { size?: "sm" | "md" | "lg" | "xl"; tagline?: boolean }) {
  return (
    <span className={`pbrand ${size}`} role="img" aria-label="Prolifics Events">
      <span className="row" aria-hidden="true">
        <span className="pw" />
        <span className="pe">Events</span>
      </span>
      {tagline && <span className="tag" aria-hidden="true">Vision to Value. <b>Faster.</b></span>}
    </span>
  );
}

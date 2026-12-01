/**
 * A file name that shortens with "…" to fit its row, keeping the extension (.jpg) in view.
 * Phone cameras name photos with long digit strings that would otherwise run off the screen.
 * The whole name stays in the page for screen readers, and shows on hover.
 */
export function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const hasExtension = dot > 0 && name.length - dot <= 6;
  const base = hasExtension ? name.slice(0, dot) : name;
  const extension = hasExtension ? name.slice(dot) : "";

  return (
    <span className="flex min-w-0" title={name}>
      <span className="truncate">{base}</span>
      {extension && <span className="shrink-0">{extension}</span>}
    </span>
  );
}

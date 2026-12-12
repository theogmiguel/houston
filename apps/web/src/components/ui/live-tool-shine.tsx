/**
 * The live tool row's highlight. A plain-text label gets a bright copy that the compositor
 * reveals through a moving mask; a rich label (a link, markdown) keeps the clipped-gradient
 * sweep, because a band of its content cannot be copied without copying its controls.
 */
export function liveToolShineClassName(copyText: string | null): string {
  return copyText === null ? "live-tool-shine-paint" : "live-tool-shine";
}

/** The masked bright copy of a plain label; render it inside the `live-tool-shine` element. */
export function LiveToolShineCopy({ text }: { text: string }) {
  return (
    <span aria-hidden="true" className="live-tool-shine-sweep">
      <span className="live-tool-shine-counter">
        <span className="live-tool-shine-copy">{text}</span>
      </span>
    </span>
  );
}

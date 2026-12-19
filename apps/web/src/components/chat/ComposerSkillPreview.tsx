import type { Translate } from "~/i18n/useT";

import { formatSkillKilobytes } from "./composerSkillExpansion";
import type { SkillExpandPreview } from "./useSkillExpandPreview";

/** The right column of the `:` skill menu: the highlighted skill's text, muted, scrolling with the pane. */
export function ComposerSkillPreview(props: { preview: SkillExpandPreview; t: Translate }) {
  const { preview, t } = props;
  if (preview.status === "idle") return null;
  if (preview.status === "loading") {
    return (
      <p role="status" className="text-(--houston) text-xs">
        {t("Reading skill…")}
      </p>
    );
  }
  if (preview.status === "error") {
    return (
      <div role="alert" className="flex flex-col gap-1 text-xs">
        <p className="text-destructive">{t("This skill could not be read.")}</p>
        <p className="text-(--houston) [overflow-wrap:anywhere]">{preview.message}</p>
      </div>
    );
  }
  const { skill } = preview;
  return (
    <div className="flex flex-col gap-1.5" data-composer-skill-preview-body="true">
      {skill.truncated ? (
        <p
          className="border-b border-(--border) pb-1.5 text-(--houston) text-2xs leading-4"
          data-composer-skill-truncated="true"
        >
          {t("Truncated at {limit}; the skill file is {total}.", {
            limit: formatSkillKilobytes(skill.limitBytes),
            total: formatSkillKilobytes(skill.totalBytes),
          })}
        </p>
      ) : null}
      <pre className="m-0 whitespace-pre-wrap font-mono text-(--houston) text-2xs leading-4 [overflow-wrap:anywhere]">
        {skill.body}
      </pre>
    </div>
  );
}

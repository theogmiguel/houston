import type { Translate } from "~/i18n/useT";

import {
  SKILL_PREVIEW_BODY_CLS,
  SKILL_PREVIEW_ERROR_CLS,
  SKILL_PREVIEW_ERROR_DETAIL_CLS,
  SKILL_PREVIEW_ERROR_TITLE_CLS,
  SKILL_PREVIEW_STATUS_CLS,
  SKILL_PREVIEW_TRUNCATED_CLS,
} from "../ui/composer-skill-recipes";

import { formatSkillKilobytes } from "./composerSkillExpansion";
import type { SkillExpandPreview } from "./useSkillExpandPreview";

/** The right column of the `:` skill menu: the highlighted skill's text, muted, scrolling with the pane. */
export function ComposerSkillPreview(props: { preview: SkillExpandPreview; t: Translate }) {
  const { preview, t } = props;
  if (preview.status === "idle") return null;
  if (preview.status === "loading") {
    return (
      <p role="status" className={SKILL_PREVIEW_STATUS_CLS}>
        {t("Reading skill…")}
      </p>
    );
  }
  if (preview.status === "error") {
    return (
      <div role="alert" className={SKILL_PREVIEW_ERROR_CLS}>
        <p className={SKILL_PREVIEW_ERROR_TITLE_CLS}>{t("This skill could not be read.")}</p>
        <p className={SKILL_PREVIEW_ERROR_DETAIL_CLS}>{preview.message}</p>
      </div>
    );
  }
  const { skill } = preview;
  return (
    <div className="flex flex-col gap-1.5" data-composer-skill-preview-body="true">
      {skill.truncated ? (
        <p className={SKILL_PREVIEW_TRUNCATED_CLS} data-composer-skill-truncated="true">
          {t("Truncated at {limit}; the skill file is {total}.", {
            limit: formatSkillKilobytes(skill.limitBytes),
            total: formatSkillKilobytes(skill.totalBytes),
          })}
        </p>
      ) : null}
      <pre className={SKILL_PREVIEW_BODY_CLS}>{skill.body}</pre>
    </div>
  );
}

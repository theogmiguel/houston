import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { resolveDesktopLocale, translateDesktop } from "../../i18n/translate.ts";

export type Translate = (
  source: string,
  params?: Readonly<Record<string, string | number>>,
) => string;

/** Resolves the strings for the language saved in client settings at the moment of the call. */
export const currentTranslate = Effect.gen(function* () {
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const stored = yield* clientSettings.get.pipe(Effect.orElseSucceed(Option.none));
  const locale = resolveDesktopLocale(Option.getOrNull(stored)?.language);
  const t: Translate = (source, params) => translateDesktop(locale, source, params);
  return { locale, t };
});

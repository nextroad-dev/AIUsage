import * as Localization from "expo-localization";

import { intlLocale, resolveLocale, setLocale, systemLocale } from "@/i18n";

afterEach(() => {
  setLocale("en");
  jest.restoreAllMocks();
});

it("uses a locale-specific BCP-47 number-formatting tag", () => {
  setLocale("en");
  expect(intlLocale()).toBe("en-US");
  setLocale("zh");
  expect(intlLocale()).toBe("zh-CN");
});

it.each([
  [[{ languageCode: "fr" }, { languageCode: "ZH" }], "zh"],
  [[{ languageCode: undefined, languageTag: "en-GB" }], "en"],
  [[{}, { languageTag: "zh-Hant" }], "zh"],
] as const)(
  "chooses the first supported native locale %#",
  (locales, expected) => {
    jest.spyOn(Localization, "getLocales").mockReturnValue(locales as never);
    expect(systemLocale()).toBe(expected);
  },
);

it.each(["zh-CN", "en-US"])(
  "falls back to Intl when native languages are unsupported: %s",
  (locale) => {
    jest
      .spyOn(Localization, "getLocales")
      .mockReturnValue([{ languageCode: "fr" }] as never);
    jest
      .spyOn(Intl, "DateTimeFormat")
      .mockReturnValue({ resolvedOptions: () => ({ locale }) } as never);
    expect(systemLocale()).toBe(locale.startsWith("zh") ? "zh" : "en");
    expect(resolveLocale("system")).toBe(locale.startsWith("zh") ? "zh" : "en");
  },
);

it("falls back safely when both native localization and Intl are unavailable", () => {
  jest.spyOn(Localization, "getLocales").mockImplementation(() => {
    throw new Error("missing native module");
  });
  jest.spyOn(Intl, "DateTimeFormat").mockImplementation(() => {
    throw new Error("missing Intl");
  });
  expect(systemLocale()).toBe("en");
  expect(resolveLocale("zh")).toBe("zh");
});

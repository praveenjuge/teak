import { Monitor, Moon, Sun } from "vadivam";

export const THEME_OPTIONS = [
  { value: "system", icon: Monitor, label: "useSystem" },
  { value: "light", icon: Sun, label: "useLight" },
  { value: "dark", icon: Moon, label: "useDark" },
] as const;

export type ThemeValue = (typeof THEME_OPTIONS)[number]["value"];

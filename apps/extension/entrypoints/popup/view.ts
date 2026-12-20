import {
  createTeakTranslator,
  intlLocale,
  type TeakNamespace,
  type TeakTranslator,
} from "@teak/i18n";
import { cva, type VariantProps } from "class-variance-authority";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  AudioLines,
  BookmarkCheck,
  Check,
  Ellipsis,
  File,
  FileText,
  Globe,
  type IconNode,
  Image,
  Info,
  LoaderCircle,
  Sparkles,
  Video,
  X,
} from "vadivam";
import type { PopupStatus, PopupTone, SavedItem } from "../../lib/popupStatus";
import { parseUrl } from "../../lib/restrictedUrl";
import { cn } from "../../lib/utils";
import type { PopupLocale } from "./Extension";

export const I18n = Schema.declare(
  (value: unknown): value is PopupLocale =>
    typeof value === "object" &&
    value !== null &&
    "locale" in value &&
    "messages" in value
);

const translators = new WeakMap<object, Map<string, unknown>>();

export const translate = <const N extends TeakNamespace>(
  i18n: PopupLocale,
  namespace: N
): TeakTranslator<N> => {
  let byNamespace = translators.get(i18n.messages);
  if (!byNamespace) {
    byNamespace = new Map();
    translators.set(i18n.messages, byNamespace);
  }
  const key = `${i18n.locale}:${namespace}`;
  const cached = byNamespace.get(key) as TeakTranslator<N> | undefined;
  if (cached) {
    return cached;
  }
  const made = createTeakTranslator<N>(i18n.locale, i18n.messages, namespace);
  byNamespace.set(key, made);
  return made;
};

/** The account menu's ⋯ button; SignedIn shows it inert while the menu's code loads. */
export const MenuTrigger = <M>(h: Html.H<M>, i18n: typeof I18n.Type) =>
  h.button
    .attr("aria-label", translate(i18n, "extension.popup")("menu"))
    .class(
      "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground flex size-8 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-[3px]"
    );

export const MenuTriggerIcon = <M>(h: Html.H<M>) =>
  Icon(h, Ellipsis, { class: "size-4" });

export const Icon = <M>(
  h: Html.H<M>,
  icon: IconNode,
  options: { readonly class?: string; readonly strokeWidth?: number } = {}
) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      fill: "none",
      height: "24",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": String(options.strokeWidth ?? 2),
      viewBox: "0 0 24 24",
      width: "24",
      xmlns: "http://www.w3.org/2000/svg",
    })
    .class("vadivam", options.class)
    .children(icon.map(([, attrs]) => h.path.attr("d", String(attrs.d ?? ""))));

export const buttonVariants = cva(
  "focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 inline-flex shrink-0 items-center justify-center gap-2 rounded-full text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        icon: "size-9 rounded-full",
        lg: "h-10 rounded-full px-6 has-[>svg]:px-4",
        sm: "h-8 gap-1.5 rounded-full px-3 has-[>svg]:px-2.5",
      },
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-destructive hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 text-white",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
        outline:
          "bg-background hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50 border",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
      },
    },
  }
);

export const Button = <M>(
  h: Html.H<M>,
  options: VariantProps<typeof buttonVariants> & { readonly class?: string }
) =>
  h.button
    .attrs({ "data-slot": "button", type: "button" })
    .class(
      buttonVariants({ size: options.size, variant: options.variant }),
      options.class
    );

const WORDMARK_SHAPES: ReadonlyArray<readonly [string, boolean]> = [
  [
    "M257.77 35.98C257.77 33.36 257.32 31.17 256.48 29.35L256.48 29.34L256.47 29.33C255.61 27.42 254.41 25.86 252.87 24.62L252.86 24.61L252.84 24.59C251.3 23.31 249.36 22.31 246.96 21.64L246.94 21.63L246.91 21.63C244.54 20.92 241.82 20.54 238.72 20.54C238.37 20.54 237.83 20.59 237.06 20.71L237 20.72L236.95 20.73C236.23 20.81 235.44 20.93 234.57 21.09L234.52 21.1L234.48 21.11C234.28 21.14 234.07 21.17 233.87 21.2L233.85 21.21C233.64 21.24 233.43 21.28 233.22 21.31C232.8 21.39 232.38 21.47 231.96 21.55L231.91 21.56L231.87 21.57C231.8 21.58 231.74 21.59 231.67 21.6L231.55 21.61C231.5 21.62 231.44 21.63 231.38 21.64C231.35 21.65 231.32 21.65 231.29 21.66C230.89 23.15 230.48 24.58 230.06 25.94C229.8 26.76 229.54 27.55 229.28 28.32C229.17 28.63 229.07 28.93 228.96 29.24C228.21 31.37 227.35 33.38 226.38 35.28L226.38 35.29L226.37 35.3C225.25 37.44 223.97 39.44 222.53 41.31C221.12 43.18 219.48 44.98 217.6 46.72L216.4 47.83L214.93 47.1C213.52 46.39 212.04 45.1 212.04 43.01C212.04 42.64 212.1 42.29 212.18 41.98L212.25 41.76C212.4 41.26 212.64 40.8 212.89 40.38C212.96 40.28 213.02 40.17 213.1 40.05C213.59 39.33 214.13 38.59 214.74 37.84L214.77 37.8L214.8 37.77C215.12 37.41 215.43 37.06 215.74 36.71C216.06 36.36 216.37 36.02 216.69 35.68C217.15 35.19 217.46 34.8 217.67 34.51C218.46 32.3 219.12 29.87 219.65 27.24L219.65 27.22L219.65 27.2C219.97 25.74 220.2 24.21 220.34 22.6C220.43 21.65 220.48 20.67 220.51 19.67V19.65C220.52 19.27 220.52 18.89 220.52 18.5V11.54C220.52 9.58 220.08 8.08 219.32 6.92L219.31 6.88L219.29 6.85C218.49 5.53 217.41 4.47 216.03 3.66L216 3.64L215.97 3.62C214.75 2.85 213.32 2.24 211.68 1.81L210.91 1.62C208.95 1.19 206.92 0.96 204.82 0.96C201.93 0.96 199.1 1.35 196.33 2.13L196.31 2.13L196.3 2.13C194.09 2.73 192.21 3.42 190.63 4.21V79.44L190.64 79.87C190.65 80.15 190.66 80.41 190.69 80.67C190.75 81.31 190.87 81.91 191.02 82.46C191.22 83.17 191.51 83.82 191.87 84.42C192.05 84.72 192.24 85 192.45 85.28C193.22 86.34 194.14 87.26 195.22 88.05C196.65 89.03 198.25 89.77 200.01 90.27C200.98 90.54 201.93 90.73 202.87 90.86C203.5 90.95 204.12 91 204.74 91.02L205.44 91.03C209.13 91.03 212.31 90.46 215.05 89.36L215.06 89.36C217.19 88.52 218.97 87.49 220.42 86.31C219.97 85.53 219.53 84.72 219.12 83.86C218.37 82.33 217.72 80.75 217.17 79.13L217.15 79.09L217.14 79.05C216.97 78.5 216.82 77.95 216.67 77.39C216.43 76.48 216.21 75.56 216.02 74.64L216.01 74.59L215.9 74C215.78 73.38 215.68 72.76 215.6 72.15C215.55 71.72 215.51 71.29 215.47 70.87L215.45 70.52C215.44 70.42 215.44 70.32 215.43 70.21C215.43 70.2 215.43 70.19 215.43 70.17L215.43 70.15L215.43 70.1L215.42 70.04C215.42 69.98 215.42 69.92 215.41 69.85L215.4 69.52C215.4 69.51 215.4 69.51 215.4 69.5C215.4 69.49 215.4 69.48 215.4 69.48L215.4 69.49L215.4 69.46C215.4 69.27 215.4 69.08 215.4 68.9V67.35L222.96 64.04L223.28 67.28C223.65 71.1 224.41 74.49 225.51 77.47C226.61 80.45 228.01 82.92 229.69 84.91C231.37 86.9 233.3 88.42 235.47 89.49C237.53 90.45 239.81 90.97 242.35 91.03C242.52 91.03 242.69 91.03 242.86 91.03C245.56 91.03 247.85 90.66 249.76 89.97L250.13 89.82C252.22 88.97 253.87 87.86 255.14 86.52C256.48 85.11 257.46 83.47 258.1 81.6L258.1 81.58L258.11 81.56C258.76 79.77 259.11 77.86 259.15 75.83L259.15 75.4L259.15 75.04C259.12 73.24 258.85 71.38 258.32 69.46L258.31 69.44L258.31 69.42C258.12 68.67 257.89 67.93 257.62 67.19C257.29 66.26 256.89 65.33 256.43 64.41C255.17 64.19 254 63.96 252.92 63.72L252.9 63.71C252.54 63.63 252.17 63.54 251.81 63.45C251.16 63.28 250.52 63.1 249.9 62.91C249.58 62.81 249.26 62.71 248.95 62.6C247.71 62.19 246.49 61.73 245.29 61.22L245.26 61.21L245.22 61.19C244 60.63 242.77 59.98 241.52 59.24L237.16 56.65L241.95 54.97C243.32 54.48 244.65 53.92 245.92 53.28C246.44 53.02 246.96 52.74 247.47 52.46C247.71 52.32 247.95 52.18 248.18 52.03C250.11 50.83 251.77 49.44 253.19 47.86C253.73 47.27 254.23 46.64 254.68 45.99C255.35 45.02 255.93 43.98 256.42 42.87C256.42 42.87 256.42 42.86 256.43 42.85L256.43 42.84L256.57 42.5C257.25 40.86 257.65 39.04 257.75 37.02C257.76 36.82 257.76 36.63 257.77 36.44C257.77 36.43 257.77 36.43 257.77 36.42L257.77 35.98Z",
    false,
  ],
  [
    "M95.47 67.46C99.23 67.46 102.69 67.04 105.84 66.22C108.96 65.41 111.59 64.2 113.77 62.6C114.6 61.98 115.36 61.29 116.04 60.54C116.45 58.69 117.02 56.92 117.77 55.25L117.79 55.2L117.81 55.16C118.57 53.52 119.45 51.99 120.45 50.56C120.54 49.8 120.6 49 120.62 48.17L120.63 47.47C120.63 46.68 120.59 45.9 120.53 45.13C120.51 44.96 120.5 44.79 120.48 44.62L120.42 44.13C120.39 43.85 120.35 43.58 120.31 43.31C120 41.28 119.45 39.33 118.67 37.45L118.4 36.83C117.85 35.58 117.2 34.39 116.47 33.27C116.19 32.84 115.9 32.43 115.6 32.02C115.31 31.63 115 31.24 114.68 30.86L114.68 30.85C114.61 30.77 114.55 30.7 114.49 30.63L114.22 30.31C113.69 29.72 113.13 29.14 112.54 28.58L112 28.09L111.75 27.85C109.07 25.48 105.82 23.58 101.96 22.19L101.95 22.19L101.94 22.18C97.99 20.72 93.5 19.96 88.44 19.96C83.71 19.97 79.22 20.73 74.98 22.26L74.19 22.55L74.18 22.55C71.23 23.7 68.55 25.21 66.14 27.08L66.08 27.12L66.07 27.13L66.02 27.18C65.72 27.41 65.42 27.65 65.12 27.9C64.71 28.25 64.3 28.61 63.91 28.98C63.72 29.16 63.54 29.34 63.35 29.52L63.34 29.53L63.33 29.55C61.79 31.09 60.4 32.83 59.17 34.76L59.1 34.86L59.08 34.89C58.94 35.12 58.8 35.35 58.66 35.58C57.83 36.97 57.07 38.47 56.39 40.06L56.08 40.84C56.03 40.98 55.97 41.13 55.92 41.27C55.89 41.36 55.86 41.44 55.83 41.52C55.8 41.61 55.77 41.69 55.74 41.77C55.71 41.85 55.68 41.93 55.65 42.02L55.63 42.1L55.62 42.11C55.6 42.16 55.58 42.22 55.56 42.28C55.51 42.44 55.46 42.6 55.41 42.76C55.37 42.89 55.33 43.02 55.29 43.15C54.71 45.08 54.27 47.14 53.99 49.33C53.93 49.81 53.88 50.31 53.83 50.8C53.83 50.87 53.82 50.94 53.81 51.01C53.81 51.07 53.8 51.14 53.8 51.21C53.68 52.59 53.62 54.02 53.62 55.51L53.63 56.55C53.66 58.29 53.79 59.97 53.99 61.59L54 61.67C54.01 61.73 54.02 61.79 54.03 61.85L54.03 61.88L54.03 61.89C54.05 62.05 54.08 62.22 54.1 62.38C54.24 63.36 54.42 64.31 54.63 65.25C54.77 65.87 54.92 66.48 55.09 67.08C55.41 68.24 55.78 69.37 56.21 70.46C56.38 70.89 56.56 71.32 56.75 71.74C58.46 75.57 60.75 78.84 63.59 81.58C66.79 84.57 70.66 86.9 75.23 88.56C79.52 90.06 84.32 90.88 89.66 90.97C98.75 91.05 109 90.45 118.5 86C116.13 83.63 115.69 73.1 115.5 70C109.42 73.18 102.34 75.16 95.53 75.16C93.44 75.16 91.35 74.99 89.26 74.67L89.23 74.66L89.21 74.66C87.16 74.29 85.3 73.86 83.65 73.34L83.62 73.33L83.6 73.32C81.95 72.76 80.52 72.11 79.35 71.37L79.31 71.35L79.28 71.33C78.16 70.56 76.8 69.29 76.8 67.4C76.8 67.02 76.84 66.65 76.9 66.29L76.92 66.15L76.96 66.02C77.16 65.31 77.56 64.63 78.22 64.1L79.51 63.07L80.92 63.92C82.65 64.96 84.79 65.82 87.37 66.48L87.86 66.6C90.32 67.17 92.85 67.46 95.47 67.46ZM95.54 46.37C95.54 47.82 94.94 49.09 93.84 50.02L93.84 50.03L93.83 50.03C93.79 50.07 93.75 50.1 93.7 50.14L93.7 50.14L93.69 50.14L93.69 50.15L93.61 50.2C92.65 50.91 91.49 51.17 90.41 51.23C90.23 51.24 90.06 51.24 89.88 51.24C88.75 51.24 87.67 51.11 86.68 50.8L86.62 50.78L86.55 50.76C85.77 50.47 85.06 50.15 84.46 49.78L83.09 48.97L83.34 47.39C83.56 45.94 84.13 44.6 85.16 43.54L85.37 43.33C86.64 42.14 88.25 41.64 89.95 41.64C90.02 41.64 90.1 41.64 90.17 41.64L90.39 41.65L90.43 41.65C90.47 41.66 90.5 41.66 90.53 41.66C90.54 41.66 90.55 41.66 90.56 41.66C90.56 41.66 90.57 41.66 90.57 41.66C90.58 41.66 90.59 41.66 90.6 41.66C90.61 41.66 90.62 41.67 90.63 41.67C90.64 41.67 90.66 41.67 90.67 41.67C90.68 41.67 90.69 41.67 90.71 41.67L90.74 41.68L90.78 41.68C90.8 41.68 90.81 41.68 90.83 41.69L90.86 41.69L90.9 41.69C91.03 41.71 91.16 41.73 91.29 41.75C91.29 41.75 91.3 41.75 91.31 41.75C91.31 41.75 91.31 41.75 91.31 41.75C91.32 41.75 91.32 41.76 91.33 41.76L91.34 41.76L91.35 41.76C91.36 41.76 91.37 41.76 91.37 41.76L91.38 41.77C91.4 41.77 91.41 41.77 91.43 41.78L91.48 41.78L91.5 41.79L91.53 41.8L91.55 41.8L91.57 41.8C91.61 41.81 91.66 41.82 91.71 41.84L91.74 41.84L91.75 41.84C91.76 41.85 91.77 41.85 91.78 41.85C91.83 41.86 91.88 41.88 91.92 41.89L91.94 41.89C91.95 41.9 91.96 41.9 91.97 41.9L91.99 41.91L92 41.91C92.01 41.91 92.02 41.92 92.03 41.92L92.04 41.92L92.06 41.93C92.08 41.93 92.1 41.94 92.12 41.95L92.14 41.95C92.15 41.95 92.15 41.96 92.16 41.96L92.17 41.96L92.21 41.97C92.32 42.01 92.44 42.05 92.55 42.09C92.83 42.2 93.1 42.33 93.36 42.48C93.38 42.49 93.41 42.51 93.44 42.52L93.45 42.53L93.47 42.54L93.48 42.55L93.52 42.57L93.55 42.59C94.55 43.21 95.18 44.16 95.42 45.26C95.5 45.63 95.54 46.01 95.54 46.37Z",
    true,
  ],
  [
    "M121.84 68.14C121.84 71.91 122.44 75.16 123.57 77.93C123.79 78.45 124.03 78.96 124.29 79.45C125.38 81.55 126.76 83.36 128.43 84.91L128.82 85.26C130.85 87 133.23 88.34 136 89.28C137.05 89.63 138.15 89.92 139.29 90.15C140.69 90.43 142.15 90.62 143.69 90.72C143.73 90.72 143.78 90.73 143.82 90.73L143.88 90.73L144.07 90.74C144.13 90.75 144.2 90.75 144.26 90.75C144.35 90.76 144.45 90.76 144.54 90.77L144.59 90.77L144.61 90.77L144.62 90.77C144.63 90.77 144.64 90.77 144.65 90.77C145.08 90.79 145.52 90.79 145.96 90.8L146.16 90.8C148.45 90.8 150.7 90.57 152.9 90.12C153.84 89.93 154.65 89.71 155.36 89.46L155.33 89.4C155.32 89.39 155.31 89.38 155.31 89.36C155.3 89.35 155.29 89.34 155.29 89.33C155.28 89.32 155.27 89.31 155.27 89.3C155.26 89.29 155.26 89.28 155.25 89.27C154.72 88.32 154.36 87.27 154.36 86.14C154.36 85.05 154.66 83.91 155.48 82.99L155.53 82.93L155.58 82.89C156.55 81.91 157.81 81.6 158.96 81.6H160.58L161.17 83.11C161.68 84.42 162.36 85.54 163.19 86.49L163.5 86.8C163.51 86.81 163.52 86.82 163.53 86.83C163.54 86.84 163.55 86.85 163.56 86.87C163.59 86.89 163.62 86.92 163.64 86.94C163.67 86.96 163.69 86.98 163.71 87.01L163.72 87.01L163.73 87.03C163.77 87.06 163.81 87.09 163.84 87.13C163.88 87.16 163.92 87.2 163.97 87.24C164 87.26 164.03 87.29 164.06 87.32L164.09 87.35C164.46 87.67 164.84 87.96 165.23 88.23C165.55 88.46 165.88 88.67 166.22 88.86C167.25 89.42 168.31 89.85 169.41 90.15L169.88 90.27L169.93 90.28C170.51 90.43 171.08 90.55 171.66 90.63C172.26 90.72 172.87 90.77 173.48 90.79L174.03 90.8C175.99 90.8 177.91 90.47 179.8 89.81C181.53 89.21 183.06 88.32 184.42 87.13L184.69 86.89C184.98 86.62 185.25 86.35 185.52 86.05C184.65 83.91 184.26 81.61 184.26 79.24V40.27C183.94 38.65 183.49 37.13 182.91 35.71L182.91 35.7C181.73 32.75 180.01 30.28 177.75 28.24L177.25 27.81C174.74 25.66 171.53 23.96 167.55 22.77L167.54 22.77C163.86 21.66 159.52 21.05 154.48 20.97H154.46L153.43 20.96C150.29 20.97 147.36 21.16 144.63 21.53C141.9 21.92 139.39 22.39 137.11 22.94L137.08 22.94C134.84 23.45 132.88 24.02 131.19 24.63L131.18 24.64L131.16 24.64C129.87 25.1 128.77 25.52 127.85 25.91C127.66 26.44 127.51 27.05 127.41 27.75L127.33 28.57C127.33 28.57 127.33 28.57 127.33 28.58C127.27 29.43 127.23 30.27 127.23 31.12L127.24 32.07C127.24 32.07 127.24 32.07 127.24 32.07C127.24 32.07 127.25 32.08 127.25 32.08C127.26 32.53 127.28 32.97 127.31 33.42L127.32 33.5L127.32 33.57C127.32 33.59 127.33 33.62 127.33 33.64L127.34 33.77C127.41 34.69 127.53 35.59 127.68 36.49C127.78 37.07 127.89 37.65 128.02 38.22C128.18 38.86 128.34 39.46 128.52 40.02C128.72 40.64 128.93 41.21 129.14 41.74C131.14 40.82 133.29 40.11 135.59 39.61C138.73 38.91 141.88 38.57 145.03 38.57C146.4 38.57 147.75 38.61 149.07 38.7C150.42 38.8 151.66 38.96 152.76 39.21C153.9 39.43 154.99 39.8 155.91 40.43C156.96 41.13 157.85 42.26 157.85 43.83C157.85 44.45 157.72 45.06 157.55 45.62L156.91 47.76L154.22 47.13L154.21 47.12C153.68 47 153.06 46.88 152.34 46.76C151.55 46.64 150.57 46.54 149.4 46.45L149.35 46.45L149.31 46.44C148.19 46.32 146.88 46.26 145.36 46.26C142.08 46.26 138.98 46.71 136.07 47.6C133.25 48.48 130.81 49.81 128.7 51.61L128.68 51.62C128.55 51.73 128.42 51.84 128.29 51.96C127.56 52.6 126.89 53.31 126.26 54.08C125.27 55.32 124.4 56.74 123.67 58.35L123.66 58.36L123.43 58.89C122.9 60.2 122.49 61.65 122.22 63.25C122.03 64.42 121.91 65.67 121.86 67C121.85 67.37 121.84 67.75 121.84 68.14ZM160.28 62.68V60.31H153.11C152.94 60.31 152.76 60.32 152.59 60.33C152.04 60.37 151.49 60.47 150.96 60.67L150.74 60.76C150.13 61.02 149.57 61.41 149.12 61.95L149.12 61.96L149.11 61.97C148.35 62.9 147.99 64.01 147.99 65.18C147.99 66.67 148.56 68.2 150.1 69.08L150.16 69.11C150.26 69.16 150.37 69.22 150.48 69.27C150.48 69.27 150.48 69.27 150.48 69.27C150.49 69.27 150.5 69.28 150.5 69.28C150.5 69.28 150.51 69.28 150.51 69.28C150.52 69.29 150.53 69.29 150.53 69.29L150.54 69.3L150.56 69.3C150.57 69.31 150.59 69.32 150.6 69.32C150.61 69.33 150.62 69.33 150.64 69.34C150.64 69.34 150.65 69.34 150.66 69.35C150.66 69.35 150.66 69.35 150.66 69.35C150.66 69.35 150.67 69.35 150.67 69.35C151.45 69.68 152.28 69.86 153.13 69.9L153.16 69.9L153.2 69.9H153.2C153.33 69.91 153.45 69.91 153.57 69.91C154.02 69.91 154.46 69.88 154.9 69.82C155.15 69.79 155.41 69.74 155.66 69.68C155.83 69.64 155.99 69.59 156.14 69.54C156.88 69.3 157.56 68.94 158.17 68.44L158.18 68.43C158.19 68.42 158.2 68.41 158.21 68.4C158.21 68.4 158.21 68.4 158.21 68.4C158.22 68.39 158.24 68.38 158.25 68.37L158.27 68.35C158.28 68.34 158.28 68.34 158.28 68.34L158.3 68.32L158.32 68.3C158.36 68.27 158.39 68.25 158.42 68.22C159.9 66.82 160.28 64.69 160.28 62.68ZM150.61 69.33C150.61 69.33 150.6 69.32 150.6 69.32C150.59 69.32 150.58 69.32 150.58 69.31L150.59 69.32L150.6 69.32L150.61 69.33Z",
    true,
  ],
  [
    "M39.6 57.26V44.97H48.36C48.91 42.1 49.72 39.36 50.79 36.77L50.81 36.71L50.85 36.63C51.44 35.25 52.08 33.91 52.79 32.63C52.71 30.83 52.42 29.03 51.91 27.21L51.9 27.19L51.9 27.16C51.46 25.43 50.84 23.86 50.04 22.44H37.63V5.92C36.14 5.64 34.73 5.43 33.43 5.28C31.63 5.07 29.84 4.96 28.04 4.96C25.72 4.96 23.45 5.09 21.22 5.34C19.61 5.53 18.27 5.73 17.18 5.94C16.94 6.67 16.67 7.5 16.38 8.43L16.37 8.44L16.37 8.45C15.89 9.94 15.38 11.5 14.86 13.12C14.33 14.75 13.79 16.33 13.26 17.84C12.73 19.35 12.25 20.61 11.83 21.6L11.58 22.18L11.07 22.56C9.66 23.62 8.03 24.81 6.18 26.12C4.62 27.27 3.04 28.35 1.44 29.36C1.29 30.17 1.15 31.13 1.03 32.25C0.91 33.81 0.85 35.18 0.85 36.37C0.85 38.24 0.95 40.08 1.16 41.91C1.31 43.02 1.51 44.06 1.74 45.04H16.35L16.89 46.66C17.05 47.15 17.14 47.66 17.14 48.19C17.14 49.6 16.53 50.82 15.41 51.67C14.26 52.52 12.8 52.73 11.49 52.73H9.78V69.35C9.78 73.16 10.32 76.37 11.34 79.02C12.36 81.65 13.79 83.79 15.6 85.49C17.44 87.21 19.63 88.51 22.21 89.37L22.72 89.53C25.25 90.3 28.07 90.7 31.2 90.7C37.92 90.7 42.73 89.17 45.97 86.46C49.12 83.81 50.84 79.9 50.84 74.34C50.84 74.14 50.83 73.93 50.83 73.72C50.75 73.53 50.67 73.34 50.59 73.15L50.58 73.13L50.57 73.1C49.93 71.46 49.39 69.78 48.95 68.04C48.8 68.04 48.65 68.04 48.51 68.03C48.17 68.02 47.85 67.99 47.53 67.96C45.41 67.71 43.55 66.9 42.11 65.41L42.08 65.38C40.24 63.41 39.6 60.5 39.6 57.26Z",
    false,
  ],
];

export const Wordmark = <M>(h: Html.H<M>, className: string) =>
  h.svg
    .attrs({
      "aria-label": "Teak",
      fill: "#dc2626",
      height: "20",
      role: "img",
      viewBox: "0 0 290 92",
      width: "64",
    })
    .class(className)
    .children(
      ...WORDMARK_SHAPES.map(([d, evenOdd]) =>
        evenOdd
          ? h.path.attrs({ "clip-rule": "evenodd", d, "fill-rule": "evenodd" })
          : h.path.attr("d", d)
      )
    );

export const TONES: Record<
  PopupTone,
  { chip: string; icon: IconNode; text: string }
> = {
  error: {
    chip: "bg-destructive/10 text-destructive ring-destructive/5",
    icon: X,
    text: "text-destructive",
  },
  existing: {
    chip: "bg-emerald-500/10 text-emerald-600 ring-emerald-500/5 dark:text-emerald-400",
    icon: BookmarkCheck,
    text: "text-emerald-600 dark:text-emerald-400",
  },
  info: {
    chip: "bg-muted text-muted-foreground ring-muted/50",
    icon: Info,
    text: "text-muted-foreground",
  },
  loading: {
    chip: "bg-primary/10 text-primary ring-primary/5 [&>svg]:animate-spin",
    icon: LoaderCircle,
    text: "text-foreground [&>svg]:text-primary",
  },
  success: {
    chip: "bg-emerald-500/10 text-emerald-600 ring-emerald-500/5 dark:text-emerald-400",
    icon: Check,
    text: "text-emerald-600 dark:text-emerald-400",
  },
  upgrade: {
    chip: "bg-amber-500/10 text-amber-600 ring-amber-500/5 dark:text-amber-400",
    icon: Sparkles,
    text: "text-amber-600 dark:text-amber-400",
  },
};

export const StatusView = <M>(h: Html.H<M>, status: PopupStatus) => {
  const { chip, icon } = TONES[status.tone];
  return h.div
    .attrs({ "aria-live": "polite", role: "status" })
    .class("flex flex-col items-center gap-4 text-center")
    .children(
      h.div
        .class(
          cn(
            "flex size-12 items-center justify-center rounded-full ring-8",
            chip
          )
        )
        .children(Icon(h, icon, { class: "size-5", strokeWidth: 2.5 })),
      h.div
        .class("space-y-1")
        .children(
          h.p
            .class("text-base font-semibold tracking-tight")
            .children(status.title),
          status.detail
            ? h.p
                .class(
                  "text-muted-foreground line-clamp-3 max-w-64 text-balance break-words"
                )
                .children(status.detail)
            : null
        )
    );
};

export const StatusLine = <M>(h: Html.H<M>, status: PopupStatus) => {
  const { chip, icon, text } = TONES[status.tone];
  return h.p
    .attrs({ "aria-live": "polite", role: "status" })
    .class(cn("flex items-center gap-2 px-1 text-sm font-medium", text))
    .children(
      h.span
        .class(
          cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full",
            chip,
            status.tone === "loading"
              ? null
              : "transition-transform duration-300 ease-out starting:scale-50"
          )
        )
        .children(Icon(h, icon, { class: "size-3", strokeWidth: 3 })),
      status.title
    );
};

const hostOf = (url: string) =>
  Option.match(parseUrl(url), {
    onNone: () => url,
    onSome: (parsed) => parsed.hostname.replace(/^www\./, ""),
  });

const fileIcon = (mimeType: string): IconNode => {
  if (mimeType.startsWith("image/")) {
    return Image;
  }
  if (mimeType.startsWith("video/")) {
    return Video;
  }
  if (mimeType.startsWith("audio/")) {
    return AudioLines;
  }
  if (mimeType === "application/pdf" || mimeType.startsWith("text/")) {
    return FileText;
  }
  return File;
};

export const fileSize = (bytes: number, locale?: string) => {
  const [unit, value] =
    bytes >= 1_000_000
      ? (["megabyte", bytes / 1_000_000] as const)
      : (["kilobyte", Math.max(bytes / 1000, 1)] as const);
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: value < 10 ? 1 : 0,
    style: "unit",
    unit,
    unitDisplay: "short",
  }).format(value);
};

const PageThumbModel = Schema.Literals(["loading", "loaded", "failed"]);
const PageThumbMessage = UiSchema.TaggedEnum({
  FailedIcon: {},
  LoadedIcon: {},
});

/**
 * The page's icon. A slow one leaves the tile empty instead of flashing the
 * globe first, and a broken one falls back to the globe.
 */
export const PageThumb = Html.component({
  message: PageThumbMessage,
  model: PageThumbModel,
  name: "PageThumb",
  props: Schema.Struct({ src: Schema.NullOr(Schema.String) }),
}).make({
  init: ($) => ($.props.src ? "loading" : "failed"),
  update: {
    FailedIcon: () => "failed" as const,
    LoadedIcon: () => "loaded" as const,
  },
  view: (h, state) =>
    state === "failed" || !h.props.src
      ? Icon(h, Globe, { class: "text-muted-foreground size-5" })
      : h.img
          .attrs({
            alt: "",
            height: "20",
            src: h.props.src,
            width: "20",
          })
          .class(
            "size-5 rounded-sm transition-opacity starting:opacity-0",
            state === "loading" && "hidden"
          )
          .on("load", PageThumbMessage.LoadedIcon())
          .on("error", PageThumbMessage.FailedIcon()),
});

export const SavedItemCard = <M>(
  h: Html.H<M>,
  options: {
    readonly busy: boolean;
    readonly i18n: PopupLocale;
    readonly item: SavedItem;
  }
) => {
  const { busy, i18n, item } = options;
  const title =
    item.kind === "page" ? item.title?.trim() || hostOf(item.url) : item.name;
  const caption =
    item.kind === "page"
      ? hostOf(item.url)
      : fileSize(item.size, intlLocale(i18n.locale));
  return h.div
    .class("bg-card overflow-hidden rounded-2xl border text-left")
    .children(
      h.div.class("relative flex items-center gap-3 p-3").children(
        h.div
          .class(
            "bg-muted flex size-11 shrink-0 items-center justify-center rounded-xl"
          )
          .children(
            item.kind === "file"
              ? Icon(h, fileIcon(item.mimeType), {
                  class: "text-primary size-5",
                })
              : PageThumb(h, {
                  key: item.favIconUrl ?? "none",
                  props: { src: item.favIconUrl ?? null },
                })
          ),
        h.div
          .class("min-w-0 flex-1")
          .children(
            h.p
              .attrs({ dir: "auto", title })
              .class("line-clamp-2 leading-snug font-medium break-words")
              .children(title),
            h.p
              .class("text-muted-foreground mt-0.5 truncate text-xs")
              .children(caption)
          ),
        busy
          ? h.span
              .attr("aria-hidden", "true")
              .class(
                "bg-primary/10 absolute inset-x-0 bottom-0 h-0.5 overflow-hidden"
              )
              .children(
                h.span.class(
                  "bg-primary block h-full w-1/3 animate-[teak-progress_1.2s_ease-in-out_infinite] rounded-full"
                )
              )
          : null
      )
    );
};

/** The tag and note rows, greyed out, while the page saves (or SaveDetails' code loads), so the card doesn't jump when they arrive. */
export const DetailsPlaceholder = <M>(h: Html.H<M>, i18n: typeof I18n.Type) => {
  const t = translate(i18n, "extension.popup.details");
  return h.div
    .attr("aria-hidden", "true")
    .class("text-muted-foreground/60 text-sm")
    .children(
      h.p.class("flex min-h-11 items-center px-3").children(t("addTags")),
      h.p.class("min-h-16 border-t px-3 py-2.5").children(t("addNote"))
    );
};

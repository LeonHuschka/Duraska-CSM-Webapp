/** The fonts the line under the name can take: what the phone already has, nothing loaded. */
export const LINE_FONTS = {
  inter: { label: "Inter (the page's)", family: "inherit" },
  serif: { label: "Serif", family: 'Georgia, "Times New Roman", serif' },
  rounded: { label: "Rounded", family: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif' },
  mono: { label: "Typewriter", family: 'ui-monospace, Menlo, Consolas, "Courier New", monospace' },
  script: { label: "Handwritten", family: '"Snell Roundhand", "Segoe Script", "Brush Script MT", cursive' },
  condensed: { label: "Condensed", family: '"Avenir Next Condensed", "Arial Narrow", sans-serif' },
} as const;
export type LineFont = keyof typeof LINE_FONTS;

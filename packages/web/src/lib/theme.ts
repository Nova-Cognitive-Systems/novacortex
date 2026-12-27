/** The two looks of the UI. The matching class sits on the html element. */
export type Design = "dark" | "light";

/** What the user picks. "system" follows the operating system. */
export type ThemeChoice = "system" | Design;

/** Local storage key of a picked design. No entry means "system". */
export const THEME_STORAGE_KEY = "novacortex-theme-design";

export const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/**
 * Runs in the document head, so the class is set before the first paint. It
 * cannot import anything and has to repeat what the theme provider does.
 */
export const themeInitScript = `(function(){var d;try{d=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}if(d!=="dark"&&d!=="light")d=matchMedia(${JSON.stringify(DARK_SCHEME_QUERY)}).matches?"dark":"light";document.documentElement.classList.add(d)})()`;

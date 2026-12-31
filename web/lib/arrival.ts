import { useEffect, useSyncExternalStore, type RefObject } from "react";

/**
 * What a form does when the page's code arrives. Until then a page is the server's HTML: a box can be typed in, but a
 * button that needs the code does nothing when pressed, then or later.
 */
const never = () => () => {};

/**
 * False in the server's HTML and while the code takes it over, true right after. True at once on a page the browser
 * draws itself, so a press inside the site never shows a button greyed that already works.
 */
export const useCodeHere = (): boolean => useSyncExternalStore(never, () => true, () => false);

/**
 * Tells the form once, on arrival, what its box already holds: words typed before the code came, or put back by the
 * browser when the reader comes Back. Nobody pressed a key the code could hear, so without this the box shows words the
 * form knows nothing of, and its button stays greyed. It reads the box and never writes into it.
 */
export function useWordsAlreadyThere(box: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, hear: (words: string) => void): void {
  useEffect(() => {
    if (box.current?.value) hear(box.current.value);
  }, [box, hear]);
}

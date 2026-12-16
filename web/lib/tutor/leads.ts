/**
 * The two lead-ins the system prompt asks for and render.ts recognises. Kept apart from system.ts so the answer
 * renderer never pulls the prompt's text into a page bundle.
 */
export const GENERAL_LEAD = "In general:";
export const POSSIBLE_LEAD = "Possible, not in the app's data:";

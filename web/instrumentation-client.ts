import { hearPanelLinks } from "@/lib/panel-history";
import { hearPanelLeft } from "@/lib/panel-place";

// Next runs this file once per page load, before React takes the page over: only what must hear the reader by then.
hearPanelLinks();
hearPanelLeft();
